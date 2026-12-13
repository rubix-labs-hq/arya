#!/usr/bin/env python3
"""App-only wiring checks. These are source contracts, not executable Swift tests."""
import argparse
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--source-root", type=Path, default=Path(__file__).resolve().parents[2])
root = parser.parse_args().source_root
controller = (root / "native/App/Shared/NativeAssistant.swift").read_text()
panel = (root / "native/App/Shared/NativeEditor/NativeAssistantPanel.swift").read_text()
bridge = (root / "native/ReelKit/Sources/ReelKit/AgentBridge.swift").read_text()

assert "NativeAssistantRoutingPolicy.availableModels(providers:" in controller
assert "NativeAssistantRoutingPolicy.initialProvider(" in controller
assert "chatGPTSupported: NativeChatGPT.supported" in controller
assert "NativeAssistantRoutingPolicy.eligibleAutoModels(modelOptions, agent: agent)" in controller
assert "NativeAssistantRoutingPolicy.eligibleAutoModels(options, agent: nextAgent)" in controller
assert "savedModelReferences(keys: enabledModelKeys, defaultModels: eligibleAutoModels)" in controller
assert controller.count("savedAutoModelReferences.map") == 2, "both flat and nested snapshots must preserve saved refs"
assert controller.count("if let issue = manualReadinessReason") == 2, "both status acceptance and configuration refresh must validate readiness"
assert "text.count <= inputCharacterLimit" in controller
assert "model.assistantDraft.count > assistant.inputCharacterLimit" in panel
assert "func refreshStatus(refresh: Bool = false, access: NativeCredentialReadAccess = .passive)" in controller
assert '$0.name == "refresh" && $0.value == "1"' in controller
assert "await refreshStatus(refresh: refresh); return snapshot" in controller
assert "bridgeConfiguration(access: access)).status(refresh: refresh)" in controller
assert "bridge.status(refresh: true)" in controller, "pairing must check fresh account status"
assert "configuration: configuration).status(refresh: true)" in controller, "staged companion save must check fresh status"
assert "await assistant.refreshStatus(refresh: true)" in controller
assert "await assistant.refreshStatus(refresh: true)" in panel
assert 'status(refresh: Bool = false)' in bridge
assert 'refresh ? "/v1/status?refresh=1" : "/v1/status"' in bridge
assert "guard statusID == id, connectionGeneration == generation, !Task.isCancelled else { return }" in controller
assert 'let selectedProvider = provider, selectedModel = routingMode == "manual" ? sharing.scope.models[0].model : model, selectedAgent = agent' in controller
assert "accountStatusVerified = false; sharingConsentVersion = 0; routingSupported = false; providers = []; catalogs = []" in controller
model_controls = panel[panel.index("private func modelControls(short: Bool)"):panel.index("private var routeSummary")]
assert "let label = short ? NativeAssistantRoutingPolicy.compactRoutingLabel(mode: assistant.routingMode, provider: assistant.provider) : assistant.routingLabel" in model_controls, "a phone's model chip names only Auto or the provider"
assert '.accessibilityLabel("Assistant model, \\(assistant.routingLabel)")' in model_controls, "VoiceOver still reads the full route"
assert "modelControls(short: width < 420 || compactTouch)" in panel, "a compact-width phone row uses the short label"
assert "modelControls(short: dynamicTypeSize >= .accessibility3 || compactTouch)" in panel, "and so does a phone's stacked row at accessibility sizes"
assert 'restoreAssistantChange(change.before, expected: change.after, line: "Undo assistant change", historyMove: change.kind == "history")' in controller, "an assistant's history move is undone as a history move"
assert "private var compactTouch: Bool {\n        #if os(iOS)\n        horizontalSizeClass == .compact\n        #else\n        false" in panel, "only iOS has a size class"
figma = (root / "native/App/Shared/NativeFigma.swift").read_text()
assert '"/api/figma/import", "/api/figma/import-mcp"' in controller, "Figma imports must be agent-attributed for one-step undo"
assert '["agent", "claude"].contains($0)' in figma, "NativeFigma must accept who == agent"
assert "active?.windows.first { $0.isKeyWindow }" in figma, "NativeFigma presentationAnchor must resolve the active foreground window"
assert "Self.validateFigmaMCPAssets(body, folder: backend.folder)" in controller, "NativeAssistant must validate Figma MCP asset URLs"
assert 'host == "figma-alpha-api.s3.us-west-2.amazonaws.com"' in controller
assert "components.port == 3845" in controller
assert 'let bridgeProvider = selectedMode == "auto" ? (sharing.scope.models.first?.provider ?? "codex")' in controller, "Auto routing must pass a valid bridge provider"
assert 'let bridgeModel: String? = selectedMode == "auto" ? nil' in controller, "Auto routing must not pass a stale manual model"
assert "Self.canonicalProjectIdentity(backend.folder.root)" in controller, "Native sharing consent must be scoped per project"
assert '("sharing", .object([("approved", .bool(hasSharingPermission))]))' in controller, "snapshot must expose sharing.approved for WebView settings"
assert 'activeJobs[id] === backend else' in controller, "agents may only cancel jobs owned by their own run"
assert "probePassiveCredentials()" in controller, "macOS launch must probe saved credentials passively"
assert "readAndRemovePairingHandshake(nonce:" in controller, "macOS pairing must read and unlink the mode-0600 handshake file"
assert "https://platform.claude.com/settings/keys" in controller and "console.anthropic.com" not in controller, "Anthropic API key URL must be standardized"
assert "#if targetEnvironment(macCatalyst)" in controller, "Mac Catalyst copy must not say Connect to your Mac"
assert "func startApplyProposal()" in controller and "func cancelApplyProposal()" in controller, "Preview apply must be tracked and cancellable"
assert 'assistant.provider != "anthropic"' in panel, "Anthropic API setup must not be shadowed by ChatGPT primary CTA"
assert "Open sign-in page again" in panel and "Cancel sign-in" in panel and "Finishing sign-in…" in panel, "Inline ChatGPT sign-in waiting/exchanging recovery"
assert "Turn on ChatGPT plan usage" in panel and "Retry model check" in panel, "Inline ChatGPT plan usage and model refresh recovery"
assert "assistant.startNewDirectChat()" in panel, "Direct API sessions must offer New chat"
assert "assistant.cancelApplyProposal()" in panel, "Applying preview card must offer Stop"
print("PASS: 50 app-only source contracts. Foundation policy and transport XCTest cases are unexecuted until the root compiler gate.")
