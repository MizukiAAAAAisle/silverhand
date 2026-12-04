#!/usr/bin/env bash
set -euo pipefail

# Rebuilds apps/android/toolchain/libFoundationNetworking-android-arm64-0.5.3.so
# from pinned Swift 6.4.1-RELEASE sources + 3 local patches + pinned curl 8.13.0
# (compiled against BoringSSL fips-20220613 headers and linked with the pinned
# Swift 6.4.1 Android SDK static archives), then verifies ABI parity and full
# 42-section ELF anti-drift parity against the checked-in binary.

readonly SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
readonly PATCH_DIR="$SCRIPT_DIR/patches"
readonly CHECKED_IN_SO="$SCRIPT_DIR/libFoundationNetworking-android-arm64-0.5.3.so"

readonly SWIFT_CORELIBS_REPO="https://github.com/swiftlang/swift-corelibs-foundation.git"
readonly SWIFT_CORELIBS_COMMIT="02cda20b92c2b222dbb500fe5e991a902757d244"
readonly CURL_REPO="https://github.com/curl/curl.git"
readonly CURL_COMMIT="1c3149881769e7bd79b072e48374e4c2b3678b2f"
readonly BORINGSSL_REPO="https://boringssl.googlesource.com/boringssl"
readonly BORINGSSL_COMMIT="9d99d8150a51544734747c7fcbac4794e11e326b"
readonly TARGET_TRIPLE="aarch64-unknown-linux-android23"

# Pinned static archive SHA-256s:
# - libcurl.a (curl-8_13_0 built via CMake/NDK r30) when supplied via --libcurl-a
# - SDK static archives from swift-6.4.1-RELEASE_android.artifactbundle
readonly EXPECTED_NEW_LIBCURL_SHA256="6a0aace7e0e55a628db3dc8b98c4b33712d736c20aba86dfa50ed1f639d30776"
readonly EXPECTED_CFURLSESSION_SHA256="382a6b86c2a0040163444fc8355d6a4c88a1c223d179bc63010495c301f70919"
readonly EXPECTED_LIBSSL_SHA256="9ea7f68c661ccda2c535759c5ea86a2869918ece4618ba04c743a2ebc308193e"
readonly EXPECTED_LIBCRYPTO_SHA256="32d79642859a602155fcae3bc6c40be3c2e3dc4f086f543b5e1f17dc1170c69d"

usage() {
    cat <<'EOF'
Usage: build-foundation-networking.sh [options]

Required environment variables (or set SILVERHAND_ANDROID_ENV to source them):
  SWIFT_ANDROID_TOOLCHAIN   Path to swift-6.4.1-RELEASE.xctoolchain
  SWIFT_ANDROID_SDK_BUNDLE  Path to swift-6.4.1-RELEASE_android.artifactbundle
  ANDROID_NDK_HOME          Path to android-ndk-r30

Options:
  --output <dir>                Output directory for build artifacts (default: temp dir)
  --source-dir <dir>            Existing git clone/mirror of swift-corelibs-foundation
                                containing commit 02cda20b92c2b222dbb500fe5e991a902757d244
  --curl-source-dir <dir>       Existing git clone/mirror of curl containing tag curl-8_13_0
                                (commit 1c3149881769e7bd79b072e48374e4c2b3678b2f)
  --boringssl-source-dir <dir>  Existing git clone/mirror of boringssl containing tag
                                fips-20220613 (commit 9d99d8150a51544734747c7fcbac4794e11e326b)
  --libcurl-a <path>            Prebuilt curl 8.13.0 static libcurl.a (verified against
                                pinned SHA-256 6a0aace7...); skips CMake curl build
  --skip-drift-check            Build and verify ABI only; skip section comparison against
                                the checked-in libFoundationNetworking-android-arm64-0.5.3.so
EOF
}

OUTPUT_DIR=""
SOURCE_DIR=""
CURL_SOURCE_DIR=""
BORINGSSL_SOURCE_DIR=""
PREBUILT_LIBCURL_A=""
SKIP_DRIFT_CHECK=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --output)
            OUTPUT_DIR="${2:?Missing value for --output}"
            shift 2
            ;;
        --source-dir)
            SOURCE_DIR="${2:?Missing value for --source-dir}"
            shift 2
            ;;
        --curl-source-dir)
            CURL_SOURCE_DIR="${2:?Missing value for --curl-source-dir}"
            shift 2
            ;;
        --boringssl-source-dir)
            BORINGSSL_SOURCE_DIR="${2:?Missing value for --boringssl-source-dir}"
            shift 2
            ;;
        --libcurl-a)
            PREBUILT_LIBCURL_A="${2:?Missing value for --libcurl-a}"
            shift 2
            ;;
        --skip-drift-check)
            SKIP_DRIFT_CHECK=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Unknown argument: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

if [[ -n "${SILVERHAND_ANDROID_ENV:-}" && -f "$SILVERHAND_ANDROID_ENV" ]]; then
    # shellcheck disable=SC1090
    source "$SILVERHAND_ANDROID_ENV"
fi

: "${SWIFT_ANDROID_TOOLCHAIN:?Set SWIFT_ANDROID_TOOLCHAIN to swift-6.4.1-RELEASE.xctoolchain}"
: "${SWIFT_ANDROID_SDK_BUNDLE:?Set SWIFT_ANDROID_SDK_BUNDLE to swift-6.4.1-RELEASE_android.artifactbundle}"
: "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to android-ndk-r30}"

if [[ -z "$OUTPUT_DIR" ]]; then
    OUTPUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/foundation-networking-build.XXXXXX")"
else
    mkdir -p "$OUTPUT_DIR"
fi
OUTPUT_DIR="$(cd "$OUTPUT_DIR" && pwd)"

SWIFT_BIN="$SWIFT_ANDROID_TOOLCHAIN/usr/bin/swiftc"
SDK_ROOT="$SWIFT_ANDROID_SDK_BUNDLE/swift-android"
RESOURCES="$SDK_ROOT/swift-resources/usr/lib/swift-aarch64"
DYNAMIC_DIR="$RESOURCES/android"
ARCHIVE_DIR="$SDK_ROOT/swift-resources/usr/lib/swift_static-aarch64/android"
HEADERS_DIR="$RESOURCES/CoreFoundation"

NDK_HOST_DIR=""
for candidate in "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/darwin-x86_64" \
                 "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/darwin-arm64" \
                 "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64"; do
    if [[ -d "$candidate/bin" ]]; then
        NDK_HOST_DIR="$candidate"
        break
    fi
done
if [[ -z "$NDK_HOST_DIR" ]]; then
    echo "Could not locate NDK LLVM toolchain bin directory under $ANDROID_NDK_HOME" >&2
    exit 1
fi
NDK_BIN="$NDK_HOST_DIR/bin"

sha256_file() {
    python3 -c 'import hashlib, pathlib, sys; print(hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest())' "$1"
}

verify_file_sha() {
    local label="$1"
    local path="$2"
    local expected="$3"
    if [[ ! -f "$path" ]]; then
        echo "Missing required archive $label: $path" >&2
        exit 1
    fi
    local actual
    actual="$(sha256_file "$path")"
    if [[ "$actual" != "$expected" ]]; then
        echo "Archive SHA-256 mismatch for $label: expected $expected, got $actual" >&2
        exit 1
    fi
    echo "Verified $label SHA-256: $actual"
}

checkout_pinned_git() {
    local repo_url="$1"
    local commit="$2"
    local local_mirror="$3"
    local dest="$4"
    if [[ -n "$local_mirror" ]]; then
        git clone --no-checkout "$local_mirror" "$dest" >/dev/null
        git -C "$dest" checkout --detach "$commit" >/dev/null
    else
        git init --quiet "$dest"
        git -C "$dest" remote add origin "$repo_url"
        git -C "$dest" fetch --depth 1 origin "$commit"
        git -C "$dest" checkout --detach FETCH_HEAD >/dev/null
    fi
    local actual
    actual="$(git -C "$dest" rev-parse HEAD)"
    if [[ "$actual" != "$commit" ]]; then
        echo "Commit mismatch in $dest: expected $commit, got $actual" >&2
        exit 1
    fi
}

echo "[1/7] Verifying pinned Swift 6.4.1 Android SDK static archives..."
verify_file_sha "SDK lib_CFURLSessionInterface.a" "$ARCHIVE_DIR/lib_CFURLSessionInterface.a" "$EXPECTED_CFURLSESSION_SHA256"
verify_file_sha "SDK libssl.a" "$ARCHIVE_DIR/libssl.a" "$EXPECTED_LIBSSL_SHA256"
verify_file_sha "SDK libcrypto.a" "$ARCHIVE_DIR/libcrypto.a" "$EXPECTED_LIBCRYPTO_SHA256"

echo "[2/7] Preparing curl 8.13.0 static libcurl.a (arm64-v8a / android-23 / BoringSSL)..."
if [[ -n "$PREBUILT_LIBCURL_A" ]]; then
    verify_file_sha "prebuilt libcurl.a (8.13.0)" "$PREBUILT_LIBCURL_A" "$EXPECTED_NEW_LIBCURL_SHA256"
    LIBCURL_A="$PREBUILT_LIBCURL_A"
else
    CURL_CHECKOUT="$(mktemp -d "$OUTPUT_DIR/curl-8.13.0.XXXXXX")"
    BSSL_CHECKOUT="$(mktemp -d "$OUTPUT_DIR/boringssl-fips-20220613.XXXXXX")"
    CURL_BUILD="$(mktemp -d "$OUTPUT_DIR/build-curl-8.13.0.XXXXXX")"
    checkout_pinned_git "$CURL_REPO" "$CURL_COMMIT" "$CURL_SOURCE_DIR" "$CURL_CHECKOUT"
    checkout_pinned_git "$BORINGSSL_REPO" "$BORINGSSL_COMMIT" "$BORINGSSL_SOURCE_DIR" "$BSSL_CHECKOUT"
    echo "Checked out curl commit: $CURL_COMMIT"
    echo "Checked out BoringSSL headers commit: $BORINGSSL_COMMIT"

    cmake -S "$CURL_CHECKOUT" -B "$CURL_BUILD" \
        -DCMAKE_TOOLCHAIN_FILE="$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake" \
        -DANDROID_ABI=arm64-v8a \
        -DANDROID_PLATFORM=android-23 \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
        -DCMAKE_C_FLAGS="-ffile-prefix-map=$CURL_CHECKOUT=/curl-src -ffile-prefix-map=$CURL_BUILD=/curl-build" \
        -DBUILD_SHARED_LIBS=OFF \
        -DBUILD_STATIC_LIBS=ON \
        -DBUILD_CURL_EXE=OFF \
        -DBUILD_TESTING=OFF \
        -DCURL_USE_OPENSSL=ON \
        -DOPENSSL_INCLUDE_DIR="$BSSL_CHECKOUT/include" \
        -DOPENSSL_SSL_LIBRARY="$ARCHIVE_DIR/libssl.a" \
        -DOPENSSL_CRYPTO_LIBRARY="$ARCHIVE_DIR/libcrypto.a" \
        -DCURL_ZLIB=ON \
        -DCURL_USE_LIBPSL=OFF \
        -DCURL_USE_LIBSSH2=OFF \
        -DCURL_BROTLI=OFF \
        -DCURL_ZSTD=OFF \
        -DUSE_NGHTTP2=OFF \
        -DUSE_LIBIDN2=OFF \
        -DENABLE_THREADED_RESOLVER=ON \
        -DENABLE_IPV6=ON \
        > "$CURL_BUILD/cmake-configure.log" 2>&1
    cmake --build "$CURL_BUILD" --target libcurl_static --parallel > "$CURL_BUILD/cmake-build.log" 2>&1
    LIBCURL_A="$CURL_BUILD/lib/libcurl.a"
    echo "Built libcurl.a (8.13.0): SHA-256 $(sha256_file "$LIBCURL_A")"
fi

echo "[3/7] Preparing swift-corelibs-foundation at pinned commit $SWIFT_CORELIBS_COMMIT..."
CHECKOUT_DIR="$(mktemp -d "$OUTPUT_DIR/swift-corelibs-foundation.XXXXXX")"
checkout_pinned_git "$SWIFT_CORELIBS_REPO" "$SWIFT_CORELIBS_COMMIT" "$SOURCE_DIR" "$CHECKOUT_DIR"
echo "Checked out swift-corelibs-foundation commit: $SWIFT_CORELIBS_COMMIT"

echo "[4/7] Applying 4 pinned patches..."
for patch_name in pr5255-websocket-fragments.diff reentrancy-guard.diff ws-drain-before-close.diff multihandle-deinit-lifecycle.diff; do
    patch_file="$PATCH_DIR/$patch_name"
    if [[ ! -f "$patch_file" ]]; then
        echo "Missing patch file: $patch_file" >&2
        exit 1
    fi
    git -C "$CHECKOUT_DIR" apply --check "$patch_file"
    git -C "$CHECKOUT_DIR" apply "$patch_file"
    echo "Applied $patch_name (SHA-256 $(sha256_file "$patch_file"))"
done

echo "[5/7] Extracting CMakeLists.txt source list and SDK export map..."
"$NDK_BIN/llvm-nm" --dynamic --defined-only --extern-only --format=posix \
    "$DYNAMIC_DIR/libFoundationNetworking.so" |
    awk '{print $1}' | LC_ALL=C sort -u > "$OUTPUT_DIR/sdk-exports.txt"
{
    printf '{\n  global:\n'
    awk '{printf "    %s;\n", $0}' "$OUTPUT_DIR/sdk-exports.txt"
    printf '  local: *;\n};\n'
} > "$OUTPUT_DIR/sdk-exports.map"

SHIM_DIR="$CHECKOUT_DIR/Sources/_CFURLSessionInterface/include"
SOURCES=()
while IFS= read -r file; do
    SOURCES+=("$file")
done < <(sed -n '/^add_library(FoundationNetworking/,/swift)/p' \
    "$CHECKOUT_DIR/Sources/FoundationNetworking/CMakeLists.txt" |
    sed -nE 's/^    ([^ ]+\.swift)\)?$/\1/p')

if [[ "${#SOURCES[@]}" -ne 32 ]]; then
    echo "Expected 32 FoundationNetworking Swift source files from CMakeLists.txt, got ${#SOURCES[@]}" >&2
    exit 1
fi

echo "[6/7] Compiling libFoundationNetworking.so with swiftc + lld (--no-undefined) and stripping release copy..."
UNSTRIPPED_SO="$OUTPUT_DIR/libFoundationNetworking.unstripped.so"
STRIPPED_SO="$OUTPUT_DIR/libFoundationNetworking.stripped.so"

(
    cd "$CHECKOUT_DIR/Sources/FoundationNetworking"
    "$SWIFT_BIN" -v -emit-library -module-name FoundationNetworking \
        -target "$TARGET_TRIPLE" -sdk "$SDK_ROOT/ndk-sysroot" \
        -resource-dir "$RESOURCES" -tools-directory "$NDK_BIN" \
        -module-cache-path "$OUTPUT_DIR/module-cache" \
        -swift-version 6 -O -g -DDEPLOYMENT_RUNTIME_SWIFT \
        -enable-experimental-feature TildeSendable -enable-testing -enable-private-imports \
        -Xcc "-I$SHIM_DIR" -Xcc "-I$HEADERS_DIR" \
        -Xcc "-fmodule-map-file=$SHIM_DIR/module.modulemap" \
        -debug-prefix-map "$OUTPUT_DIR=/foundation-build" \
        -Xclang-linker -fuse-ld=lld \
        -Xlinker --build-id=sha1 -Xlinker --no-undefined \
        -Xlinker --no-undefined-version -Xlinker "--version-script=$OUTPUT_DIR/sdk-exports.map" \
        -Xlinker -soname -Xlinker libFoundationNetworking.so \
        -Xlinker -rpath -Xlinker '$ORIGIN' \
        -Xlinker -z -Xlinker max-page-size=16384 \
        -L "$DYNAMIC_DIR" -lFoundation -lz \
        -Xlinker --no-as-needed -l_FoundationICU -Xlinker --as-needed \
        "${SOURCES[@]}" \
        "$ARCHIVE_DIR/lib_CFURLSessionInterface.a" \
        "$LIBCURL_A" \
        "$ARCHIVE_DIR/libssl.a" \
        "$ARCHIVE_DIR/libcrypto.a" \
        -o "$UNSTRIPPED_SO" \
        > "$OUTPUT_DIR/build.log" 2>&1
)

cp "$UNSTRIPPED_SO" "$STRIPPED_SO"
"$NDK_BIN/llvm-strip" --strip-unneeded "$STRIPPED_SO"

echo "[7/7] Running ABI, symbol, string-hygiene, and 42-section anti-drift checks..."
python3 - "$NDK_BIN" "$DYNAMIC_DIR/libFoundationNetworking.so" "$ARCHIVE_DIR/lib_CFURLSessionInterface.a" "$UNSTRIPPED_SO" "$STRIPPED_SO" "$CHECKED_IN_SO" "$SKIP_DRIFT_CHECK" <<'PY'
import hashlib, pathlib, re, subprocess, sys

ndk_bin = pathlib.Path(sys.argv[1])
sdk_so = pathlib.Path(sys.argv[2])
shim_a = pathlib.Path(sys.argv[3])
unstripped_so = pathlib.Path(sys.argv[4])
stripped_so = pathlib.Path(sys.argv[5])
checked_in_so = pathlib.Path(sys.argv[6])
skip_drift = sys.argv[7] == "1"

ALLOWED_DIFF_SECTIONS = {
    ".debug_info",
    ".debug_names",
    ".debug_str",
    ".note.gnu.build-id",
    ".swift_modhash",
    ".symtab",
}

def run(tool, *args):
    return subprocess.check_output([ndk_bin / tool, *args], text=True)

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def elf_meta(path):
    details = run("llvm-readelf", "-d", "-n", str(path))
    soname = re.search(r"\(SONAME\).*\[([^]]+)\]", details).group(1)
    needed = sorted(re.findall(r"\(NEEDED\).*\[([^]]+)\]", details))
    build_id = re.search(r"Build ID:\s*([0-9a-f]+)", details).group(1)
    exports = sorted({
        line.split()[0]
        for line in run("llvm-nm", "--dynamic", "--defined-only", "--extern-only", "--format=posix", str(path)).splitlines()
        if line.strip()
    })
    return soname, needed, build_id, exports

def elf_sections(path):
    out = run("llvm-readelf", "-S", "-W", str(path))
    raw = path.read_bytes()
    sections = {}
    row_re = re.compile(r"^\s*\[\s*(\d+)\]\s+(\S+)\s+([A-Z][A-Z0-9_]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\b")
    for line in out.splitlines():
        m = row_re.match(line)
        if not m:
            continue
        idx, name, sec_type = int(m.group(1)), m.group(2), m.group(3)
        if idx == 0 or sec_type == "NULL" or not name:
            continue
        off, size = int(m.group(5), 16), int(m.group(6), 16)
        digest = "NOBITS" if sec_type == "NOBITS" else hashlib.sha256(raw[off:off + size]).hexdigest()
        sections[name] = (sec_type, size, digest)
    if not sections:
        raise SystemExit(f"Failed to parse ELF section headers from {path}")
    return sections

sdk_soname, sdk_needed, _, sdk_exports = elf_meta(sdk_so)
un_soname, un_needed, un_bid, un_exports = elf_meta(unstripped_so)
st_soname, st_needed, st_bid, st_exports = elf_meta(stripped_so)

if un_soname != sdk_soname or st_soname != sdk_soname:
    raise SystemExit(f"SONAME mismatch: sdk={sdk_soname} unstripped={un_soname} stripped={st_soname}")
if un_needed != sdk_needed or st_needed != sdk_needed:
    raise SystemExit("DT_NEEDED set mismatch against SDK libFoundationNetworking.so")
if un_exports != sdk_exports or st_exports != sdk_exports:
    missing = set(sdk_exports) - set(st_exports)
    extra = set(st_exports) - set(sdk_exports)
    raise SystemExit(f"Dynamic exports mismatch: missing={len(missing)} extra={len(extra)}")
if un_bid != st_bid:
    raise SystemExit(f"Build ID changed during strip: unstripped={un_bid} stripped={st_bid}")

shim_curl_imports = sorted({
    line.split()[0]
    for line in run("llvm-nm", "--undefined-only", "--format=posix", str(shim_a)).splitlines()
    if line.strip() and line.split()[0].startswith("curl_")
})
defined_un = {
    line.split()[0]
    for line in run("llvm-nm", "--defined-only", "--format=posix", str(unstripped_so)).splitlines()
    if line.strip()
}
missing_curl = [s for s in shim_curl_imports if s not in defined_un]
if missing_curl:
    raise SystemExit(f"Missing _CFURLSessionInterface curl_* imports in linked .so: {missing_curl}")

all_syms = run("llvm-nm", str(unstripped_so))
required_syms = [
    "drainIncomingFrameInFailedState",
    "getWebSocketMeta",
    "pendingRemovals",
    "flushRemovals",
    "withCurlCallbacks",
    "beginOperationOrReuseDuringDeinit",
]
missing_syms = [s for s in required_syms if s not in all_syms]
if missing_syms:
    raise SystemExit(f"Missing required patch symbols in unstripped library: {missing_syms}")

stripped_bytes = stripped_so.read_bytes()
if b"libcurl/8.13.0-DEV" not in stripped_bytes or b"libcurl/8.9.1-DEV" in stripped_bytes:
    raise SystemExit("Embedded libcurl version string check failed (expected libcurl/8.13.0-DEV only)")
for forbidden in (b"WEBSOCKET_FAILED_STATE_DRAIN", b"count=", b"MH_DIAG", b"FIX_DIAG", b"SOCKREF_"):
    if forbidden in stripped_bytes:
        raise SystemExit(f"Forbidden experimental marker found in product binary: {forbidden.decode()}")

print(f"ABI parity verified: SONAME={st_soname}, NEEDED={len(st_needed)}, exports={len(st_exports)}, curl_imports={len(shim_curl_imports)}/{len(shim_curl_imports)}")
print(f"Unstripped SHA-256: {sha(unstripped_so)}")
print(f"Stripped   SHA-256: {sha(stripped_so)}")
print(f"Rebuilt    BuildID: {st_bid} (expected to vary across clean builds due to .debug_*/.swift_modhash)")

if not skip_drift:
    if not checked_in_so.is_file():
        raise SystemExit(f"Checked-in binary missing for drift check: {checked_in_so}")
    _, _, ci_bid, _ = elf_meta(checked_in_so)
    ci_secs = elf_sections(checked_in_so)
    st_secs = elf_sections(stripped_so)

    all_names = sorted(set(ci_secs) | set(st_secs))
    diff_names = [n for n in all_names if ci_secs.get(n) != st_secs.get(n)]
    unexpected = [n for n in diff_names if n not in ALLOWED_DIFF_SECTIONS]
    swift_named = [n for n in all_names if n.startswith("swift5_")]

    print(f"Checked-in SHA-256: {sha(checked_in_so)} (BuildID={ci_bid})")
    print(f"Total named ELF sections compared: {len(all_names)} (including {len(swift_named)} swift5_* sections)")
    print(f"Differing ELF sections (all): {diff_names}")
    for key in [".text", ".rodata", ".data", ".dynsym", ".dynamic"] + swift_named:
        ci_v = ci_secs.get(key)
        st_v = st_secs.get(key)
        print(f"  {key:30s} match={ci_v == st_v} size={st_v[1] if st_v else None} sha256={st_v[2] if st_v else None}")
    if unexpected:
        raise SystemExit(
            f"Recipe drift detected: checked-in library and rebuilt library differ in disallowed sections: {unexpected}"
        )
    print("Anti-drift check PASSED: all named sections outside the allowed non-deterministic set match byte-for-byte.")
PY
