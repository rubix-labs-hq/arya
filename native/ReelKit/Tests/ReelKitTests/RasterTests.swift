import CoreGraphics
import CoreText
import XCTest
@testable import ReelKit

final class RasterTests: XCTestCase {
    func testTitleCanvasMetricsMatchCSSFonts() throws {
        for (text, size, weight, width, height, top, bottom) in [("Golden",120.0,700.0,145,54,10,40),("MATTE",260.0,900.0,301,108,18,80)] {
            let drawn = try NativeRasterizer().title(["text":text,"font":"Helvetica Neue","size":size,"weight":weight,"align":"center"],state:[:],scale:1/3)
            XCTAssertEqual(drawn.image.width,width); XCTAssertEqual(drawn.image.height,height)
            let rows = nonemptyRows(drawn.image)
            XCTAssertEqual(rows.first,top); XCTAssertEqual(rows.last,bottom)
        }
    }

    func testBundledInterWrapAndAutoWidthFooter() throws {
        let fonts = Support.nativeDir.deletingLastPathComponent().appendingPathComponent("editor/web/fonts")
        for name in ["InterVariable.ttf","InterVariable-Italic.ttf","MrsSaintDelafield-Regular.ttf"] {
            XCTAssertTrue(FileManager.default.fileExists(atPath:fonts.appendingPathComponent(name).path))
            CTFontManagerRegisterFontsForURL(fonts.appendingPathComponent(name) as CFURL,.process,nil)
        }
        let raster = NativeRasterizer()
        let heading = try raster.title(["text":"EDITABLE HEADINGS WRAP TO TWO LINES","font":"Inter","weight":800,"size":80,"tracking":-0.4,"lineHeight":0.94,"align":"left","box":["width":936,"height":150,"wrap":true,"alignY":"top"]],state:[:],scale:1)
        XCTAssertEqual(rowGroups(heading.image),2)
        let body = try raster.title(["text":"SHAPES, PATHS, GRADIENTS, AND EDITABLE TEXT.","font":"Inter","weight":900,"size":100,"tracking":-3,"lineHeight":0.94,"align":"left","box":["width":936,"height":282,"wrap":true]],state:[:],scale:1)
        XCTAssertEqual(rowGroups(body.image,maximumX:400),3)
        let footer = try raster.title(["text":"GO ON 43","font":"Inter","weight":800,"size":38,"tracking":2.66,"align":"left","box":["width":202,"height":38,"wrap":false]],state:[:],scale:1)
        XCTAssertEqual(rowGroups(footer.image),1)
        XCTAssertGreaterThan(footer.image.width,210,"auto-width text can extend beyond its nominal box")
        let script = CTFontCreateWithName("MrsSaintDelafield-Regular" as CFString,32,nil)
        XCTAssertEqual(CTFontCopyFamilyName(script) as String,"Mrs Saint Delafield")
    }

    func testTitlePlateClampsOversizedNegativeAndNonFiniteCornerRadius() throws {
        let raster = NativeRasterizer()
        let zeroPlate = try raster.title(
            ["text": "Hi", "font": "Helvetica Neue", "size": 24, "plate": "#112233ff", "padding": 4, "radius": 0],
            state: [:],
            scale: 1
        )
        let zeroBytes = Array(try XCTUnwrap(zeroPlate.image.dataProvider?.data) as Data)
        // Verify plate background color (#112233ff) is actually rendered in the plate pixels.
        var hasPlatePixel = false
        for offset in stride(from: 0, to: zeroBytes.count, by: 4) {
            if zeroBytes[offset] == 0x11, zeroBytes[offset + 1] == 0x22, zeroBytes[offset + 2] == 0x33, zeroBytes[offset + 3] == 0xff {
                hasPlatePixel = true
                break
            }
        }
        XCTAssertTrue(hasPlatePixel)
        for radius in [-20.0, Double.nan, Double.infinity] {
            let drawn = try raster.title(
                ["text": "Hi", "font": "Helvetica Neue", "size": 24, "plate": "#112233ff", "padding": 4, "radius": radius],
                state: [:],
                scale: 1
            )
            XCTAssertEqual(drawn.image.width, zeroPlate.image.width)
            XCTAssertEqual(drawn.image.height, zeroPlate.image.height)
            let bytes = Array(try XCTUnwrap(drawn.image.dataProvider?.data) as Data)
            XCTAssertEqual(bytes, zeroBytes, "radius \(radius) should render identically to an explicit zero-radius plate")
        }
        // Oversized radius must clamp equally on both axes (circular pill corners, matching half the shorter side).
        let oversized = try raster.title(
            ["text": "Wide caption plate", "font": "Helvetica Neue", "size": 24, "plate": "#112233ff", "padding": 4, "radius": 200],
            state: [:],
            scale: 1
        )
        let exactHalfHeight = try raster.title(
            ["text": "Wide caption plate", "font": "Helvetica Neue", "size": 24, "plate": "#112233ff", "padding": 4, "radius": 17.8],
            state: [:],
            scale: 1
        )
        XCTAssertEqual(oversized.image.width, exactHalfHeight.image.width)
        XCTAssertEqual(oversized.image.height, exactHalfHeight.image.height)
        let a = Array(try XCTUnwrap(oversized.image.dataProvider?.data) as Data)
        let b = Array(try XCTUnwrap(exactHalfHeight.image.dataProvider?.data) as Data)
        XCTAssertEqual(a, b, "clamped oversized plate radius should match circular half-height pill corners")
    }
}

private func nonemptyRows(_ image:CGImage,maximumX:Int?=nil)->[Int] {
    let bytes=Array(try! XCTUnwrap(image.dataProvider?.data) as Data)
    return (0..<image.height).filter {y in (0..<min(image.width,maximumX ?? image.width)).contains {x in bytes[y*image.bytesPerRow+x*4+3]>0}}
}

private func rowGroups(_ image:CGImage,maximumX:Int?=nil)->Int {
    let rows=nonemptyRows(image,maximumX:maximumX)
    return rows.isEmpty ? 0 : zip(rows,rows.dropFirst()).reduce(1) { $0 + ($1.1 > $1.0+1 ? 1 : 0) }
}
