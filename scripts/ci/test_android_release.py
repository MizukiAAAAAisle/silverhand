"""Run with python3 -m unittest discover -s scripts/ci -p test_android_release.py."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import call, patch


spec = importlib.util.spec_from_file_location("android_release", Path(__file__).with_name("android-release.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class DraftPublicationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.tag = "android-v0.5.1-mizuki"
        self.repo = "MizukiAAAAAisle/silverhand"
        self.candidate = {"tag": self.tag, "versionCode": 13, "versionName": "0.5.1-mizuki"}
        self.assets = {}
        for name in (release.APK, release.CHECKSUMS, release.MANIFEST):
            file = self.directory / name
            file.write_bytes(name.encode())
            self.assets[name] = {"name": name, "state": "uploaded", "digest": "sha256:" + release.digest(file)}
        manifest_digest = self.assets[release.MANIFEST]["digest"]
        self.draft = {"id": 1, "tag_name": self.tag, "draft": True,
                      "body": f"Android APK\n\n<!-- android-mizuki-candidate {manifest_digest} versionCode=13 -->",
                      "assets": [self.assets[release.APK]]}

    def test_resumes_a_partial_draft_without_replacing_existing_asset(self):
        complete = self.draft | {"assets": list(self.assets.values())}
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", side_effect=[[self.draft], [complete]]),
              patch.object(release.subprocess, "run") as gh):
            release.publish(self.directory, self.candidate, self.repo)
        self.assertEqual(gh.call_args_list, [
            call(["gh", "release", "upload", self.tag, "--repo", self.repo,
                  str(self.directory / release.CHECKSUMS), str(self.directory / release.MANIFEST)], check=True),
            call(["gh", "release", "edit", self.tag, "--repo", self.repo, "--draft=false", "--latest=false"],
                 check=True),
        ])

    def test_conflicting_asset_stops_before_upload_or_release(self):
        self.draft["assets"] = [self.assets[release.APK] | {"digest": "sha256:" + "0" * 64}]
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[self.draft]),
              patch.object(release.subprocess, "run") as gh,
              self.assertRaisesRegex(SystemExit, "mismatched asset")):
            release.publish(self.directory, self.candidate, self.repo)
        gh.assert_not_called()

    def test_different_candidate_cannot_use_even_an_empty_draft(self):
        self.draft |= {"assets": [], "body": "<!-- android-mizuki-candidate sha256:" + "0" * 64 + " versionCode=13 -->"}
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[self.draft]),
              patch.object(release.subprocess, "run") as gh,
              self.assertRaisesRegex(SystemExit, "different or unknown candidate")):
            release.publish(self.directory, self.candidate, self.repo)
        gh.assert_not_called()

    def test_incomplete_draft_reserves_its_code(self):
        prior = [self.draft | {"tag_name": "android-v0.5.0-mizuki", "assets": []}]
        with self.assertRaisesRegex(SystemExit, "Version code must increase"):
            release.check_version_history(self.repo, self.candidate, prior)
        release.check_version_history(self.repo, self.candidate | {"versionCode": 14}, prior)


if __name__ == "__main__":
    unittest.main()
