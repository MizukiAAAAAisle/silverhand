"""Run with python3 -m unittest discover -s scripts/ci -p test_android_release.py."""
import importlib.util
import json
from pathlib import Path
import subprocess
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
        self.apk = release.apk_name(self.candidate["versionName"])
        self.assets = {}
        for name in (self.apk, release.CHECKSUMS, release.MANIFEST):
            file = self.directory / name
            file.write_bytes(name.encode())
            self.assets[name] = {"name": name, "state": "uploaded", "digest": "sha256:" + release.digest(file)}
        manifest_digest = self.assets[release.MANIFEST]["digest"]
        self.marker = f"<!-- android-mizuki-candidate {manifest_digest} versionCode=13 -->"
        self.changelog_dir = self.directory / "changelog"
        self.changelog_dir.mkdir()
        self.notes_text = "## 修复\n\n- 修复顶部安全区重叠（#128）。"
        (self.changelog_dir / "0.5.1.md").write_text(self.notes_text + "\n", encoding="utf-8")
        self.upload_url = f"https://uploads.github.com/repos/{self.repo}/releases/1/assets{{?name,label}}"
        self.draft = {"id": 1, "tag_name": self.tag, "draft": True,
                      "upload_url": self.upload_url,
                      "body": f"{self.notes_text}\n\n{self.marker}",
                      "assets": [self.assets[self.apk]]}

    def test_resumes_a_partial_draft_without_replacing_existing_asset(self):
        complete = self.draft | {"assets": list(self.assets.values())}
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[self.draft]),
              patch.object(release, "release_by_id", return_value=complete),
              patch.object(release, "upload_asset") as upload,
              patch.object(release, "publish_release", return_value={"draft": False, "prerelease": False}) as publish):
            release.publish(self.directory, self.candidate, self.repo, self.changelog_dir)
        self.assertEqual([call.args[1].name for call in upload.call_args_list],
                         [release.CHECKSUMS, release.MANIFEST])
        publish.assert_called_once_with(self.repo, self.draft["id"])

    def test_conflicting_asset_stops_before_upload_or_release(self):
        self.draft["assets"] = [self.assets[self.apk] | {"digest": "sha256:" + "0" * 64}]
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[self.draft]),
              patch.object(release, "upload_asset") as upload,
              patch.object(release, "publish_release", return_value={"draft": False, "prerelease": False}) as publish,
              self.assertRaisesRegex(SystemExit, "mismatched asset")):
            release.publish(self.directory, self.candidate, self.repo, self.changelog_dir)
        upload.assert_not_called()
        publish.assert_not_called()

    def test_different_candidate_cannot_use_even_an_empty_draft(self):
        self.draft |= {"assets": [], "body": "<!-- android-mizuki-candidate sha256:" + "0" * 64 + " versionCode=13 -->"}
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[self.draft]),
              patch.object(release, "create_draft") as create,
              patch.object(release, "upload_asset") as upload,
              patch.object(release, "publish_release", return_value={"draft": False, "prerelease": False}) as publish,
              self.assertRaisesRegex(SystemExit, "different or unknown candidate")):
            release.publish(self.directory, self.candidate, self.repo, self.changelog_dir)
        create.assert_not_called()
        upload.assert_not_called()
        publish.assert_not_called()

    def test_incomplete_draft_reserves_its_code(self):
        prior = [self.draft | {"tag_name": "android-v0.5.0-mizuki", "assets": []}]
        with self.assertRaisesRegex(SystemExit, "Version code must increase"):
            release.check_version_history(self.repo, self.candidate, prior)
        release.check_version_history(self.repo, self.candidate | {"versionCode": 14}, prior)

    def test_asset_name_carries_the_version(self):
        self.assertEqual(release.apk_name("0.5.2-mizuki"), "silverhand-mizuki-0.5.2.apk")
        self.assertEqual(release.apk_name("1.0.0-mizuki"), "silverhand-mizuki-1.0.0.apk")

    def test_creation_response_is_the_handle_on_the_new_draft(self):
        created = self.draft | {"assets": []}
        refreshed = created | {"assets": list(self.assets.values())}
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[]),
              patch.object(release, "create_draft", return_value=created) as create,
              patch.object(release, "release_by_id", return_value=refreshed),
              patch.object(release, "upload_asset") as upload,
              patch.object(release, "publish_release", return_value={"draft": False, "prerelease": False}) as publish):
            release.publish(self.directory, self.candidate, self.repo, self.changelog_dir)
        create.assert_called_once()
        self.assertEqual([call.args[0] for call in upload.call_args_list], [self.upload_url] * 3)
        self.assertEqual([call.args[1].name for call in upload.call_args_list],
                         [self.apk, release.CHECKSUMS, release.MANIFEST])
        publish.assert_called_once_with(self.repo, created["id"])

    def test_uploads_are_confirmed_by_id_after_a_partial_readback(self):
        created = self.draft | {"assets": []}
        partial = created | {"assets": [self.assets[self.apk]]}
        complete = created | {"assets": list(self.assets.values())}
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[]),
              patch.object(release, "create_draft", return_value=created) as create,
              patch.object(release, "release_by_id", side_effect=[partial, complete, complete]) as read,
              patch.object(release.time, "sleep"),
              patch.object(release, "upload_asset") as upload,
              patch.object(release, "publish_release", return_value={"draft": False, "prerelease": False}) as publish):
            release.publish(self.directory, self.candidate, self.repo, self.changelog_dir)
        create.assert_called_once()
        self.assertEqual(read.call_args_list, [call(self.repo, created["id"])] * 3)
        self.assertEqual(len(upload.call_args_list), 3)
        publish.assert_called_once_with(self.repo, created["id"])

    def test_published_assets_are_rechecked_after_going_public(self):
        complete = self.draft | {"assets": list(self.assets.values())}
        tampered = self.draft | {"assets": [self.assets[self.apk] | {"digest": "sha256:" + "1" * 64}]}
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[complete]),
              patch.object(release, "release_by_id", side_effect=[complete, tampered]),
              patch.object(release, "publish_release", return_value={"draft": False, "prerelease": False}),
              self.assertRaisesRegex(SystemExit, "no longer match")):
            release.publish(self.directory, self.candidate, self.repo, self.changelog_dir)

    def test_create_draft_rejects_a_response_for_another_tag(self):
        with (patch.object(release, "result", return_value=json.dumps(self.draft | {"tag_name": "other"})),
              self.assertRaisesRegex(SystemExit, "not the requested draft")):
            release.create_draft(self.repo, self.tag, "Android 0.5.1-mizuki", "notes")

    def test_check_remote_tag_follows_an_annotated_tag(self):
        ref = json.dumps({"object": {"sha": "tag-object", "type": "tag"}})
        tag = json.dumps({"object": {"sha": self.candidate["commit"] if "commit" in self.candidate
                                     else "9d36a61a8367390c490e38645ca5fad98a62086e"}})
        with patch.object(release, "result", side_effect=[ref, tag]) as api:
            release.check_remote_tag(self.repo, self.candidate | {"commit": "9d36a61a8367390c490e38645ca5fad98a62086e"})
        self.assertEqual([call.args[2] for call in api.call_args_list],
                         [f"repos/{self.repo}/git/ref/tags/{self.tag}", "repos/%s/git/tags/tag-object" % self.repo])

    def test_check_remote_tag_accepts_a_lightweight_tag(self):
        ref = json.dumps({"object": {"sha": "9d36a61a8367390c490e38645ca5fad98a62086e", "type": "commit"}})
        with patch.object(release, "result", return_value=ref) as api:
            release.check_remote_tag(self.repo, self.candidate | {"commit": "9d36a61a8367390c490e38645ca5fad98a62086e"})
        self.assertEqual(api.call_count, 1)

    def test_create_draft_uses_changelog_body_plus_standalone_marker(self):
        created = self.draft | {"assets": []}
        refreshed = created | {"assets": list(self.assets.values())}
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[]),
              patch.object(release, "create_draft", return_value=created) as create,
              patch.object(release, "release_by_id", return_value=refreshed),
              patch.object(release, "upload_asset"),
              patch.object(release, "publish_release", return_value={"draft": False, "prerelease": False})):
            release.publish(self.directory, self.candidate, self.repo, self.changelog_dir)
        create.assert_called_once_with(
            self.repo, self.tag, "Android 0.5.1-mizuki", f"{self.notes_text}\n\n{self.marker}"
        )

    def test_missing_blank_or_template_changelog_blocks_before_creating_draft(self):
        cases = [
            ("missing", None, "缺少 changelog/android/0.5.1.md"),
            ("blank", "   \n\t\n", "缺少 changelog/android/0.5.1.md"),
            ("template", "Android APK, versionCode 13. See SHA256SUMS.txt.\n", "仅含模板句"),
            ("wrapped_template", "Android APK, versionCode 13.\nSee SHA256SUMS.txt.\n", "仅含模板句"),
            ("headings_only", "## 修复\n\n## 已知限制\n", "仅含模板句或空标题"),
            ("marker", f"## Notes\n\n{self.marker}\n", "不能包含候选草稿标记"),
        ]
        notes_file = self.changelog_dir / "0.5.1.md"
        for name, content, pattern in cases:
            with self.subTest(case=name):
                if content is None:
                    notes_file.unlink(missing_ok=True)
                else:
                    notes_file.write_text(content, encoding="utf-8")
                with (patch.object(release, "check_remote_tag") as check_tag,
                      patch.object(release, "create_draft") as create,
                      self.assertRaisesRegex(SystemExit, pattern)):
                    release.publish(self.directory, self.candidate, self.repo, self.changelog_dir)
                check_tag.assert_not_called()
                create.assert_not_called()

    def test_resume_updates_stale_draft_body_while_preserving_marker(self):
        stale = self.draft | {"body": f"Android APK\n\n{self.marker}"}
        synced = self.draft | {"body": f"{self.notes_text}\n\n{self.marker}"}
        complete = synced | {"assets": list(self.assets.values())}
        with (patch.object(release, "check_remote_tag"),
              patch.object(release, "releases", return_value=[stale]),
              patch.object(release, "update_draft_body", return_value=synced) as update_body,
              patch.object(release, "release_by_id", return_value=complete),
              patch.object(release, "upload_asset"),
              patch.object(release, "publish_release", return_value={"draft": False, "prerelease": False})):
            release.publish(self.directory, self.candidate, self.repo, self.changelog_dir)
        update_body.assert_called_once_with(self.repo, stale["id"], f"{self.notes_text}\n\n{self.marker}")


if __name__ == "__main__":
    unittest.main()
