#!/usr/bin/env python3
"""Unit tests for native/scripts/validate-app-store.py."""
import importlib.util
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import unittest
from types import SimpleNamespace

SCRIPT = Path(__file__).with_name('validate-app-store.py')
spec = importlib.util.spec_from_file_location('validate_app_store', SCRIPT)
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)
REPO = Path(__file__).resolve().parents[2]


class ValidateAppStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='arya-validate-store-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.source_privacy = (REPO / 'native/App/Shared/PrivacyInfo.xcprivacy').read_bytes()

    def make_app(self, platform='ios', version='1.4.11'):
        app = self.root / f'{platform}-Arya.app'
        mac = platform == 'macos'
        base = app / 'Contents' if mac else app
        exe_dir = base / 'MacOS' if mac else base
        exe_dir.mkdir(parents=True, exist_ok=True)
        exe = exe_dir / 'Arya'
        shutil.copyfile('/usr/bin/true', exe)
        exe.chmod(0o755)
        info = {
            'CFBundleIdentifier': 'app.reel.ios',
            'CFBundleShortVersionString': version,
            'CFBundleExecutable': 'Arya',
            'AppleAdsAttributionEnabled': False,
        }
        if mac:
            info['LSMinimumSystemVersion'] = '14.0'
        else:
            info['MinimumOSVersion'] = '17.0'
        (base / 'Info.plist').write_bytes(plistlib.dumps(info))
        privacy = base / ('Resources/PrivacyInfo.xcprivacy' if mac else 'PrivacyInfo.xcprivacy')
        privacy.parent.mkdir(parents=True, exist_ok=True)
        privacy.write_bytes(self.source_privacy)
        editor = base / ('Resources/editor' if mac else 'editor')
        (editor / 'web').mkdir(parents=True, exist_ok=True)
        (editor / 'web/index.html').write_text('<!doctype html><title>Arya</title>\n')
        (editor / 'THIRD_PARTY_NOTICES.md').write_text('# Third-party notices\n')
        return app, base, editor

    def test_script_has_no_assert_statements(self):
        source = SCRIPT.read_text()
        for line in source.splitlines():
            self.assertFalse(line.lstrip().startswith('assert '), f'validate-app-store.py must not use assert: {line}')

    def test_valid_ios_and_mac_catalyst_bundles_pass_unsigned(self):
        for platform, expected_label in [('ios', 'iOS'), ('macos', 'Mac App Store')]:
            with self.subTest(platform=platform):
                app, _, _ = self.make_app(platform=platform, version='1.4.11')
                report = validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO)
                self.assertEqual(report['platform'], expected_label)
                self.assertEqual(report['bundle'], 'app.reel.ios')
                self.assertTrue(report['privacyManifestChecked'])
                self.assertTrue(report['noticesChecked'])
                self.assertTrue(report['dylibsChecked'])
                self.assertFalse(report['signatureChecked'])

    def test_rejects_direct_mac_agent_and_writer_artifacts(self):
        for platform in ('ios', 'macos'):
            with self.subTest(platform=platform):
                app, _, editor = self.make_app(platform=platform)
                (editor / 'agent').mkdir()
                with self.assertRaises(SystemExit) as ctx:
                    validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO)
                self.assertIn('agent', str(ctx.exception))

                shutil.rmtree(editor / 'agent')
                bridge = editor / 'Reel Agent Bridge.command'
                bridge.write_text('#!/bin/sh\n')
                with self.assertRaises(SystemExit) as ctx:
                    validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO)
                self.assertIn('Reel Agent Bridge.command', str(ctx.exception))

                bridge.unlink()
                scripts = editor / 'scripts'
                scripts.mkdir()
                writer = scripts / 'prepare-project-writer.mjs'
                writer.write_text('export {}\n')
                with self.assertRaises(SystemExit) as ctx:
                    validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO)
                self.assertIn('prepare-project-writer.mjs', str(ctx.exception))

    def test_rejects_missing_or_mismatched_privacy_manifest(self):
        app, base, _ = self.make_app('ios')
        privacy = base / 'PrivacyInfo.xcprivacy'
        privacy.unlink()
        with self.assertRaises(SystemExit) as ctx:
            validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO)
        self.assertIn('PrivacyInfo.xcprivacy', str(ctx.exception))

        privacy.write_bytes(plistlib.dumps({'NSPrivacyTracking': False}))
        with self.assertRaises(SystemExit) as ctx:
            validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO)
        self.assertIn('does not match', str(ctx.exception))

    def test_rejects_apple_ads_attribution_enabled_and_missing_notices(self):
        app, base, editor = self.make_app('ios')
        info_path = base / 'Info.plist'
        info = plistlib.loads(info_path.read_bytes())
        info['AppleAdsAttributionEnabled'] = True
        info_path.write_bytes(plistlib.dumps(info))
        with self.assertRaises(SystemExit) as ctx:
            validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO)
        self.assertIn('AppleAdsAttributionEnabled', str(ctx.exception))

        info['AppleAdsAttributionEnabled'] = False
        info_path.write_bytes(plistlib.dumps(info))
        (editor / 'THIRD_PARTY_NOTICES.md').unlink()
        with self.assertRaises(SystemExit) as ctx:
            validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO)
        self.assertIn('THIRD_PARTY_NOTICES.md', str(ctx.exception))

    def test_rejects_forbidden_bytes_and_failed_dylib_check(self):
        app, _, editor = self.make_app('macos')
        (editor / 'web/app.js').write_text('const u = "https://buy.stripe.com/test";\n')
        with self.assertRaises(SystemExit) as ctx:
            validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO)
        self.assertIn('Non-App-Store', str(ctx.exception))
        (editor / 'web/app.js').unlink()

        def failing_dylib(cmd, **kwargs):
            if any('check-native-dylibs.py' in str(part) for part in cmd):
                return SimpleNamespace(returncode=1, stdout='', stderr='Arya.app strongly links /usr/lib/swift/libswiftWebKit.dylib')
            return subprocess.run(cmd, **kwargs)

        with self.assertRaises(SystemExit) as ctx:
            validator.validate_bundle(app, version='1.4.11', unsigned=True, repo_root=REPO, run_cmd=failing_dylib)
        self.assertIn('libswiftWebKit.dylib', str(ctx.exception))

    def test_signed_mac_entitlements_checked(self):
        app, _, _ = self.make_app('macos')
        entitlements = {
            'com.apple.security.app-sandbox': True,
            'com.apple.security.network.server': True,
            'get-task-allow': False,
        }

        def fake_run(cmd, **kwargs):
            if cmd[0] == 'codesign' and '--entitlements' in cmd:
                return SimpleNamespace(returncode=0, stdout=plistlib.dumps(entitlements), stderr=b'')
            if cmd[0] == 'codesign':
                return SimpleNamespace(returncode=0, stdout=b'', stderr=b'')
            return subprocess.run(cmd, **kwargs)

        report = validator.validate_bundle(app, version='1.4.11', unsigned=False, repo_root=REPO, run_cmd=fake_run)
        self.assertTrue(report['signatureChecked'])

        entitlements['com.apple.security.automation.apple-events'] = True
        with self.assertRaises(SystemExit) as ctx:
            validator.validate_bundle(app, version='1.4.11', unsigned=False, repo_root=REPO, run_cmd=fake_run)
        self.assertIn('Unexpected Mac entitlement', str(ctx.exception))


if __name__ == '__main__':
    unittest.main()
