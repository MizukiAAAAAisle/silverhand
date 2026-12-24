package com.silverhand.android

import java.io.File
import java.io.OutputStream
import java.util.Base64
import java.util.UUID

/**
 * Stages attachment export bytes in private app cache before launching Android's
 * SAF picker (`ACTION_CREATE_DOCUMENT`), stripping the `base64` field from the
 * Capacitor `PluginCall` options so `Bridge.saveInstanceState` and
 * `Plugin.saveInstanceState` never serialize file payloads into the Activity
 * saved-state `Bundle` (preventing `TransactionTooLargeException`).
 */
internal class StagedAttachmentExport(
    private val cacheDir: File,
    private val decodeBase64: (String) -> ByteArray = { Base64.getDecoder().decode(it) },
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    interface CallPayloadBuffer {
        fun getString(key: String): String?
        fun putString(key: String, value: String)
        fun remove(key: String)
        fun has(key: String): Boolean
        fun serializedByteLength(): Int
    }

    data class StagedFile(
        val token: String,
        val file: File,
        val size: Long,
    )

    companion object {
        const val BASE64_KEY = "base64"
        const val STAGED_TOKEN_KEY = "stagedExportToken"
        private const val DIR_NAME = "pending-exports"
        private const val RETENTION_MS = 24L * 60 * 60 * 1000
        private val TOKEN_PATTERN = Regex(
            "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
            RegexOption.IGNORE_CASE,
        )

        fun sanitizeFilename(raw: String?): String =
            (raw ?: "attachment").replace('\\', '/').substringAfterLast('/').ifBlank { "attachment" }

        /**
         * Reads and immediately removes `"base64"` from a Capacitor call payload
         * before launching any child Activity (`ACTION_CREATE_DOCUMENT`,
         * `ACTION_CHOOSER`, etc.).
         */
        fun takeBase64Option(payload: CallPayloadBuffer): String? {
            val encoded = payload.getString(BASE64_KEY)
            payload.remove(BASE64_KEY)
            check(!payload.has(BASE64_KEY)) { "Plugin call payload must not retain $BASE64_KEY" }
            return encoded
        }

        /** Binds only the short staged token to `payload` on the caller thread, ensuring `base64` is absent. */
        fun bindStagedToken(payload: CallPayloadBuffer, token: String) {
            payload.remove(BASE64_KEY)
            payload.putString(STAGED_TOKEN_KEY, token)
            check(!payload.has(BASE64_KEY)) { "Staged export payload must not retain $BASE64_KEY" }
        }
    }

    private fun exportDir(): File = File(cacheDir, DIR_NAME)

    fun prune(activeFile: File? = null) {
        val cutoff = nowMs() - RETENTION_MS
        exportDir().listFiles()?.forEach { file ->
            if (file.isFile && file != activeFile && file.lastModified() < cutoff) {
                file.delete()
            }
        }
    }

    /**
     * Decodes `encodedBase64` and writes the bytes into `cacheDir/pending-exports/<uuid>.bin`.
     * Pure disk I/O (safe to run on `Dispatchers.IO`); caller binds the returned token to `call.data`
     * on the UI thread via [bindStagedToken].
     */
    fun stageBytes(encodedBase64: String): StagedFile {
        val bytes = decodeBase64(encodedBase64)
        val dir = exportDir().apply { check(isDirectory || mkdirs()) { "Unable to create export cache dir" } }
        val token = UUID.randomUUID().toString()
        val file = File(dir, "$token.bin")
        try {
            file.outputStream().use { out ->
                out.write(bytes)
                out.flush()
            }
        } catch (t: Throwable) {
            file.delete()
            throw t
        }
        return StagedFile(token = token, file = file, size = bytes.size.toLong())
    }

    fun resolve(token: String?): File {
        require(!token.isNullOrBlank() && TOKEN_PATTERN.matches(token)) { "Missing or invalid staged export token" }
        val dir = exportDir().canonicalFile
        val file = File(dir, "$token.bin").canonicalFile
        require(file.parentFile == dir) { "Invalid staged export path" }
        check(file.isFile) { "Staged export file is missing" }
        return file
    }

    /**
     * Validates `token` and opens the staged source stream BEFORE invoking
     * `openDestination`, so a missing/evicted cache file never opens or
     * truncates an existing SAF destination (`openOutputStream(uri, "wt")`).
     */
    fun copyTo(token: String?, openDestination: () -> OutputStream?): Long {
        val file = resolve(token)
        return file.inputStream().use { input ->
            val destination = openDestination() ?: error("Unable to open destination")
            destination.use { out ->
                val written = input.copyTo(out)
                out.flush()
                written
            }
        }
    }

    fun discard(token: String?, fallbackFile: File? = null) {
        if (!token.isNullOrBlank() && TOKEN_PATTERN.matches(token)) {
            val dir = exportDir().canonicalFile
            val candidate = File(dir, "$token.bin").canonicalFile
            if (candidate.parentFile == dir && candidate.isFile) {
                candidate.delete()
            }
        }
        if (fallbackFile != null && fallbackFile.isFile) {
            fallbackFile.delete()
        }
    }
}
