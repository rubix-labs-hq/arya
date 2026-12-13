#!/usr/bin/env python3
"""Inspect a built Arya App Store bundle without modifying it."""
import argparse
import json
import plistlib
import re
import subprocess
import sys
from pathlib import Path

FORBIDDEN_FILENAMES = {
    'node',
    'project-writer',
    'StoreKitTest.framework',
    'Reel Agent Bridge.command',
    'prepare-project-writer.mjs',
}
FORBIDDEN_BYTES = (
    b'buy.stripe.com',
    b'channel=mac-direct',
    b'channel=local-editor',
    b'channel=web-beta',
    b'--support-storekit-config',
)
FORBIDDEN_MAC_ENTITLEMENTS = (
    'com.apple.security.automation.apple-events',
    'com.apple.security.temporary-exception.apple-events',
    'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-library-validation',
)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def default_version(repo_root):
    spec = (repo_root / 'native/project.yml').read_text()
    match = re.search(r'^\s*MARKETING_VERSION:\s*"?([0-9.]+)"?', spec, re.M)
    require(match is not None, 'Missing MARKETING_VERSION in native/project.yml')
    return match.group(1)


def validate_bundle(app_path, version=None, unsigned=False, repo_root=None, run_cmd=subprocess.run):
    script_dir = Path(__file__).resolve().parent
    root = Path(repo_root).resolve() if repo_root is not None else script_dir.parents[1]
    expected_version = version or default_version(root)

    require(app_path.is_dir() and not app_path.is_symlink(), f'Expected a real app bundle directory: {app_path}')
    app = app_path.resolve()
    mac = (app / 'Contents/Info.plist').is_file()
    base = app / 'Contents' if mac else app
    info_path = base / 'Info.plist'
    require(info_path.is_file() and not info_path.is_symlink(), 'Missing Info.plist')
    info = plistlib.loads(info_path.read_bytes())
    require(isinstance(info, dict), 'Invalid Info.plist')
    require(info.get('CFBundleIdentifier') == 'app.reel.ios', 'Wrong App Store bundle identifier')
    require(info.get('CFBundleShortVersionString') == expected_version, 'Wrong marketing version')
    require(info.get('AppleAdsAttributionEnabled') is not True, 'AppleAdsAttributionEnabled must not be enabled in App Store bundle')

    executable_name = info.get('CFBundleExecutable')
    require(isinstance(executable_name, str) and bool(executable_name) and Path(executable_name).name == executable_name, 'Invalid CFBundleExecutable')
    exe = base / ('MacOS' if mac else '') / executable_name
    require(exe.is_file() and not exe.is_symlink(), 'Missing executable')

    # Privacy manifest must be present as a regular file and match the reviewed source when available.
    privacy_path = base / ('Resources/PrivacyInfo.xcprivacy' if mac else 'PrivacyInfo.xcprivacy')
    require(privacy_path.is_file() and not privacy_path.is_symlink(), 'Missing PrivacyInfo.xcprivacy')
    privacy_bytes = privacy_path.read_bytes()
    try:
        privacy_plist = plistlib.loads(privacy_bytes)
    except Exception as error:
        raise SystemExit(f'Invalid PrivacyInfo.xcprivacy: {error}') from error
    require(isinstance(privacy_plist, dict), 'PrivacyInfo.xcprivacy must be a plist dictionary')
    source_privacy = root / 'native/App/Shared/PrivacyInfo.xcprivacy'
    if source_privacy.is_file():
        require(privacy_bytes == source_privacy.read_bytes(), 'Bundled PrivacyInfo.xcprivacy does not match native/App/Shared/PrivacyInfo.xcprivacy')

    # Bundled editor third-party notices must ship in every App Store bundle.
    editor_dir = base / ('Resources/editor' if mac else 'editor')
    notices_path = editor_dir / 'THIRD_PARTY_NOTICES.md'
    require(notices_path.is_file() and not notices_path.is_symlink() and notices_path.stat().st_size > 0,
            'Missing bundled editor/THIRD_PARTY_NOTICES.md')

    # Direct-Mac agent helper directory must never ship in App Store bundles.
    agent_dir = editor_dir / 'agent'
    require(not agent_dir.exists() and not agent_dir.is_symlink(), 'Direct-Mac agent directory shipped: editor/agent')

    for f in app.rglob('*'):
        rel_parts = f.relative_to(app).parts
        for idx in range(len(rel_parts) - 1):
            if rel_parts[idx] == 'editor' and rel_parts[idx + 1] == 'agent':
                raise SystemExit(f'Direct-Mac agent directory shipped: {f.relative_to(app)}')
        require(f.suffix != '.storekit', f'Test configuration shipped: {f.name}')
        require(f.name not in FORBIDDEN_FILENAMES, f'Development or direct-Mac helper shipped: {f.name}')
        if f.is_file() and not f.is_symlink() and (f.suffix in {'.js', '.mjs', '.html', '.dylib'} or f == exe):
            data = f.read_bytes()
            for forbidden in FORBIDDEN_BYTES:
                require(forbidden not in data, f'Non-App-Store or test content shipped in {f.name}')

    # Ensure Mach-O binaries (including the main executable) do not strongly link unavailable Swift overlays.
    dylib_guard = script_dir / 'check-native-dylibs.py'
    require(dylib_guard.is_file(), 'Missing check-native-dylibs.py')
    dylib_result = run_cmd([sys.executable, '-I', '-S', '-B', str(dylib_guard), str(app)], capture_output=True, text=True)
    if dylib_result.returncode != 0:
        detail = (dylib_result.stderr or dylib_result.stdout or 'Native dylib check failed').strip()
        raise SystemExit(detail)

    if not unsigned:
        run_cmd(['codesign', '--verify', '--deep', '--strict', str(app)], check=True, capture_output=True)
        signed = run_cmd(['codesign', '-d', '--entitlements', ':-', str(app)], check=True, capture_output=True).stdout
        entitlements = plistlib.loads(signed)
        if mac:
            require(entitlements.get('com.apple.security.app-sandbox') is True, 'Mac App Store bundle is not sandboxed')
            for forbidden in FORBIDDEN_MAC_ENTITLEMENTS:
                require(forbidden not in entitlements, f'Unexpected Mac entitlement: {forbidden}')
            # Sign in with ChatGPT receives its OAuth callback on a 127.0.0.1 listener.
            require(entitlements.get('com.apple.security.network.server') is True, 'Mac App Store bundle cannot receive the ChatGPT sign-in callback')
        require(entitlements.get('get-task-allow') is not True, 'Release permits debugger attachment')

    return {
        'bundle': info['CFBundleIdentifier'],
        'version': info['CFBundleShortVersionString'],
        'platform': 'Mac App Store' if mac else 'iOS',
        'signatureChecked': not unsigned,
        'distributionContentChecked': True,
        'privacyManifestChecked': True,
        'noticesChecked': True,
        'dylibsChecked': True,
    }


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument('app', type=Path)
    p.add_argument('--unsigned', action='store_true', help='Allow an unsigned local development bundle')
    p.add_argument('--version', help='Expected marketing version (default: MARKETING_VERSION in native/project.yml)')
    a = p.parse_args(argv)
    report = validate_bundle(a.app, version=a.version, unsigned=a.unsigned)
    print(json.dumps(report))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
