"""Validate a previously signed Android candidate and publish its exact bytes."""
import hashlib
import json
import os
from pathlib import Path
from urllib.parse import quote
import re
import subprocess
import sys
import time


MANIFEST = "android-release.json"
CHECKSUMS = "SHA256SUMS.txt"
CHANGELOG_DIR = Path("changelog/android")
PACKAGE = "com.silverhand.android.stage1"
DEBUG_CERT = "0cc22c9aea95ac706d9afe6b10af9f419c4160ba8d246047fb23d058fde7a40a"
TAG = re.compile(r"android-v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)-mizuki")
SHA256 = re.compile(r"[0-9a-f]{64}")
DRAFT_PREFIX = "<!-- android-mizuki-candidate "
DRAFT_MARKER = re.compile(r"^<!-- android-mizuki-candidate sha256:[0-9a-f]{64} versionCode=([1-9][0-9]{0,9}) -->$", re.M)
TEMPLATE_NOTES = re.compile(r"^Android APK,\s*versionCode\s+[0-9]+\.\s*See\s+SHA256SUMS\.txt\.?$", re.I)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def apk_name(version):
    """Asset name carries the release version: silverhand-mizuki-0.5.2.apk."""
    return f"silverhand-mizuki-{version.removesuffix('-mizuki')}.apk"


def changelog_path(version, changelog_dir=CHANGELOG_DIR):
    """Release notes path carries the bare semver: changelog/android/0.5.4.md."""
    bare = version.removesuffix("-mizuki")
    return Path(changelog_dir) / f"{bare}.md"


def load_release_notes(version, changelog_dir=CHANGELOG_DIR):
    """Load and validate non-empty, non-template release notes for an Android version."""
    bare = version.removesuffix("-mizuki")
    rel = f"changelog/android/{bare}.md"
    path = changelog_path(version, changelog_dir)
    require(path.is_file() and not path.is_symlink(), f"缺少 {rel}")
    text = path.read_text(encoding="utf-8").replace("\r\n", "\n").strip()
    require(bool(text), f"缺少 {rel}（文件为空）")
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    require(all(not line.startswith(DRAFT_PREFIX) for line in lines),
            f"{rel} 不能包含候选草稿标记 {DRAFT_PREFIX.strip()}")
    substantive = [
        line for line in lines
        if not TEMPLATE_NOTES.fullmatch(line) and not line.startswith("<!--") and not line.startswith("#")
    ]
    collapsed = re.sub(r"\s+", " ", " ".join(substantive)).strip()
    require(bool(substantive) and not TEMPLATE_NOTES.fullmatch(collapsed),
            f"缺少 {rel}（仅含模板句或空标题，缺少实际变更说明）")
    return text


def result(*command):
    return subprocess.check_output(command, text=True)


def validate_candidate(directory, env):
    tag = env["GITHUB_REF_NAME"]
    require(env["GITHUB_REF"] == f"refs/tags/{tag}" and TAG.fullmatch(tag), "Invalid release ref")
    require(env["GITHUB_REF_PROTECTED"] == "true", "Release tag must be protected")
    require(env["GH_REPO"] == "MizukiAAAAAisle/silverhand", "Unexpected release repository")
    name = apk_name(env["EXPECTED_VERSION"])
    files = {p.name for p in directory.iterdir() if p.is_file() and not p.is_symlink()}
    require(files == {name, MANIFEST, CHECKSUMS} and len(list(directory.iterdir())) == 3,
            "Unexpected candidate files")
    apk = directory / name
    sha = digest(apk)
    require((directory / CHECKSUMS).read_text() == f"{sha}  {name}\n", "APK checksum mismatch")
    tools = Path(env["ANDROID_HOME"]) / "build-tools/36.0.0"
    subprocess.run([tools / "zipalign", "-c", "-P", "16", "4", apk], check=True)
    signature = result(tools / "apksigner", "verify", "--print-certs", apk)
    certs = re.findall(r"^Signer #[0-9]+ certificate SHA-256 digest: (\S+)$", signature, re.M)
    cert = env["EXPECTED_CERT"]
    require(SHA256.fullmatch(cert) and cert != DEBUG_CERT and certs == [cert],
            "APK signer must match the pinned mizuki certificate")
    badging = result(tools / "aapt2", "dump", "badging", apk)
    application = re.search(r"^package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)' ",
                            badging, re.M)
    require(application, "Cannot read APK identity")
    package, code, version = application.groups()
    code = int(code)
    require(package == PACKAGE and version == env["EXPECTED_VERSION"] == tag.removeprefix("android-v")
            and 13 <= code <= 2_100_000_000, "APK package or version mismatch")
    expected = {
        "tag": tag, "commit": env["SOURCE_COMMIT"], "tree": env["SOURCE_TREE"],
        "versionName": version, "versionCode": code, "signerSha256": cert,
        "apkSha256": sha, "size": apk.stat().st_size,
        "run": env["CANDIDATE_RUN"], "attempt": env["CANDIDATE_ATTEMPT"],
    }
    require(json.loads((directory / MANIFEST).read_text()) == expected,
            "Candidate metadata does not match this tag, source, run, and APK")
    return expected


def validate_receipt(receipt, candidate):
    require(all(receipt[key] == candidate[key] for key in ("tag", "commit", "run", "attempt", "apkSha256")),
            "Approval receipt does not identify the downloaded candidate")
    gates = receipt["gates"]
    smoke = receipt["smoke"]
    require(gates["variant"] == "release" and gates["verdict"] == "pass"
            and type(gates["cleanupExit"]) is int and gates["cleanupExit"] == 0
            and type(gates["caExit"]) is int and gates["caExit"] == 0
            and gates["failedGates"] == [] and gates["apkSha256"] == candidate["apkSha256"]
            and SHA256.fullmatch(gates["reportSha256"]) and gates["evidence"].strip(),
            "Missing passing release gates for this APK")
    require(smoke["readbackSha256"] == candidate["apkSha256"] and smoke["firstLaunch"] is True
            and smoke["banner"] is True and smoke["toast"] is True
            and SHA256.fullmatch(smoke["reportSha256"]) and smoke["evidence"].strip(),
            "Missing passing physical smoke and readback for this APK")


def check_remote_tag(repo, candidate):
    # Resolve refs/tags/<tag> explicitly: a short ref name could be shadowed by a branch of
    # the same name, and annotated tags need one extra hop through the tag object.
    prefix = f"repos/{repo}"
    ref = json.loads(result("gh", "api", f"{prefix}/git/ref/tags/{quote(candidate['tag'], safe='')}"))
    target, kind = ref["object"]["sha"], ref["object"]["type"]
    require(kind in ("commit", "tag"), "The remote tag points at an unexpected object")
    if kind == "tag":
        target = json.loads(result("gh", "api", f"{prefix}/git/tags/{target}"))["object"]["sha"]
    require(target == candidate["commit"], "The remote tag no longer identifies this commit")


def create_draft(repo, tag, title, notes):
    """Create the draft through the API and keep the object it answers with.

    Reading the release back through a list (or even by tag) can lag right after creation,
    so the creation response is the authoritative handle on the new draft.
    """
    created = json.loads(result("gh", "api", "--method", "POST", f"repos/{repo}/releases",
                                "-f", f"tag_name={tag}", "-F", "draft=true", "-F", "prerelease=false",
                                "-f", f"name={title}", "-f", f"body={notes}"))
    require(created.get("tag_name") == tag and created.get("draft") is True,
            "Created release is not the requested draft")
    return created


def update_draft_body(repo, release_id, notes):
    """Keep an existing draft's body aligned with the validated release notes + marker."""
    updated = json.loads(result("gh", "api", "--method", "PATCH", f"repos/{repo}/releases/{release_id}",
                                "-f", f"body={notes}"))
    require(updated.get("id") == release_id and updated.get("draft") is True,
            "Updated release is not the requested draft")
    return updated


def release_by_id(repo, release_id):
    return json.loads(result("gh", "api", f"repos/{repo}/releases/{release_id}"))


def upload_asset(upload_url, path):
    """Upload through the release's own upload URL so the draft is never re-resolved by tag."""
    url = upload_url.split("{", 1)[0]
    result("gh", "api", "--method", "POST", f"{url}?name={quote(path.name)}",
           "-H", "Content-Type: application/octet-stream", "--input", str(path))


def publish_release(repo, release_id):
    # make_latest is a string field ("true"/"false"), so it goes through -f; draft and
    # prerelease are booleans and go through -F. Do not "unify" these flags.
    return json.loads(result("gh", "api", "--method", "PATCH", f"repos/{repo}/releases/{release_id}",
                             "-F", "draft=false", "-f", "make_latest=false"))


def releases(repo):
    pages = json.loads(result("gh", "api", "--paginate", "--slurp", f"repos/{repo}/releases?per_page=100"))
    return [release for page in pages for release in page]


def find_draft(history, tag, marker):
    matching = [release for release in history if release["tag_name"] == tag]
    if not matching:
        return None
    require(len(matching) == 1 and matching[0]["draft"], "An Android release already exists for this tag")
    draft, = matching
    markers = [line for line in (draft["body"] or "").splitlines() if line.startswith(DRAFT_PREFIX)]
    require(markers == [marker], "The existing draft belongs to a different or unknown candidate")
    return draft


def check_version_history(repo, candidate, history):
    for release in history:
        tag = release["tag_name"]
        if not TAG.fullmatch(tag) or tag == candidate["tag"]:
            continue
        if release["draft"]:
            matches = DRAFT_MARKER.findall(release["body"] or "")
            require(len(matches) == 1, "Cannot verify the versionCode of an existing Android draft")
            previous_code = int(matches[0])
        else:
            previous = json.loads(result("gh", "release", "download", tag, "--repo", repo,
                                         "--pattern", MANIFEST, "--output", "-"))
            require(previous["tag"] == tag and type(previous["versionCode"]) is int,
                    "Invalid metadata for a published Android release")
            previous_code = previous["versionCode"]
        require(13 <= previous_code < candidate["versionCode"],
                "Version code must increase beyond every previous Android release or draft")


def verified_assets(draft, expected):
    uploaded = set()
    for asset in draft["assets"]:
        name = asset["name"]
        require(name in expected and name not in uploaded and asset["state"] == "uploaded"
                and asset.get("digest") == expected[name],
                "Draft contains an unexpected or mismatched asset. Publication stopped.")
        uploaded.add(name)
    return uploaded


def publish(directory, candidate, repo, changelog_dir=CHANGELOG_DIR):
    tag = candidate["tag"]
    release_notes = load_release_notes(candidate["versionName"], changelog_dir)
    assets = (apk_name(candidate["versionName"]), CHECKSUMS, MANIFEST)
    expected = {name: "sha256:" + digest(directory / name) for name in assets}
    # Bind the draft to the original run/attempt and APK before uploading any assets.
    marker = f"{DRAFT_PREFIX}{expected[MANIFEST]} versionCode={candidate['versionCode']} -->"
    notes = f"{release_notes}\n\n{marker}"
    check_remote_tag(repo, candidate)
    history = releases(repo)
    draft = find_draft(history, tag, marker)
    check_version_history(repo, candidate, history)
    if draft is None:
        created = create_draft(repo, tag, f"Android {candidate['versionName']}", notes)
        draft = find_draft([created], tag, marker)
        require(draft is not None, "Created draft does not carry this candidate marker")
    elif (draft.get("body") or "").replace("\r\n", "\n") != notes:
        updated = update_draft_body(repo, draft["id"], notes)
        draft = find_draft([updated], tag, marker)
        require(draft is not None, "Updated draft does not carry this candidate marker")
    present = verified_assets(draft, expected)
    missing = [directory / name for name in expected if name not in present]
    for path in missing:
        upload_asset(draft["upload_url"], path)
    # Uploaded assets can take a moment to show up on the release object, so look again.
    for wait in (0, 1, 2, 4):
        if wait:
            time.sleep(wait)
        refreshed = find_draft([release_by_id(repo, draft["id"])], tag, marker)
        require(refreshed is not None and refreshed["id"] == draft["id"], "Release draft changed")
        if verified_assets(refreshed, expected) == expected.keys():
            break
    else:
        raise SystemExit("Draft uploads are incomplete. Publication stopped.")
    check_remote_tag(repo, candidate)
    published = publish_release(repo, draft["id"])
    require(published.get("draft") is False and published.get("prerelease") is False,
            "Release did not become public")
    # Read the published release once more: the assets that go out must still be ours.
    final = release_by_id(repo, draft["id"])
    try:
        present = verified_assets(final, expected)
    except SystemExit:
        raise SystemExit("Published release assets no longer match the candidate") from None
    require(present == expected.keys(), "Published release assets no longer match the candidate")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--check-notes":
        load_release_notes(sys.argv[2])
        sys.exit(0)
    directory = Path("signed")
    try:
        candidate = validate_candidate(directory, os.environ)
        validate_receipt(json.loads(os.environ["APPROVAL_RECEIPT"]), candidate)
        publish(directory, candidate, os.environ["GH_REPO"])
    except (KeyError, TypeError, ValueError) as error:
        raise SystemExit(f"Invalid Android release metadata or receipt ({type(error).__name__})") from None
