package com.silverhand.android.diagnostics

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.webkit.WebView
import androidx.annotation.RequiresApi
import com.silverhand.android.BuildConfig
import org.json.JSONArray
import org.json.JSONObject

internal fun readCrashReport(context: Context): JSONObject {
    val report = JSONObject()
        .put("versionName", BuildConfig.VERSION_NAME)
        .put("versionCode", BuildConfig.VERSION_CODE)
        .put("sdkInt", Build.VERSION.SDK_INT)
        .put("model", Build.MODEL)
        .put("fingerprint", Build.FINGERPRINT)
        .put("abis", JSONArray(Build.SUPPORTED_ABIS.toList()))

    val webView = runCatching { WebView.getCurrentWebViewPackage() }.getOrNull()
    webView?.versionName?.let { report.put("webViewVersion", it) }
    val history = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        try {
            readExitHistory(context, webView?.packageName)
        } catch (_: RuntimeException) {
            JSONObject()
                .put("status", "unavailable")
                .put("coverageGap", "Unable to read ApplicationExitInfo")
                .put("records", JSONArray())
        }
    } else {
        JSONObject()
            .put("status", "unsupported")
            .put("coverageGap", "ApplicationExitInfo requires Android 11 (API 30) or higher")
            .put("records", JSONArray())
    }
    return report.put("exitHistory", history)
}

@RequiresApi(Build.VERSION_CODES.R)
private fun readExitHistory(context: Context, webViewPackage: String?): JSONObject {
    val manager = context.getSystemService(ActivityManager::class.java)
        ?: return JSONObject()
            .put("status", "unavailable")
            .put("coverageGap", "ActivityManager unavailable")
            .put("records", JSONArray())
    val packageName = context.packageName
    val records = manager.getHistoricalProcessExitReasons(packageName, 0, 32)
        .distinctBy { record -> record.timestamp to record.pid }
        .mapNotNull { record ->
            if (record.reason == ApplicationExitInfo.REASON_USER_REQUESTED) return@mapNotNull null
            val process = when {
                record.processName == packageName -> "host"
                webViewPackage != null && record.processName.startsWith("$webViewPackage:sandboxed_process") &&
                    record.processName.contains(":org.chromium.content.app.SandboxedProcessService") -> "renderer"
                else -> return@mapNotNull null
            }
            JSONObject()
                .put("timestamp", record.timestamp)
                .put("process", process)
                .put("pid", record.pid)
                .put("reason", record.reason)
                .put("category", crashCategory(record.reason))
                .put("status", record.status)
                .put("importance", record.importance)
                .apply { if (record.rss != 0L) put("rssKb", record.rss) }
        }
        .take(20)
    return JSONObject()
        .put("status", "available")
        .put("reportsLowMemoryKill", ActivityManager.isLowMemoryKillReportSupported())
        .put("records", JSONArray(records))
}

@RequiresApi(Build.VERSION_CODES.R)
private fun crashCategory(reason: Int): String = when (reason) {
    ApplicationExitInfo.REASON_CRASH -> "java_crash"
    ApplicationExitInfo.REASON_CRASH_NATIVE -> "native_crash"
    ApplicationExitInfo.REASON_ANR -> "anr"
    ApplicationExitInfo.REASON_LOW_MEMORY -> "low_memory"
    ApplicationExitInfo.REASON_SIGNALED -> "signal"
    ApplicationExitInfo.REASON_EXIT_SELF -> "exit_self"
    ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "dependency_died"
    else -> "other"
}
