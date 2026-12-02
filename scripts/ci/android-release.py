"""Validate a previously signed Android candidate and publish its exact bytes."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess


APK = "silverhand-mizuki.apk"
MANIFEST = "android-release.json"
CHECKSUMS = "SHA256SUMS.txt"
PACKAGE = "com.silverhand.android.stage1"
DEBUG_CERT = "0cc22c9aea95ac706d9afe6b10af9f419c4160ba8d246047fb23d058fde7a40a"
TAG = re.compile(r"android-v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)-mizuki")
SHA256 = re.compile(r"[0-9a-f]{64}")
DRAFT_PREFIX = "<!-- android-mizuki-candidate "
DRAFT_MARKER = re.compile(r"^<!-- android-mizuki-candidate sha256:[0-9a-f]{64} versionCode=([1-9][0-9]{0,9}) -->$", re.M)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def result(*command):
    return subprocess.check_output(command, text=True)


def validate_candidate(directory, env):
    tag = env["GITHUB_REF_NAME"]
    require(env["GITHUB_REF"] == f"refs/tags/{tag}" and TAG.fullmatch(tag), "Invalid release ref")
    require(env["GITHUB_REF_PROTECTED"] == "true", "Release tag must be protected")
    require(env["GH_REPO"] == "MizukiAAAAAisle/silverhand", "Unexpected release repository")
    files = {p.name for p in directory.iterdir() if p.is_file() and not p.is_symlink()}
    require(files == {APK, MANIFEST, CHECKSUMS} and len(list(directory.iterdir())) == 3,
            "Unexpected candidate files")
    apk = directory / APK
    sha = digest(apk)
    require((directory / CHECKSUMS).read_text() == f"{sha}  {APK}\n", "APK checksum mismatch")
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
    # commits/{ref} dereferences annotated tags; commits/tags/... does not exist (422).
    prefix = f"repos/{repo}"
    commit = result("gh", "api", f"{prefix}/commits/{candidate['tag']}", "--jq", ".sha").strip()
    require(commit == candidate["commit"], "The remote tag no longer identifies this commit")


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


def publish(directory, candidate, repo):
    tag = candidate["tag"]
    expected = {name: "sha256:" + digest(directory / name) for name in (APK, CHECKSUMS, MANIFEST)}
    # Bind the draft to the original run/attempt and APK before uploading any assets.
    marker = f"{DRAFT_PREFIX}{expected[MANIFEST]} versionCode={candidate['versionCode']} -->"
    check_remote_tag(repo, candidate)
    history = releases(repo)
    draft = find_draft(history, tag, marker)
    check_version_history(repo, candidate, history)
    if draft is None:
        notes = f"Android APK, versionCode {candidate['versionCode']}. See SHA256SUMS.txt.\n\n{marker}"
        subprocess.run(
            ["gh", "release", "create", tag, "--repo", repo, "--draft", "--latest=false", "--verify-tag",
             "--title", f"Android {candidate['versionName']}", "--notes", notes],
            check=True,
        )
        draft = find_draft(releases(repo), tag, marker)
        require(draft is not None, "Release draft is missing")
    present = verified_assets(draft, expected)
    missing = [str(directory / name) for name in expected if name not in present]
    if missing:
        subprocess.run(["gh", "release", "upload", tag, "--repo", repo, *missing], check=True)
    refreshed = find_draft(releases(repo), tag, marker)
    require(refreshed is not None and refreshed["id"] == draft["id"], "Release draft changed")
    require(verified_assets(refreshed, expected) == expected.keys(),
            "Draft uploads are incomplete. Publication stopped.")
    check_remote_tag(repo, candidate)
    subprocess.run(["gh", "release", "edit", tag, "--repo", repo, "--draft=false", "--latest=false"],
                   check=True)


if __name__ == "__main__":
    directory = Path("signed")
    try:
        candidate = validate_candidate(directory, os.environ)
        validate_receipt(json.loads(os.environ["APPROVAL_RECEIPT"]), candidate)
        publish(directory, candidate, os.environ["GH_REPO"])
    except (KeyError, TypeError, ValueError) as error:
        raise SystemExit(f"Invalid Android release metadata or receipt ({type(error).__name__})") from None
