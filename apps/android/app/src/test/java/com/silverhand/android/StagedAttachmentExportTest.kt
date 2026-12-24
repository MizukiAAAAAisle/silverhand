package com.silverhand.android

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Base64

/**
 * Pure JVM verification for StagedAttachmentExport (#task:148):
 * verifies base64 stripping, constant saved-state call options size across
 * small and large payloads, exact byte + SHA-256 streaming for 524,288 B and
 * 524,289 B boundary files, cancel-then-save, failure cleanup, process/Activity
 * recreation recovery, token validation, stale cache pruning, and PNG share
 * payload stripping. No emulator or Android runtime required.
 */
object StagedAttachmentExportTest {
    private class MapPayloadBuffer(initial: Map<String, String> = emptyMap()) :
        StagedAttachmentExport.CallPayloadBuffer {
        private val map = LinkedHashMap<String, String>(initial)
        override fun getString(key: String): String? = map[key]
        override fun putString(key: String, value: String) { map[key] = value }
        override fun remove(key: String) { map.remove(key) }
        override fun has(key: String): Boolean = map.containsKey(key)
        override fun serializedByteLength(): Int = toJson().toByteArray(Charsets.UTF_8).size
        fun toJson(): String = map.entries.joinToString(",", "{", "}") { (k, v) ->
            "\"${escape(k)}\":\"${escape(v)}\""
        }
        private fun escape(s: String): String =
            s.replace("\\", "\\\\").replace("\"", "\\\"")
    }

    private var assertions = 0
    private var cases = 0

    private fun checkTrue(condition: Boolean, message: String) {
        assertions++
        if (!condition) throw AssertionError(message)
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun deterministicBytes(size: Int, seed: Int): ByteArray {
        val out = ByteArray(size)
        var x = seed
        for (i in 0 until size) {
            x = x * 1103515245 + 12345
            out[i] = ((x ushr 16) and 0xFF).toByte()
        }
        return out
    }

    private fun pendingFiles(cacheDir: File): List<File> =
        File(cacheDir, "pending-exports").listFiles()?.filter { it.isFile }.orEmpty()

    @JvmStatic fun main(args: Array<String>) {
        val cacheDir = Files.createTempDirectory("silverhand-staged-export-test").toFile()
        try {
            // Case 1: 524,288 B and 524,289 B exact bytes + SHA-256 round-trip, constant call options size
            run {
                cases++
                val store = StagedAttachmentExport(cacheDir)
                val optionSizes = LinkedHashMap<Int, Int>()
                for ((idx, size) in listOf(16, 524_288, 524_289, 1_048_576).withIndex()) {
                    val original = deterministicBytes(size, 100 + idx)
                    val encoded = Base64.getEncoder().encodeToString(original)
                    val payload = MapPayloadBuffer(mapOf("filename" to "sample-$size.md", "base64" to encoded))
                    val rawSizeBefore = payload.serializedByteLength()
                    val taken = StagedAttachmentExport.takeBase64Option(payload)
                    checkTrue(taken == encoded, "takeBase64Option must return original base64")
                    checkTrue(!payload.has("base64"), "payload must not retain base64 after takeBase64Option")

                    val staged = store.stageBytes(taken!!)
                    StagedAttachmentExport.bindStagedToken(payload, staged.token)
                    checkTrue(staged.size == size.toLong(), "staged size mismatch for $size")
                    checkTrue(!payload.has("base64"), "payload must not retain base64 after stage")
                    val optionsBytesAfter = payload.serializedByteLength()
                    optionSizes[size] = optionsBytesAfter
                    checkTrue(optionsBytesAfter < 160, "staged options too large: $optionsBytesAfter B (was $rawSizeBefore B)")
                    if (size >= 524_288) {
                        checkTrue(rawSizeBefore > 690_000, "pre-strip payload expected >690KB, got $rawSizeBefore")
                    }

                    val out = ByteArrayOutputStream()
                    val token = payload.getString(StagedAttachmentExport.STAGED_TOKEN_KEY)
                    val written = store.copyTo(token) { out }
                    store.discard(token, staged.file)
                    val actual = out.toByteArray()
                    checkTrue(written == size.toLong(), "written byte count mismatch for $size")
                    checkTrue(actual.size == original.size, "output length mismatch for $size")
                    checkTrue(sha256(actual) == sha256(original), "SHA-256 mismatch for $size")
                    checkTrue(pendingFiles(cacheDir).isEmpty(), "staged file not cleaned up after save")
                }
                // Serialized call options length for 524,288 B, 524,289 B, and 1 MiB must not grow with file size
                // (differing only by the length of the filename string itself).
                val smallDiff = kotlin.math.abs(optionSizes.getValue(524_289) - optionSizes.getValue(524_288))
                checkTrue(smallDiff == 0, "equal-length filenames must produce identical serialized options size, diff=$smallDiff")
                checkTrue(
                    kotlin.math.abs(optionSizes.getValue(1_048_576) - optionSizes.getValue(16)) <= 8,
                    "options size grew unexpectedly with payload size: $optionSizes",
                )
            }

            // Case 2: Cancel SAF then save again
            run {
                cases++
                val store = StagedAttachmentExport(cacheDir)
                val firstBytes = deterministicBytes(524_289, 201)
                val payload1 = MapPayloadBuffer(mapOf("filename" to "中文512K加一.md", "base64" to Base64.getEncoder().encodeToString(firstBytes)))
                val enc1 = StagedAttachmentExport.takeBase64Option(payload1)!!
                val staged1 = store.stageBytes(enc1)
                StagedAttachmentExport.bindStagedToken(payload1, staged1.token)
                checkTrue(pendingFiles(cacheDir).size == 1, "expected 1 staged file before cancel")
                // Simulate SAF cancel
                val token1 = payload1.getString(StagedAttachmentExport.STAGED_TOKEN_KEY)
                store.discard(token1, staged1.file)
                checkTrue(pendingFiles(cacheDir).isEmpty(), "cancel must delete staged file")

                // Save again immediately
                val secondBytes = deterministicBytes(524_288, 202)
                val payload2 = MapPayloadBuffer(mapOf("filename" to "中文512K.md", "base64" to Base64.getEncoder().encodeToString(secondBytes)))
                val enc2 = StagedAttachmentExport.takeBase64Option(payload2)!!
                val staged2 = store.stageBytes(enc2)
                StagedAttachmentExport.bindStagedToken(payload2, staged2.token)
                val out = ByteArrayOutputStream()
                val token2 = payload2.getString(StagedAttachmentExport.STAGED_TOKEN_KEY)
                store.copyTo(token2) { out }
                store.discard(token2, staged2.file)
                checkTrue(sha256(out.toByteArray()) == sha256(secondBytes), "second save after cancel SHA-256 mismatch")
                checkTrue(pendingFiles(cacheDir).isEmpty(), "second save must leave no temp files")
            }

            // Case 3: Failure cleanup (invalid base64 + destination OutputStream IOException)
            run {
                cases++
                val store = StagedAttachmentExport(cacheDir)
                val badPayload = MapPayloadBuffer(mapOf("filename" to "bad.md", "base64" to "!!!not-base64!!!"))
                val badEncoded = StagedAttachmentExport.takeBase64Option(badPayload)!!
                var invalidThrew = false
                try {
                    store.stageBytes(badEncoded)
                } catch (_: IllegalArgumentException) {
                    invalidThrew = true
                }
                checkTrue(invalidThrew, "invalid base64 must throw")
                checkTrue(!badPayload.has("base64"), "invalid base64 must still be stripped from payload")
                checkTrue(pendingFiles(cacheDir).isEmpty(), "invalid base64 must leave no temp files")

                val bytes = deterministicBytes(524_289, 303)
                val payload = MapPayloadBuffer(mapOf("filename" to "fail.md", "base64" to Base64.getEncoder().encodeToString(bytes)))
                val enc = StagedAttachmentExport.takeBase64Option(payload)!!
                val staged = store.stageBytes(enc)
                StagedAttachmentExport.bindStagedToken(payload, staged.token)
                val token = payload.getString(StagedAttachmentExport.STAGED_TOKEN_KEY)
                var writeThrew = false
                val failingStream = object : OutputStream() {
                    override fun write(b: Int) { throw IOException("simulated disk full") }
                }
                try {
                    try {
                        store.copyTo(token) { failingStream }
                    } finally {
                        store.discard(token, staged.file)
                    }
                } catch (_: IOException) {
                    writeThrew = true
                }
                checkTrue(writeThrew, "destination IOException must propagate")
                checkTrue(pendingFiles(cacheDir).isEmpty(), "write failure must still delete staged file")

                // Null destination output stream must throw and clean up staged file
                val payloadNull = MapPayloadBuffer(mapOf("filename" to "null-dest.md", "base64" to Base64.getEncoder().encodeToString(bytes)))
                val encNull = StagedAttachmentExport.takeBase64Option(payloadNull)!!
                val stagedNull = store.stageBytes(encNull)
                StagedAttachmentExport.bindStagedToken(payloadNull, stagedNull.token)
                val tokenNull = payloadNull.getString(StagedAttachmentExport.STAGED_TOKEN_KEY)
                var nullDestThrew = false
                try {
                    try {
                        store.copyTo(tokenNull) { null }
                    } finally {
                        store.discard(tokenNull, stagedNull.file)
                    }
                } catch (_: IllegalStateException) {
                    nullDestThrew = true
                }
                checkTrue(nullDestThrew, "null destination must throw")
                checkTrue(pendingFiles(cacheDir).isEmpty(), "null destination must still delete staged file")
            }

            // Case 4: Background / Activity recreation recovery (brand-new store instance, token-only restored call)
            run {
                cases++
                val beforeDeath = StagedAttachmentExport(cacheDir)
                val original = deterministicBytes(524_289, 404)
                val payloadBefore = MapPayloadBuffer(mapOf("filename" to "中文512K加一.md", "base64" to Base64.getEncoder().encodeToString(original)))
                val enc = StagedAttachmentExport.takeBase64Option(payloadBefore)!!
                val stagedBefore = beforeDeath.stageBytes(enc)
                StagedAttachmentExport.bindStagedToken(payloadBefore, stagedBefore.token)
                val persistedToken = payloadBefore.getString(StagedAttachmentExport.STAGED_TOKEN_KEY)!!
                val persistedOptionsBytes = payloadBefore.serializedByteLength()
                checkTrue(persistedOptionsBytes < 160, "persisted restored bundle options must stay small")

                // Simulate recreated plugin with zero in-memory state (fallbackFile = null)
                val afterRecreation = StagedAttachmentExport(cacheDir)
                val out = ByteArrayOutputStream()
                afterRecreation.copyTo(persistedToken) { out }
                afterRecreation.discard(persistedToken, null)
                checkTrue(sha256(out.toByteArray()) == sha256(original), "restored export SHA-256 mismatch")
                checkTrue(pendingFiles(cacheDir).isEmpty(), "restored export must clean up staged file")
            }

            // Case 5: Path traversal / invalid token rejection
            run {
                cases++
                val store = StagedAttachmentExport(cacheDir)
                for (badToken in listOf(null, "", "../escape", "not-a-uuid", "00000000-0000-0000-0000-000000000000")) {
                    var threw = false
                    try {
                        store.resolve(badToken)
                    } catch (_: Exception) {
                        threw = true
                    }
                    checkTrue(threw, "resolve must reject bad/missing token: $badToken")
                }
            }

            // Case 6: Stale cache pruning preserves active file and fresh files, deletes >24h orphans
            run {
                cases++
                var fakeNow = 10_000_000_000L
                val store = StagedAttachmentExport(cacheDir, nowMs = { fakeNow })
                val dir = File(cacheDir, "pending-exports").apply { mkdirs() }
                val oldOrphan = File(dir, "old-orphan.bin").apply {
                    writeBytes(byteArrayOf(1, 2, 3))
                    setLastModified(fakeNow - 25L * 60 * 60 * 1000)
                }
                val oldActive = File(dir, "old-active.bin").apply {
                    writeBytes(byteArrayOf(4, 5, 6))
                    setLastModified(fakeNow - 25L * 60 * 60 * 1000)
                }
                val freshFile = File(dir, "fresh.bin").apply {
                    writeBytes(byteArrayOf(7, 8, 9))
                    setLastModified(fakeNow - 60_000L)
                }
                store.prune(activeFile = oldActive)
                checkTrue(!oldOrphan.exists(), "expired orphan file must be pruned")
                checkTrue(oldActive.exists(), "active export file must not be pruned")
                checkTrue(freshFile.exists(), "fresh file must not be pruned")
                oldActive.delete()
                freshFile.delete()
            }

            // Case 7: PNG share path strips base64 before chooser launch, keeping options constant size
            run {
                cases++
                val smallPng = Base64.getEncoder().encodeToString(deterministicBytes(128, 701))
                val largePng = Base64.getEncoder().encodeToString(deterministicBytes(1_048_576, 702))
                val p1 = MapPayloadBuffer(mapOf("filename" to "shot.png", "base64" to smallPng))
                val p2 = MapPayloadBuffer(mapOf("filename" to "shot.png", "base64" to largePng))
                checkTrue(StagedAttachmentExport.takeBase64Option(p1) == smallPng, "small png base64 mismatch")
                checkTrue(StagedAttachmentExport.takeBase64Option(p2) == largePng, "large png base64 mismatch")
                checkTrue(!p1.has("base64") && !p2.has("base64"), "sharePng payloads must not retain base64")
                checkTrue(
                    p1.serializedByteLength() == p2.serializedByteLength() && p2.serializedByteLength() < 64,
                    "sharePng options size must be constant regardless of PNG size: ${p1.serializedByteLength()} vs ${p2.serializedByteLength()}",
                )
            }

            // Case 8: Filename sanitization
            run {
                cases++
                checkTrue(StagedAttachmentExport.sanitizeFilename("dir/sub\\中文512K加一.md") == "中文512K加一.md", "path strip failed")
                checkTrue(StagedAttachmentExport.sanitizeFilename("   ") == "attachment", "blank fallback failed")
                checkTrue(StagedAttachmentExport.sanitizeFilename(null) == "attachment", "null fallback failed")
            }

            // Case 9: Missing/evicted staged source or invalid token must NOT invoke destination factory (never truncate existing target)
            run {
                cases++
                val store = StagedAttachmentExport(cacheDir)
                val original = deterministicBytes(524_289, 909)
                val payload = MapPayloadBuffer(mapOf("filename" to "evicted.md", "base64" to Base64.getEncoder().encodeToString(original)))
                val enc = StagedAttachmentExport.takeBase64Option(payload)!!
                val staged = store.stageBytes(enc)
                StagedAttachmentExport.bindStagedToken(payload, staged.token)
                val token = payload.getString(StagedAttachmentExport.STAGED_TOKEN_KEY)
                // Simulate Android OS cache eviction while SAF picker is open
                checkTrue(staged.file.delete(), "expected staged file deletion to succeed")

                var destinationOpens = 0
                var evictedThrew = false
                try {
                    store.copyTo(token) {
                        destinationOpens++
                        ByteArrayOutputStream()
                    }
                } catch (_: IllegalStateException) {
                    evictedThrew = true
                }
                checkTrue(evictedThrew, "evicted staged source must throw")
                checkTrue(destinationOpens == 0, "destination factory must not be invoked when staged source is missing, got $destinationOpens")

                for (badToken in listOf(null, "", "../escape", "not-a-uuid")) {
                    var badThrew = false
                    try {
                        store.copyTo(badToken) {
                            destinationOpens++
                            ByteArrayOutputStream()
                        }
                    } catch (_: Exception) {
                        badThrew = true
                    }
                    checkTrue(badThrew, "invalid token $badToken must throw before opening destination")
                }
                checkTrue(destinationOpens == 0, "destination factory must remain at 0 invocations for invalid tokens, got $destinationOpens")
            }

            println("{\"cases\":$cases,\"assertions\":$assertions,\"failed\":0}")
        } finally {
            cacheDir.deleteRecursively()
        }
    }
}
