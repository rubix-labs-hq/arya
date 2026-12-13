import MetalKit
import SwiftUI
#if os(iOS)
import UIKit
#endif

#if DEBUG
enum NativePresentationDiagnostics {
    static var draws = 0
    static var inactiveDraws = 0
    static var unavailableDrawables = 0
    static var error: String?
    static var pipelineCompilations = 0
}
#endif

/// Presents the rendered texture directly. Scopes request a separate pixel readback.
struct NativeMetalViewer: View {
    let texture: MTLTexture
    var body: some View { MetalSurface(texture: texture) }
}

private struct MetalSurface {
    let texture: MTLTexture
    func makeCoordinator() -> MetalPresenter { MetalPresenter(device: texture.device) }
    func makeView(_ coordinator: MetalPresenter) -> MTKView {
        let view = MTKView(frame: .zero, device: texture.device)
        view.colorPixelFormat = .bgra8Unorm
        view.clearColor = MTLClearColorMake(0, 0, 0, 1)
        view.isPaused = true; view.enableSetNeedsDisplay = true
        view.framebufferOnly = true; view.delegate = coordinator
        coordinator.texture = texture
        return view
    }
    func update(_ view: MTKView, coordinator: MetalPresenter) {
        if view.device !== texture.device {
            view.device = texture.device
            coordinator.use(device: texture.device)
        }
        coordinator.texture = texture
        #if os(iOS)
        view.setNeedsDisplay()
        #else
        view.needsDisplay = true
        #endif
    }
}

#if os(iOS)
extension MetalSurface: UIViewRepresentable {
    func makeUIView(context: Context) -> MTKView { makeView(context.coordinator) }
    func updateUIView(_ uiView: MTKView, context: Context) { update(uiView, coordinator: context.coordinator) }
}
#else
extension MetalSurface: NSViewRepresentable {
    func makeNSView(context: Context) -> MTKView { makeView(context.coordinator) }
    func updateNSView(_ nsView: MTKView, context: Context) { update(nsView, coordinator: context.coordinator) }
}
#endif

/// Caches the compiled presentation pipeline and command queue per Metal device so
/// remounting NativeMetalViewer never recompiles shaders on the main thread.
private final class MetalPresenterCache {
    struct Resources {
        let queue: MTLCommandQueue?
        let pipeline: MTLRenderPipelineState?
        let error: String?
    }

    private struct DeviceKey: Hashable {
        let registryID: UInt64
        let objectID: ObjectIdentifier?
        init(_ device: MTLDevice) {
            registryID = device.registryID
            objectID = registryID == 0 ? ObjectIdentifier(device) : nil
        }
    }

    private static let lock = NSLock()
    private static var entries: [DeviceKey: Resources] = [:]

    private static let shaderSource = """
    #include <metal_stdlib>
    using namespace metal;
    struct Vertex { float4 position [[position]]; float2 uv; };
    vertex Vertex reelPresentVertex(uint id [[vertex_id]], constant float2 &scale [[buffer(0)]]) {
        const float2 positions[] = {float2(-1,1),float2(-1,-1),float2(1,1),float2(1,-1)};
        const float2 coords[] = {float2(0,0),float2(0,1),float2(1,0),float2(1,1)};
        return {float4(positions[id]*scale,0,1),coords[id]};
    }
    fragment float4 reelPresentFragment(Vertex input [[stage_in]], texture2d<float> image [[texture(0)]]) {
        constexpr sampler linear(filter::linear,address::clamp_to_edge);
        return image.sample(linear,input.uv);
    }
    """

    static func resources(for device: MTLDevice) -> Resources {
        let key = DeviceKey(device)
        if let cached = lock.withLock({ entries[key] }) {
            return cached
        }
        let queue = device.makeCommandQueue()
        let pipeline: MTLRenderPipelineState?
        let compileError: String?
        do {
            let library = try device.makeLibrary(source: shaderSource, options: nil)
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = library.makeFunction(name: "reelPresentVertex")
            descriptor.fragmentFunction = library.makeFunction(name: "reelPresentFragment")
            descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
            pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
            compileError = nil
        } catch {
            pipeline = nil
            compileError = error.localizedDescription
        }
        let built = Resources(queue: queue, pipeline: pipeline, error: compileError)
        return lock.withLock {
            if let existing = entries[key] { return existing }
            if built.pipeline != nil, built.queue != nil {
                entries[key] = built
                #if DEBUG
                NativePresentationDiagnostics.pipelineCompilations += 1
                #endif
            }
            return built
        }
    }
}

private final class MetalPresenter: NSObject, MTKViewDelegate {
    var texture: MTLTexture?
    private var queue: MTLCommandQueue?
    private var pipeline: MTLRenderPipelineState?
    init(device: MTLDevice) {
        super.init()
        use(device: device)
    }
    func use(device: MTLDevice) {
        let resources = MetalPresenterCache.resources(for: device)
        queue = resources.queue
        pipeline = resources.pipeline
        #if DEBUG
        if let error = resources.error { NativePresentationDiagnostics.error = error }
        #endif
    }
    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) { view.draw() }
    func draw(in view: MTKView) {
        #if os(iOS) && !targetEnvironment(macCatalyst)
        guard UIApplication.shared.applicationState == .active else {
            #if DEBUG
            NativePresentationDiagnostics.inactiveDraws += 1
            #endif
            return
        }
        #endif
        guard view.drawableSize.width > 0, view.drawableSize.height > 0,
              let texture, texture.width > 0, texture.height > 0, let pipeline,
              let drawable = view.currentDrawable, let pass = view.currentRenderPassDescriptor,
              let command = queue?.makeCommandBuffer(), let encoder = command.makeRenderCommandEncoder(descriptor: pass) else {
            #if DEBUG
            NativePresentationDiagnostics.unavailableDrawables += 1
            #endif
            return
        }
        let sourceAspect = Float(texture.width) / Float(texture.height), targetAspect = Float(view.drawableSize.width / view.drawableSize.height)
        var scale = SIMD2<Float>(min(1, sourceAspect / targetAspect), min(1, targetAspect / sourceAspect))
        encoder.setRenderPipelineState(pipeline)
        encoder.setVertexBytes(&scale, length: MemoryLayout<SIMD2<Float>>.stride, index: 0)
        encoder.setFragmentTexture(texture, index: 0)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        encoder.endEncoding(); command.present(drawable)
        #if DEBUG
        command.addCompletedHandler { buffer in
            DispatchQueue.main.async {
                if buffer.status == .completed { NativePresentationDiagnostics.draws += 1 }
                else { NativePresentationDiagnostics.error = buffer.error?.localizedDescription ?? "Metal presentation did not complete." }
            }
        }
        #endif
        command.commit()
    }
}
