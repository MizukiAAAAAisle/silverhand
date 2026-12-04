# Custom Android `libFoundationNetworking.so` Recipe (0.5.3 / `#120` + `#123` + `#126`)

This directory holds the pinned Android arm64 `libFoundationNetworking.so` used by the `0.5.3` mizuki release, its sanitized SBOM, third-party notices, four source patches, and the reproducible build/verification recipe so the checked-in binary is fully auditable and rebuildable.

## Contents

- `libFoundationNetworking-android-arm64-0.5.3.so`: Stripped release binary (`4,749,936` B, SHA-256 `768df05dcbe50f0dae806e459f5ca441cd49a5752f6c30c1951f24d38749c76e`, Build ID `918fd7b6c81f9a10be6b1eaf56f096023bfd7846`).
- `sbom-libFoundationNetworking-0.5.3.json`: Sanitized SBOM tying inputs, `curl 8.13.0` build parameters, SDK static archives, toolchain versions, patches, and artifacts together.
- `NOTICE-libFoundationNetworking-0.5.3.txt`: License notices for Swift (`swift-corelibs-foundation` 6.4.1-RELEASE), `curl` (`8.13.0` / `curl-8_13_0`), and `BoringSSL` (`fips-20220613`).
- `patches/pr5255-websocket-fragments.diff`: Port of upstream Swift Foundation PR #5255 (`getWebSocketMeta` + cross-frame buffering on `.text`/`.binary`).
- `patches/reentrancy-guard.diff`: Callback reentrancy guard in `URLSession._MultiHandle` (`callbackDepth` + deferred `pendingRemovals` + `flushRemovals`) and silent failed-state WebSocket frame drain in `_WebSocketURLProtocol` (`drainIncomingFrameInFailedState`).
- `patches/ws-drain-before-close.diff`: Narrow ordering fix in `URLSessionWebSocketTask` (`appendReceivedMessage` only enqueues while `taskError == nil`; local `cancel(with:reason:)` clears `receiveBuffer` before setting `taskError`; `doPendingWork()` drains already-enqueued complete messages FIFO to `delegateQueue` before surfacing peer close/error) and clears incomplete `messageData` on close/error in `_WebSocketURLProtocol`. Zero new stored properties and zero public API/ABI changes.
- `patches/multihandle-deinit-lifecycle.diff`: Prevents `URLSession._MultiHandle` resurrection during `deinit` under `curl 8.13.0` `cpool`/`cshutdn` cleanup (where `curl_multi_cleanup` synchronously invokes `CURL_POLL_IN`/`CURL_POLL_REMOVE` callbacks). Guards `register(socket:)` and `updateTimeoutTimer(to:)` with `isDeinitializing`, reuses any in-flight `_SocketReference` during `deinit` (`beginOperationOrReuseDuringDeinit`), retains only `socketReference` (not `handle`) across `DispatchSource` cancellation `notify` so fds close exactly once without deadlocking the serial work queue, and uses `[weak self]`/`[weak handle]` for non-deinit tear-down and `.immediate` timeout closures. Zero public API/ABI changes.
- `build-foundation-networking.sh`: Single-command rebuild (including `curl 8.13.0` static build), ABI verification, and 42-section ELF anti-drift script.

> The unstripped ~20.6 MB symbol archive (`SHA-256 e27edcd94775b3fe83a88cf323f4496e06fca311e3f38465f3c337acdc3ef297`, same Build ID `918fd7b6c81f9a10be6b1eaf56f096023bfd7846`) is NOT stored in git; it is archived externally alongside `mapping.txt` as a Release asset.

## Pinned Dependencies & Toolchain Acquisition

Do **not** substitute `"latest"` for any component below.

1. **Swift Host Toolchain (`6.4.1-RELEASE`)**
   - Install `swift-6.4.1-RELEASE` from <https://www.swift.org/install/>.
   - Export `SWIFT_ANDROID_TOOLCHAIN` to the installed `swift-6.4.1-RELEASE.xctoolchain`.
2. **Swift SDK for Android (`swift-6.4.1-RELEASE_android.artifactbundle`)**
   - Obtain the official `swift-6.4.1-RELEASE` Android SDK artifact bundle matching `apps/android/toolchain-lock.json`.
   - Export `SWIFT_ANDROID_SDK_BUNDLE` to the extracted `swift-6.4.1-RELEASE_android.artifactbundle`.
   - Three SDK static archives are verified by SHA-256 before compiling:
     - `lib_CFURLSessionInterface.a`: `382a6b86c2a0040163444fc8355d6a4c88a1c223d179bc63010495c301f70919`
     - `libssl.a` (BoringSSL `fips-20220613`): `9ea7f68c661ccda2c535759c5ea86a2869918ece4618ba04c743a2ebc308193e`
     - `libcrypto.a` (BoringSSL `fips-20220613`): `32d79642859a602155fcae3bc6c40be3c2e3dc4f086f543b5e1f17dc1170c69d`
3. **Android NDK (`r30`) & CMake (`4.0.3`)**
   - Install Android NDK `r30` (matching `apps/android/toolchain-lock.json`) and export `ANDROID_NDK_HOME`.
4. **Embedded `curl 8.13.0` + `BoringSSL fips-20220613` Headers**
   - `curl` pinned tag `curl-8_13_0` (commit `1c3149881769e7bd79b072e48374e4c2b3678b2f`) replaces the SDK's `libcurl/8.9.1-DEV` (`ea855129…`) so `CURLWS_CONT` is cleared on final WebSocket fragments and `CURLWS_TEXT`/`CURLWS_BINARY` is preserved across continuations.
   - `BoringSSL` pinned tag `fips-20220613` (commit `9d99d8150a51544734747c7fcbac4794e11e326b`) provides `openssl/*.h` headers only (matching SDK `sbom.spdx.json`), linking against the SDK's `libssl.a`/`libcrypto.a` without system OpenSSL.
   - Feature parity verified on Android arm64 probes: both SDK `8.9.1-DEV` and rebuilt `8.13.0` report identical `features=0x5128029d` (`CURL_VERSION_HTTP2=false`, `SSL=true`, `LIBZ=true`, `IPV6=true`, `ASYNCHDNS=true`, `THREADSAFE=true`, `ALTSVC=true`, `HSTS=true`) and identical 22-protocol lists including exact lowercase `ws` and `wss`.
5. **Upstream `swift-corelibs-foundation` source**
   - Pinned commit: `02cda20b92c2b222dbb500fe5e991a902757d244` (`swift-6.4.1-RELEASE`).

## Build Command

```bash
# With SWIFT_ANDROID_TOOLCHAIN, SWIFT_ANDROID_SDK_BUNDLE, ANDROID_NDK_HOME exported
# (or with SILVERHAND_ANDROID_ENV pointing to your local toolchain env script):
./apps/android/toolchain/build-foundation-networking.sh --output ./out-foundation-networking
```

To build offline from local git mirrors (or with a prebuilt SHA-verified `libcurl.a`):

```bash
./apps/android/toolchain/build-foundation-networking.sh \
  --source-dir /path/to/swift-corelibs-foundation \
  --curl-source-dir /path/to/curl \
  --boringssl-source-dir /path/to/boringssl \
  --output ./out-foundation-networking
```

Outputs in `--output`:
- Unique `mktemp -d` checkouts (`curl-8.13.0.XXXXXX/`, `boringssl-fips-20220613.XXXXXX/`, `swift-corelibs-foundation.XXXXXX/`); pre-existing directories under `--output` are never deleted or overwritten.
- `libFoundationNetworking.unstripped.so` (full debug symbols for external archiving)
- `libFoundationNetworking.stripped.so` (`llvm-strip --strip-unneeded`, release form)
- `build.log`, `sdk-exports.txt`, `sdk-exports.map`

## Verification & Reproducibility Policy

### 1. Same-Version Anti-Drift Gate vs. Cross-Version Upgrade Changes

- **Same-version clean rebuilds** (this 8.13.0 + 4-patch recipe rebuilt twice cleanly, or rebuilt end-to-end from `curl 8.13.0` sources and compared against checked-in `768df05d…`) do not produce identical whole-file SHA-256 or Build IDs because `swiftc` embeds module-cache/temp metadata into debug and module-hash sections and `ld.lld --build-id=sha1` hashes all sections.
- `build-foundation-networking.sh` enumerates **all 42 named ELF sections** in the stripped binary from `llvm-readelf -S -W` (including all 15 non-dot-prefixed `swift5_*` sections such as `swift5_type_metadata`, `swift5_protocol_conformances`, and `swift5_fieldmd`, plus `NOBITS` type and size checks) and fails non-zero if any section differs outside the 6-section allowlist:
  - Unstripped allowlist (52 named sections): `.debug_info`, `.debug_names`, `.debug_str`, `.note.gnu.build-id`, `.swift_modhash`, `.symtab`
  - Measured stripped diff across all 42 named sections: `['.note.gnu.build-id', '.swift_modhash']` only; all other 40 sections (`.text`, `.rodata`, `.data`, `.dynsym`, `.dynamic`, all 15 `swift5_*` sections, and `NOBITS` sizes) match byte-for-byte.
- **Expected differences vs. the retired 8.9.1-DEV binary (`5fc9c69f…`)**: Upgrading embedded `libcurl` (`8.9.1-DEV → 8.13.0`) and adding `patches/ws-drain-before-close.diff` legitimately changes **29 of 42** named sections (`.bss`, `.comment`, `.data`, `.data.rel.ro`, `.dynamic`, `.dynstr`, `.dynsym`, `.eh_frame`, `.eh_frame_hdr`, `.gnu.version`, `.got`, `.got.plt`, `.note.gnu.build-id`, `.plt`, `.rela.dyn`, `.rela.plt`, `.relro_padding`, `.rodata`, `.swift_modhash`, `.text`, and 9 relative-offset `swift5_*` sections). Do **not** apply the 2-section same-version gate across the 8.9.1 → 8.13.0 upgrade boundary.

### 2. Automated Checks Performed by `build-foundation-networking.sh`

- **Link closure**: `-Wl,--no-undefined` and `-Wl,--no-undefined-version` succeed cleanly (all 14 newly referenced external symbols in curl 8.13.0 resolve against SDK `libssl.a`/`libcrypto.a` and NDK API 23 `libz.so`/`libc.so`).
- **SDK ABI parity**: `SONAME == libFoundationNetworking.so`, `DT_NEEDED` set identical (20 libraries), dynamic exports identical (2,591 symbols; 0 missing, 0 extra), all 26/26 `_CFURLSessionInterface` `curl_*` imports resolved.
- **String & patch hygiene**: Embedded version string is `libcurl/8.13.0-DEV` (`libcurl/8.9.1-DEV` absent); required patch symbols present in unstripped binary; stripped binary contains 0 occurrences of `WEBSOCKET_FAILED_STATE_DRAIN` and `count=`.
- **42-section anti-drift**: All 40/42 named sections outside `['.note.gnu.build-id', '.swift_modhash']` match `libFoundationNetworking-android-arm64-0.5.3.so` byte-for-byte.

### 3. Packaging Control & Runtime Verification

- **Stock vs. patched APK control** (same source tree; clear override env vars to build stock):
  ```bash
  env -u SILVERHAND_FOUNDATION_NETWORKING_SO -u SILVERHAND_FOUNDATION_NETWORKING_SHA256 \
    python3 apps/android/scripts/build-core.py --configuration release
  ```
  Comparing the resulting release APK against the patched release APK must show **only 1 changed entry**: `lib/arm64-v8a/libFoundationNetworking.so`, with identical `aapt2 dump permissions`.
- **WebSocket reassembly & control assertions** (verified across two API 36 emulators with `logcat -b crash` = 0 B):
  - `fragmented` (3 frames, 8+6+9): exactly 1 message, 23 B, SHA-256 `80c49ab3708c8d27b60de21fb9c57e901c4f24fa7d46904bbe3a35e6f4336ae0`
  - `fragmented-many` (6 frames, 9+5+5+5+5+6): exactly 1 message, 35 B, SHA-256 `ce9f3311f4c85abada882567ef3390494a3268e2a1fe2dcb55aaa399a02bf776`
  - `fragmented-then-close` & single-`sendall` `coalesced`: exactly 1 message, 14 B, SHA-256 `3ef434e90beb1cc2cd944a4a1ede3fd8c61761499dad0d5fd14cd48662f49ff4`, strictly before `DELEGATE_CLOSE code=1000`
  - `partial-then-close`: 0 messages delivered, followed by `close(1000)`
  - `local-cancel` (control): 0 messages delivered (`NSURLErrorDomain:-1005`)
  - `invalid-utf8` / `close` / `reset`: semantics unchanged, 0 crashes
- **HTTP/TLS & Concurrency regression**: Verified on the `libFoundationNetworking.so` extracted from the patched release APK (HTTPS GET/HEAD/302/gzip/timeout/cancel, trusted CA pass & self-signed cert reject, 8-way concurrent `URLSession` requests with per-request SHA-256 verification).
- **Long-lived `_MultiHandle.deinit` lifecycle regression (`#126`)**: Verified across two API 36 emulators and physical Android 17 hardware in single long-lived processes waiting for `URLSession` deallocation (`http-keepalive` 12/12, `ws-connect-disconnect` 12/12, `ws-send-recv-disconnect` 12/12, Scudo-hardened 12/12, plus isolated boundary tests covering reentrant `tearDown` in `deinit`, normal/reverse `scheduleClose` ordering, multi-socket concurrent reuse, and 1:1 `_SocketReference` fd close pairing).

## Evidence Scope & Known Limitations (0.5.3)

1. **Peer-close timing race evidence (`ws-drain-before-close.diff`)**: Before the third patch, under low load (`loadavg 0.04`) on one API 36 emulator, server-side 0 ms back-to-back sends (`fragmented-then-close`) passed 1/10 and single-`sendall` coalesced sends passed 3/10, while adding a 1 ms server-side gap between the final data frame and Close(1000) passed 10/10; on a second API 36 emulator, 0 ms passed 10/10. This indicates sensitivity to server write spacing and client callback batching timing rather than deterministic loss or a high-load-only defect. After the third patch, both emulators pass 10/10 on both original and coalesced `fragmented-then-close`.
2. **Serial `delegateQueue` precondition for FIFO ordering**: `URLSession`'s default `delegateQueue` sets `maxConcurrentOperationCount = 1` (`URLSession.swift:234,259`), and the test harness likewise used a serial `delegateQueue`. FIFO delivery ordering before peer close/error is guaranteed and verified under the default serial `delegateQueue`; callback execution ordering when a caller explicitly supplies a concurrent `delegateQueue` has **not** been verified.
3. **`local-cancel` empirical boundary**: In the `local-cancel` control test, the server logs sending the complete 14 B message, the client waits 250 ms after `didOpenWithProtocol`, calls `cancel(with: .normalClosure, reason: nil)`, and then calls `receive()`, observing `delivered_count=0` and `NSURLErrorDomain:-1005`. Whether the 14 B payload had already entered `URLSessionWebSocketTask.receiveBuffer` prior to cancellation is inferred from timing/source rather than directly instrumented in the stripped binary.
4. **TCP EOF without WebSocket Close frame**: When a server closes TCP without sending a WS Close frame, a pre-existing race between `WebSocketURLProtocol.completeTask()` and `delegateQueue` can occasionally report `CloseCode.invalid (0)` in `didCloseWith` while `task.closeCode` settles to `1000`; this is left unmodified and does not affect message delivery.
