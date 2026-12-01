#!/usr/bin/env python3
"""Check that the Mac Timeline menu reads editor state the menu bar can observe.

The menu bar re-renders when the session publishes, not when the native editor does. A menu
item that reads `session.nativeEditor` directly keeps the enabled state it had when the project
opened, and a disabled item still claims its key, so Delete stopped deleting selected clips.
"""
from pathlib import Path
import re

root = Path(__file__).resolve().parents[2]
app = (root / 'native/App/macOS/ReelMacApp.swift').read_text()
session = (root / 'native/App/Shared/EditorSession.swift').read_text()

stale = [line.strip() for line in app.splitlines() if '.disabled(' in line and 'session.nativeEditor.' in line]
assert not stale, 'Menu items must read session.nativeMenu, not session.nativeEditor:\n' + '\n'.join(stale)

for item in ('Delete Selected Clip', 'Ripple Delete', 'Duplicate Selected Clips', 'Copy Timeline Selection',
             'Cut Timeline Selection', 'Paste Timeline Clips', 'Match Frame'):
    match = re.search(r'Button\("' + re.escape(item) + r'"\).*\n\s*\.disabled\((.*)\)', app)
    assert match and 'session.nativeMenu.' in match.group(1), f'{item} must be enabled from session.nativeMenu'

assert '@Published private(set) var nativeMenu = NativeMenuAvailability()' in session
assert 'model.objectWillChange.sink' in session and 'refreshNativeMenu()' in session
assert 'if next != nativeMenu { nativeMenu = next }' in session, 'Publish only when availability changes'
model = (root / 'native/App/Shared/NativeEditor/NativeEditorModel.swift').read_text()
assert 'case .duplicate:\n            session.nativeEditor.duplicate()' in app, 'Duplicate must skip locked clips through the model'
assert re.search(r'func duplicate\(\) \{[\s\S]*?!\$0\.locked[\s\S]*?The selected clips are on locked tracks', model), 'Duplicate must leave locked clips out'
assert '!(cut && $0.0.flag("locked"))' in model, 'Cut must leave locked linked partners in place, as Delete does'
timeline = (root / 'native/App/Shared/NativeEditor/NativeTimeline.swift').read_text()
assert 'if mode == .move, model.selectionTouchesLockedTrack { model.nudgeUnlocked(frames: direction); return }' in timeline, 'Nudge must not be cancelled by a locked partner'
assert 'press.modifiers.isDisjoint(with: [.command, .option, .control])' in timeline, 'Modified arrows belong to the system'
assert 'let delta = max(frames / max(1, fps), -(clips.map(\\.start).min() ?? 0))' in model, 'Nudge must move every clip by one shared delta'
assert 'if action == "duplicate" { model.duplicate(); return }' in timeline, 'Clip menu Duplicate must share the locked-aware path'
assert timeline.count('if mode == .move, model.selectionTouchesLockedTrack { model.nudgeUnlocked(frames: direction); return }') == 2, 'Keyboard and iOS precision nudges must share the locked-aware path'
assert 'Button("Detach audio")' not in timeline, 'Native only unlinks, so it must say Unlink'
assert timeline.count('guard let id = model.selectedID ?? model.selectedIDs.sorted().first else { return }') == 2, 'nudge works after Select All with no primary clip'
assert '.disabled(precisionStepsDisabled)' in timeline and 'track in !track.locked && track.clips.contains { ids.contains($0.id) || links.contains' in timeline, 'iPhone -/+ stay on when an unlocked partner can move'
assert timeline.count('if clip.kind == "video" && !clip.fields.string("link").isEmpty { Button("Unlink audio and video")') == 2, 'Unlink shows only on linked video clips'
assert 'let playhead = (time * fps).rounded() / max(1, fps)' in model, 'Split tests the frame the core cuts on'
assert 'if press.key == .upArrow || press.key == .downArrow' in timeline, 'Up and Down jump between edits, as in the browser'
# Web Editor and Reload Editor are development aids. The View menu and the workspace menu show
# them under one rule, and each reads an Option state that is published when it changes.
editor_view = (root / 'native/App/Shared/NativeEditor/NativeEditorView.swift').read_text()
rule = 'NativeDeveloperOptions.visible(optionHeld: optionKey.held, webEditorInUse: session.useWebEditor)'
assert '@ObservedObject private var optionKey = NativeOptionKey.shared' in app, 'The menu bar must observe Option, or it keeps the state it had when it was built'
gate = app.index('if ' + rule + ' {')
assert gate < app.index('Toggle("Web Editor"') and gate < app.index('Button("Reload Editor")'), 'View > Web Editor and Reload Editor show under the developer rule'
assert app.count('Toggle("Web Editor"') == 1 and app.count('Button("Reload Editor")') == 1
items = editor_view.split('struct NativeDeveloperMenuItems: View {', 1)[1].split('\n}\n', 1)[0]
assert '@ObservedObject var optionKey: NativeOptionKey' in items and 'if ' + rule + ' {' in items, 'The workspace menu uses the same rule'
assert 'Toggle("Web editor"' in items and editor_view.count('Toggle("Web editor"') == 1, 'The workspace menu has no ungated Web editor entry'
assert 'optionHeld || webEditorInUse || developerDefault' in editor_view and 'forKey: "editor.developerMenu"' in editor_view, 'Option, the web editor in use, or the developer default'
option = editor_view.split('final class NativeOptionKey: ObservableObject {', 1)[1].split('\n}\n', 1)[0]
assert 'if next != held { held = next }' in option, 'Publish Option only when it changes'
assert 'NSEvent.addLocalMonitorForEvents(matching: .flagsChanged' in option, 'The Mac follows its modifier events'
assert '#elseif targetEnvironment(macCatalyst)' in option and 'button(forKeyCode: .leftAlt)' in option and 'button(forKeyCode: .rightAlt)' in option, 'Mac Catalyst reads Option from the keyboard, not a constant false'
assert 'return false' not in option
# Option-Command-A belongs to one menu command. A second shortcut on the toolbar button made the
# key do nothing right after a click on that button.
toggle = re.search(r'Button\(assistantVisible \? "Hide Assistant" : "Show Assistant", action: toggleAssistant\)\n\s*\.keyboardShortcut\(editorShortcut\("a", modifiers: \[\.command, \.option\]\)\)\n\s*\.disabled\((.*)\)', app)
assert toggle and 'session.useWebEditor' in toggle.group(1), 'View > Show Assistant owns Option-Command-A and stays out of the web editor'
assert '@AppStorage("editor.layout.assistantVisible") private var assistantVisible' in app, 'The menu item reads the stored panel state'
mac_toggle = app.split('private func toggleAssistant() {', 1)[1].split('\n    }\n', 1)[0]
assert 'session.error == nil' in mac_toggle and 'permitsWindowCommand(' in mac_toggle and 'attachedSheet' in mac_toggle and 'modalWindow' in mac_toggle, 'Show Assistant waits while a sheet, a modal or another window is up'
assert 'textEditable' not in mac_toggle, 'Show Assistant still works from the assistant draft'
desktop = editor_view.split('private func desktopHeaderActions(width: Double) -> some View {', 1)[1].split('#endif', 1)[0]
assert 'NativeAssistantEntry(' in desktop and '.keyboardShortcut("a"' not in desktop, 'The Mac toolbar button carries no second Option-Command-A'
assert 'if compact { if model.mobilePanel == .assistant { closeCompactAssistant() } else { select(.assistant, compact: true) } }\n                else { toggleAssistant() }' in editor_view, 'The menu command runs the same toggle as Ask Arya'
assert editor_view.count('if !assistantVisible { assistantFocusRequest = true }') == 2, 'A page request that opens the assistant focuses its draft'
# iPad and Mac Catalyst: the same View menu command owns the key, and only an iPhone button keeps it.
ios = (root / 'native/App/iOS/ReelIOSApp.swift').read_text()
assert editor_view.count('.keyboardShortcut("a", modifiers: [.command, .option])') == 0, 'No button carries a fixed Option-Command-A'
assert editor_view.count('.keyboardShortcut(NativeAssistantShortcut.onButton)') == 1, 'Only the compact Ask Arya button may carry the key, and only on an iPhone'
assert 'static var menuOwnsKey: Bool { UIDevice.current.userInterfaceIdiom != .phone }' in editor_view
assert 'static var onButton: KeyboardShortcut? { menuOwnsKey ? nil : key }' in editor_view
ios_commands = ios.split('.commands {', 1)[1].split('\n    }\n', 1)[0]
assert 'Button(assistantVisible || session.nativeMenu.compactAssistantOpen ? "Hide Assistant" : "Show Assistant", action: toggleAssistant)' in ios_commands
assert '.keyboardShortcut(session.useWebEditor || !NativeAssistantShortcut.menuOwnsKey ? nil : NativeAssistantShortcut.key)' in ios_commands, 'The iOS menu owns the key except on an iPhone or in the web editor'
ios_toggle = ios.split('private func toggleAssistant() {', 1)[1].split('\n    }\n', 1)[0]
assert 'presentation.sheet == nil' in ios_toggle and 'NativeAssistantShortcut.permits(' in ios_toggle and 'session.error == nil' in ios_toggle, 'The iOS command waits while something is presented'
assert 'compactAssistantOpen: model.mobilePanel == .assistant' in session
# Export… and the View > page items show their page the way a workspace button does. Setting
# the panel alone showed nothing while the inspector was hidden.
assert 'case .export: session.nativeEditor.requestedWorkspace = .deliver' in app, 'Mac Export… requests the Deliver workspace'
assert 'Button("Export…") { runTimelineCommand { session.nativeEditor.requestedWorkspace = .deliver } }' in ios_commands, 'iPad and Mac Catalyst Export… requests the Deliver workspace'
assert 'nativeEditor.panel = ' not in app and 'nativeEditor.panel = ' not in ios, 'No menu command sets the panel behind the layout'
show_page = session.split('func showPage(_ page: String) {', 1)[1].split('\n    }\n', 1)[0]
assert 'nativeEditor.requestedWorkspace = panel' in show_page and 'nativeEditor.panel = ' not in show_page, 'View > page items request the workspace'
shown = editor_view.split('private func showRequestedWorkspace(compact: Bool) {', 1)[1].split('\n    }\n', 1)[0]
assert 'model.requestedWorkspace = nil' in shown and 'select(panel, compact: compact)' in shown, 'A request is consumed once and takes the workspace button path'
assert '.onChange(of: model.requestedWorkspace, initial: true)' in editor_view, 'A request made before the editor is on screen is still shown'
select = editor_view.split('private func select(_ panel: NativePanel, compact: Bool = false) {', 1)[1].split('\n    }\n', 1)[0]
assert 'if panel == .media { mediaVisible = true }' in select and 'else { inspectorVisible = true }' in select, 'Selecting a workspace opens the column that shows it'
# Undo with a text field focused undoes the typing, on an iPad keyboard and Mac Catalyst as on the Mac.
undo = session.split('func undo(redo: Bool) {', 1)[1].split('\n    }\n', 1)[0]
mac_text, ios_text, project_undo = undo.index('as? NSTextView'), undo.index('EditorSession.focusedTextInput()'), undo.index('nativeEditor.undo(redo: redo)')
assert mac_text < ios_text < project_undo, 'Text undo is tried before the project undo on both platforms'
assert 'field is UITextField || field is UITextView' in undo and 'manager.canUndo' in undo and 'manager.canRedo' in undo
assert 'private func isTextInputActive() -> Bool { EditorSession.focusedTextInput() != nil }' in ios, 'Timeline commands and Undo agree on what a focused text field is'
print('Mac menu state checks passed.')
