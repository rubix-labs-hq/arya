#!/bin/sh
# Usage: test-mac-update.sh <previous signed .app> <new signed .dmg> <new version>
# Only replace a private copy, never an installed application.
set -eu
[ "$#" -eq 3 ] || exit 2
here=$(cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
ditto "$1" "$scratch/Arya.app"
cp "$2" "$scratch/update.dmg"
cat > "$scratch/main.swift" <<'SWIFT'
import Foundation
let root = URL(fileURLWithPath: CommandLine.arguments[1])
let installed = root.appendingPathComponent("Arya.app")
let candidate = CommandLine.arguments[2]
func version(_ app: URL) -> String {
    let data = try! Data(contentsOf: app.appendingPathComponent("Contents/Info.plist"))
    let plist = try! PropertyListSerialization.propertyList(from: data, format: nil) as! [String: Any]
    return plist["CFBundleShortVersionString"] as! String
}
let current = version(installed)
func stage() throws -> MacUpdateInstaller {
    try MacUpdateInstaller.stage(dmg: root.appendingPathComponent("update.dmg"), installed: installed, current: current, version: candidate)
}
precondition(!MacUpdateInstaller.eligible(installed))
let altered = try stage()
defer { altered.discard() }
try Data("changed".utf8).write(to: altered.staged.appendingPathComponent("Contents/Resources/altered"))
do { try altered.install(); fatalError("modified update accepted") } catch { precondition(version(installed) == current) }
let good = try stage()
defer { good.discard() }
try good.install()
precondition(version(installed) == candidate && version(good.staged) == current)
print("PASS: modified bundle rejected, signed update installed, previous copy retained")
SWIFT
swiftc -D ARYA_DIRECT_DISTRIBUTION "$here/../App/macOS/MacUpdateInstaller.swift" "$scratch/main.swift" -o "$scratch/check"
"$scratch/check" "$scratch" "$3"
