package com.silverhand.android

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.IntentFilter
import android.content.SharedPreferences
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.view.KeyEvent
import com.silverhand.android.banner.BannerOwnership
import com.silverhand.android.banner.ForegroundBannerContent
import com.silverhand.android.banner.ForegroundBannerRenderer
import com.silverhand.android.banner.ForegroundToastContent
import com.silverhand.android.banner.ForegroundToastRenderer
import com.silverhand.android.banner.ToastOwnership
import android.util.Base64
import androidx.activity.result.ActivityResult
import com.getcapacitor.*
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import kotlinx.coroutines.*
import silverhand.core.ClientBridge
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

@CapacitorPlugin(name = "SilverhandClient", permissions = [Permission(
    alias = "notifications", strings = [android.Manifest.permission.POST_NOTIFICATIONS]
)])
class SilverhandClientPlugin : Plugin() {
    private companion object {
        // One owner across plugin/Activity recreation in this process.
        val themes = ThemePreferences()
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var core: ClientBridge? = null
    private var stopped = false
    private var destroyed = false
    private var resumed = false
    private val bannerOwner = BannerOwnership()
    private var bannerRenderer: ForegroundBannerRenderer? = null
    private val toastOwner = ToastOwnership()
    private var toastRenderer: ForegroundToastRenderer? = null
    private val noticeHost get() = activity as? MainActivity
    private val toastPreferences get() = context.getSharedPreferences("silverhand-notice-presentation-v1", Context.MODE_PRIVATE)
    private val toastConfigured get() = toastPreferences.getBoolean("nativeToast", false)
    private val notificationPermissionCalls = mutableListOf<PluginCall>()
    private val notifications get() = SystemNotifications.get(context)
    private var exportPending = false
    private var activeExportFile: File? = null
    private val stagedExports by lazy {
        StagedAttachmentExport(context.cacheDir, decodeBase64 = { Base64.decode(it, Base64.DEFAULT) })
    }
    private class JSObjectPayloadBuffer(private val data: JSObject) : StagedAttachmentExport.CallPayloadBuffer {
        override fun getString(key: String): String? = data.getString(key)
        override fun putString(key: String, value: String) { data.put(key, value) }
        override fun remove(key: String) { data.remove(key) }
        override fun has(key: String): Boolean = data.has(key)
        override fun serializedByteLength(): Int = data.toString().toByteArray(Charsets.UTF_8).size
    }
    private class PendingShare(val token: String, val call: PluginCall, val file: File) {
        val result = ShareResult(token)
        var receiver: BroadcastReceiver? = null
        var sender: PendingIntent? = null
    }
    private var pendingShare: PendingShare? = null
    private fun pruneShareCache() {
        val cutoff = System.currentTimeMillis() - 24L * 60 * 60 * 1000
        File(context.cacheDir, "shared-images").listFiles()?.forEach {
            if (it.isFile && it != pendingShare?.file && it.lastModified() < cutoff) it.delete()
        }
    }
    override fun load() {
        pruneShareCache()
        stagedExports.prune(activeExportFile)
        activity.runOnUiThread { if (!destroyed) receiveNotificationIntent(activity.intent) }
    }
    private fun resetForegroundBanner() {
        bannerOwner.invalidate()
        bannerRenderer?.hide()
    }

    internal fun resetForegroundNotices() {
        toastOwner.invalidate()
        toastRenderer?.hide()
        resetForegroundBanner()
    }

    internal fun updateForegroundNoticeConfiguration() {
        bannerRenderer?.configurationChanged()
        toastRenderer?.configurationChanged()
    }

    internal fun giveForegroundNoticeKeyboardFocus(event: KeyEvent): Boolean {
        val toast = toastRenderer
        if (toast?.isReturningKeyboardToPage() == true) return toast.startKeyboardFocus(event)
        return bannerRenderer?.startKeyboardFocus(event) == true || toast?.startKeyboardFocus(event) == true
    }

    private fun canShowForegroundBanner(): Boolean {
        if (destroyed || stopped || !resumed || activity.isFinishing || activity.isDestroyed) return false
        val web = bridge.webView ?: return false
        val current = web.url?.let(Uri::parse) ?: return false
        val expected = Uri.parse(bridge.localUrl)
        return web.isAttachedToWindow && web.isShown && current.scheme == expected.scheme &&
            current.host == expected.host && current.port == expected.port
    }

    private fun foregroundBannerAction(call: PluginCall, action: () -> Unit) =
        foregroundNoticeAction(call, "Banner", "BANNER_UNCONFIRMED", action)

    private fun foregroundToastAction(call: PluginCall, action: () -> Unit) =
        foregroundNoticeAction(call, "Toast", "TOAST_UNCONFIRMED", action)

    private fun foregroundNoticeAction(call: PluginCall, role: String, code: String, action: () -> Unit) {
        activity.runOnUiThread {
            try {
                action()
            } catch (error: Exception) {
                Log.w("Silverhand$role", "${call.methodName} failed", error)
                call.reject("$role operation did not complete", code)
            }
        }
    }

    private fun bannerResult(call: PluginCall, status: String) = call.resolve(JSObject().put("status", status))

    @PluginMethod fun foregroundBannerSession(call: PluginCall) = foregroundBannerAction(call) {
        resetForegroundBanner()
        if (canShowForegroundBanner()) {
            call.resolve(JSObject().put("generation", bannerOwner.connect()))
        } else {
            call.resolve(JSObject().put("safeFallback", true))
        }
    }

    @PluginMethod fun foregroundBannerShow(call: PluginCall) = foregroundBannerAction(call) {
        val generation = call.getString("generation").orEmpty()
        val sequence = (call.getInt("sequence") ?: 0)
        if (!bannerOwner.current(generation)) {
            bannerResult(call, "expired")
        } else if (!bannerOwner.reserve(generation, sequence)) {
            bannerResult(call, "superseded")
        } else {
            val placement = noticeHost?.noticePlacement
            val id = call.getString("id").orEmpty()
            val title = call.getString("title").orEmpty()
            val host = noticeHost
            if (!canShowForegroundBanner() || host == null || placement == null || id.isBlank() || title.isBlank()) {
                bannerRenderer?.hide()
                placement?.bannerClosed()
                bannerResult(call, "never-shown")
            } else {
                val renderer = bannerRenderer ?: ForegroundBannerRenderer(host, bridge.webView, placement) {
                    themes.usesDarkBannerMaterial
                }.also { bannerRenderer = it }
                val content = ForegroundBannerContent(title, call.getString("subtitle"), call.getString("body"),
                    call.getBoolean("avatarPending", false) == true)
                bannerOwner.enteredRenderer(id)
                renderer.show(content,
                    opened = {
                        if (bannerOwner.dismiss(generation, sequence, id) && canShowForegroundBanner()) {
                            notifyListeners("foregroundBannerOpened", JSObject().put("generation", generation)
                                .put("sequence", sequence).put("id", id))
                        }
                    },
                    dismissed = { bannerOwner.dismiss(generation, sequence, id) },
                    layoutChanged = { layout ->
                        if (layout == null || (bannerOwner.owns(generation, sequence, id) && canShowForegroundBanner())) {
                            val bounds = layout?.let {
                                JSObject().put("bottomPx", it.bottomPx).put("viewportBottomPx", it.viewportBottomPx)
                            }
                            notifyListeners("foregroundBannerLayout", JSObject().put("generation", generation)
                                .put("sequence", sequence).put("layout", bounds ?: org.json.JSONObject.NULL))
                        }
                    })
                bannerResult(call, "shown")
            }
        }
    }

    @PluginMethod fun foregroundBannerCancel(call: PluginCall) = foregroundBannerAction(call) {
        val generation = call.getString("generation").orEmpty()
        val sequence = (call.getInt("sequence") ?: 0)
        when (bannerOwner.cancel(generation, sequence)) {
            BannerOwnership.Cancellation.SUPERSEDED -> bannerResult(call, "superseded")
            BannerOwnership.Cancellation.NEVER_SHOWN -> {
                bannerRenderer?.hide()
                bannerResult(call, "never-shown")
            }
            BannerOwnership.Cancellation.MAY_HAVE_SHOWN -> {
                bannerRenderer?.hide()
                bannerResult(call, "may-have-shown")
            }
        }
    }

    @PluginMethod fun foregroundBannerAvatar(call: PluginCall) = foregroundBannerAction(call) {
        if (bannerOwner.owns(call.getString("generation").orEmpty(), (call.getInt("sequence") ?: 0), call.getString("id").orEmpty()))
            bannerRenderer?.updateAvatar(call.getString("imageBase64"))
        call.resolve()
    }

    private fun toastTicket(call: PluginCall) = ToastOwnership.Ticket(
        call.getString("generation").orEmpty(), call.getInt("sequence") ?: 0, call.getString("id").orEmpty(),
    )

    private fun toastReceipt(ticket: ToastOwnership.Ticket) =
        JSObject().put("generation", ticket.generation()).put("sequence", ticket.sequence()).put("id", ticket.id())

    @PluginMethod fun foregroundToastSession(call: PluginCall) = foregroundToastAction(call) {
        if (!canShowForegroundBanner() || noticeHost == null) {
            call.resolve(JSObject().put("configured", toastConfigured))
        } else {
            toastOwner.invalidate()
            toastRenderer?.hide()
            call.resolve(JSObject().put("generation", toastOwner.connect(toastConfigured))
                .put("configured", toastConfigured))
        }
    }

    @PluginMethod fun foregroundToastMode(call: PluginCall) = foregroundToastAction(call) {
        val generation = call.getString("generation").orEmpty()
        val round = call.getInt("round") ?: 0
        val enabled = call.getBoolean("enabled") == true
        val mode = toastOwner.change(generation, round, enabled) { toastRenderer?.hide() ?: 0 }
        if (mode == null) {
            bannerResult(call, "stale")
        } else {
            call.getBoolean("configured")?.let { value ->
                if (toastConfigured != value)
                    check(toastPreferences.edit().putBoolean("nativeToast", value).commit()) { "Toast preference write failed" }
            }
            val receipt = JSObject().put("status", "confirmed").put("round", round)
                .put("enabled", mode.enabled()).put("remainingMs", mode.remaining())
            mode.ticket()?.let { receipt.put("handoff", toastReceipt(it)) }
            call.resolve(receipt)
        }
    }

    @PluginMethod fun foregroundToastShow(call: PluginCall) = foregroundToastAction(call) {
        val host = noticeHost
        val ticket = toastTicket(call)
        val title = call.getString("title").orEmpty()
        if (host == null || !canShowForegroundBanner() || ticket.id().isBlank() || title.isBlank() ||
            !toastOwner.reserve(ticket)) {
            bannerResult(call, "unavailable")
        } else {
            val renderer = toastRenderer ?: ForegroundToastRenderer(host, host.noticePlacement) {
                themes.usesDarkBannerMaterial
            }.also { toastRenderer = it }
            val content = ForegroundToastContent(title, call.getString("description"), call.getString("tone").orEmpty(),
                call.getString("glyph"), call.getString("action"), call.getBoolean("sticky") == true)
            renderer.show(ticket, content, activate = {
                if (toastOwner.owns(ticket) && canShowForegroundBanner())
                    notifyListeners("foregroundToastAction", toastReceipt(ticket))
            }, closed = {
                if (toastOwner.finish(ticket)) notifyListeners("foregroundToastClosed", toastReceipt(ticket))
            })
            bannerResult(call, "shown")
        }
    }

    @PluginMethod fun foregroundToastCancel(call: PluginCall) = foregroundToastAction(call) {
        val ticket = toastTicket(call)
        if (toastOwner.cancel(ticket)) {
            toastRenderer?.hide()
            toastOwner.cleared()
        }
        bannerResult(call, "cleared")
    }

    private fun notificationResult(call: PluginCall, status: String) {
        call.resolve(JSObject().put("status", status))
    }
    private fun clearNotifications() {
        notifications.reset()
        val pending = notificationPermissionCalls.toList()
        notificationPermissionCalls.clear()
        for (call in pending) notificationResult(call, "session-expired")
    }
    private fun notificationAction(call: PluginCall, action: () -> Unit) {
        activity.runOnUiThread {
            try {
                check(!destroyed) { "Notification Activity owner closed" }
                action()
            } catch (error: Exception) {
                Log.e("SilverhandNotifications", "${call.methodName} failed", error)
                call.reject(error.message ?: "Notification operation failed", "NOTIFICATION_FAILED")
            }
        }
    }
    private fun postNotification(call: PluginCall) {
        if (!notifications.current(call.getString("session"))) {
            notificationResult(call, "session-expired"); return
        }
        if (call.getBoolean("force", false) != true && resumed && activity.hasWindowFocus()) {
            notificationResult(call, "suppressed-focused"); return
        }
        notificationResult(call, notifications.post(call.data))
    }
    @PluginMethod fun notificationSession(call: PluginCall) = notificationAction(call) {
        call.resolve(JSObject().put("session", notifications.session()))
    }
    @PluginMethod fun notificationShow(call: PluginCall) = notificationAction(call) {
        if (!notifications.current(call.getString("session"))) {
            notificationResult(call, "session-expired")
        } else if (call.getBoolean("force", false) != true && resumed && activity.hasWindowFocus()) {
            notificationResult(call, "suppressed-focused")
        } else if (notifications.permitted()) {
            postNotification(call)
        } else if (notificationPermissionCalls.isNotEmpty()) {
            if (notificationPermissionCalls.size < 32) notificationPermissionCalls.add(call)
            else notificationResult(call, "permission-request-busy")
        } else if (!resumed || notifications.prompted()) {
            notificationResult(call, "not-authorized-or-undecided")
        } else {
            notifications.markPrompted() // Anti-nag history only; never a permanent-denial inference.
            notificationPermissionCalls.add(call)
            try { requestPermissionForAlias("notifications", call, "notificationPermissionReturned") }
            catch (error: Exception) { notificationPermissionCalls.remove(call); throw error }
        }
    }
    @PermissionCallback private fun notificationPermissionReturned(call: PluginCall) {
        val pending = notificationPermissionCalls.toList()
        notificationPermissionCalls.clear()
        for (request in pending) notificationAction(request) { postNotification(request) }
    }
    @PluginMethod fun notificationDismiss(call: PluginCall) = notificationAction(call) {
        val session = call.getString("session") ?: error("Missing notification session")
        val values = call.getArray("ids") ?: error("Missing notification ids")
        val ids = (0 until values.length()).map { values.getString(it) }
        notificationResult(call, notifications.dismiss(session, ids))
    }
    @PluginMethod fun notificationTakeClicks(call: PluginCall) = notificationAction(call) {
        val session = call.getString("session") ?: error("Missing notification session")
        call.resolve(JSObject().put("clicks", notifications.takeClicks(session)))
    }
    private fun receiveNotificationIntent(intent: Intent) {
        if (notifications.acceptClick(intent)) notifyListeners("systemNotificationClicked", JSObject())
    }
    override fun handleOnNewIntent(intent: Intent) { receiveNotificationIntent(intent) }
    private fun finishShare(pending: PendingShare) {
        if (pendingShare !== pending) return
        pendingShare = null
        pending.receiver?.let { context.unregisterReceiver(it) }
        pending.sender?.cancel()
        val reason = pending.result.reason
        // Unknown outcomes may already have handed the URI to another app.
        // Never delete those files when the chooser Activity returns.
        if (reason == ShareResult.Reason.LAUNCH_FAILED) pending.file.delete()
        Log.i("SilverhandShare", "reason=$reason token=${pending.token}")
        when (reason) {
            ShareResult.Reason.SELECTED -> pending.call.resolve(JSObject().put("completed", true))
            ShareResult.Reason.LAUNCH_FAILED -> pending.call.reject("Unable to open image share sheet")
            else -> pending.call.reject("Share outcome not confirmed. Check the selected app before sharing again.", "UNCONFIRMED")
        }
    }
    private fun client(): ClientBridge = core ?: ClientBridge(KeystoreRecord(context)).also {
        core = it
        it.active(!stopped)
        it.listen { event, payload -> if (!destroyed) {
            if (event == "sessionInvalidated") {
                activity.runOnUiThread { if (!destroyed) resetForegroundNotices() }
                clearNotifications()
            }
            notifyListeners(event, JSObject(payload))
        } }
    }
    private fun invoke(call: PluginCall, method: String) {
        scope.launch {
            try {
                val bridge = client()
                if (method == "logout") {
                    resetForegroundNotices()
                    clearNotifications()
                }
                val id = UUID.randomUUID().toString()
                val response = suspendCancellableCoroutine<String> { continuation ->
                    bridge.start(id, method, call.data.toString()) { result ->
                        if (continuation.isActive) continuation.resume(result)
                    }
                    continuation.invokeOnCancellation {
                        activity.runOnUiThread { bridge.cancel(id) }
                    }
                }
                val result = JSObject(response)
                if (result.getBoolean("ok", false) == true) {
                    val value = JSObject(result.getJSONObject("value").toString())
                    if (method in setOf("saveProfile", "clearProfile") ||
                        (method == "authenticate" && value.getBoolean("ok", false) == true)) {
                        resetForegroundNotices()
                        clearNotifications()
                    }
                    call.resolve(value)
                }
                else call.reject(result.getString("error", "Native request failed"))
            } catch (e: CancellationException) {
                call.reject("Native request canceled", "CANCELED")
            } catch (e: Throwable) { call.reject(e.message ?: "Native request failed") }
        }
    }
    @PluginMethod fun getProfile(call: PluginCall) = invoke(call, "getProfile")
    @PluginMethod fun saveProfile(call: PluginCall) = invoke(call, "saveProfile")
    @PluginMethod fun clearProfile(call: PluginCall) = invoke(call, "clearProfile")
    @PluginMethod fun authState(call: PluginCall) = invoke(call, "authState")
    @PluginMethod fun serverInfo(call: PluginCall) = invoke(call, "serverInfo")
    @PluginMethod fun passwordRecovery(call: PluginCall) = invoke(call, "passwordRecovery")
    @PluginMethod fun authenticate(call: PluginCall) = invoke(call, "authenticate")
    @PluginMethod fun logout(call: PluginCall) = invoke(call, "logout")
    @PluginMethod fun request(call: PluginCall) = invoke(call, "request")
    @PluginMethod fun upload(call: PluginCall) = invoke(call, "upload")
    @PluginMethod fun openSocket(call: PluginCall) = invoke(call, "openSocket")
    @PluginMethod fun sendSocket(call: PluginCall) = invoke(call, "sendSocket")
    @PluginMethod fun closeSocket(call: PluginCall) = invoke(call, "closeSocket")
    @PluginMethod fun appVersion(call: PluginCall) { call.resolve(JSObject().put("version", BuildConfig.VERSION_NAME)) }
    private fun themeCall(call: PluginCall, save: Boolean) {
        if (destroyed) { call.reject("Theme owner has closed", "CANCELED"); return }
        scope.launch {
            try {
                val value = withContext(Dispatchers.IO) {
                    val request = currentCoroutineContext()
                    val prefs = { context.applicationContext.getSharedPreferences("silverhand-appearance-v1", Context.MODE_PRIVATE) }
                    if (save) { themes.save(prefs, call.getString("theme")) { request.ensureActive() }; null }
                    else themes.read(prefs) { request.ensureActive() }
                }
                bannerRenderer?.appearanceChanged()
                toastRenderer?.appearanceChanged()
                call.resolve(JSObject().put("theme", value ?: org.json.JSONObject.NULL))
            } catch (e: CancellationException) {
                call.reject("Theme request canceled", "CANCELED")
            } catch (e: Exception) {
                call.reject(e.message ?: "Theme save/read not confirmed", "THEME_UNCONFIRMED")
            }
        }
    }
    @PluginMethod fun getTheme(call: PluginCall) = themeCall(call, false)
    @PluginMethod fun saveTheme(call: PluginCall) = themeCall(call, true)
    @PluginMethod fun openExternal(call: PluginCall) {
        activity.runOnUiThread {
            try {
                val uri = Uri.parse(call.getString("url") ?: "")
                require(uri.scheme?.lowercase() in setOf("http", "https", "mailto")) { "Unsupported external URL" }
                activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
                call.resolve()
            } catch (e: Exception) { call.reject(e.message ?: "Unable to open URL") }
        }
    }
    @PluginMethod fun saveAttachment(call: PluginCall) {
        activity.runOnUiThread {
            if (destroyed || exportPending || pendingShare != null) {
                call.reject("A file save is already pending")
                return@runOnUiThread
            }
            val payload = JSObjectPayloadBuffer(call.data)
            val encoded = StagedAttachmentExport.takeBase64Option(payload)
            if (encoded == null) {
                call.reject("Missing file bytes")
                return@runOnUiThread
            }
            val filename = StagedAttachmentExport.sanitizeFilename(call.getString("filename"))
            exportPending = true
            scope.launch {
                val stagedRef = AtomicReference<StagedAttachmentExport.StagedFile?>(null)
                try {
                    val prepared = withContext(Dispatchers.IO) {
                        stagedExports.prune(activeExportFile)
                        stagedExports.stageBytes(encoded).also { stagedRef.set(it) }
                    }
                    if (destroyed || activity.isFinishing || activity.isDestroyed) {
                        withContext(NonCancellable + Dispatchers.IO) {
                            stagedExports.discard(prepared.token, prepared.file)
                        }
                        payload.remove(StagedAttachmentExport.STAGED_TOKEN_KEY)
                        exportPending = false
                        call.reject("Activity closed before saving")
                        return@launch
                    }
                    StagedAttachmentExport.bindStagedToken(payload, prepared.token)
                    check(!call.data.has(StagedAttachmentExport.BASE64_KEY)) {
                        "Export call must not retain base64 before launching SAF"
                    }
                    if (BuildConfig.DEBUG || BuildConfig.ACCEPTANCE) {
                        Log.i(
                            "SilverhandExport",
                            "saveAttachment staged bytes=${prepared.size} optionsBytes=${payload.serializedByteLength()}",
                        )
                    }
                    activeExportFile = prepared.file
                    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("application/octet-stream")
                        .putExtra(Intent.EXTRA_TITLE, filename)
                    startActivityForResult(call, intent, "attachmentSaved")
                } catch (e: Exception) {
                    stagedRef.get()?.let { prepared ->
                        withContext(NonCancellable + Dispatchers.IO) {
                            stagedExports.discard(prepared.token, prepared.file)
                        }
                    }
                    payload.remove(StagedAttachmentExport.STAGED_TOKEN_KEY)
                    activeExportFile = null
                    exportPending = false
                    call.reject(e.message ?: "Unable to save")
                }
            }
        }
    }
    @ActivityCallback private fun attachmentSaved(call: PluginCall?, result: ActivityResult) {
        exportPending = false
        val activeFile = activeExportFile
        activeExportFile = null
        val token = call?.getString(StagedAttachmentExport.STAGED_TOKEN_KEY)
        call?.data?.remove(StagedAttachmentExport.STAGED_TOKEN_KEY)
        call?.data?.remove(StagedAttachmentExport.BASE64_KEY)
        if (call == null) {
            scope.launch(NonCancellable + Dispatchers.IO) { stagedExports.discard(token, activeFile) }
            return
        }
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            scope.launch {
                withContext(NonCancellable + Dispatchers.IO) { stagedExports.discard(token, activeFile) }
                call.resolve(JSObject().put("completed", false))
            }
            return
        }
        scope.launch {
            try {
                val written = withContext(Dispatchers.IO) {
                    try {
                        context.contentResolver.openOutputStream(uri, "wt")?.use { out ->
                            val count = stagedExports.copyTo(token, out)
                            out.flush()
                            count
                        } ?: error("Unable to open destination")
                    } finally {
                        stagedExports.discard(token, activeFile)
                    }
                }
                if (BuildConfig.DEBUG || BuildConfig.ACCEPTANCE) {
                    Log.i("SilverhandExport", "attachmentSaved bytes=$written")
                }
                call.resolve(JSObject().put("completed", true))
            } catch (e: Exception) {
                call.reject(e.message ?: "Unable to save attachment")
            }
        }
    }
    @PluginMethod fun sharePng(call: PluginCall) {
        activity.runOnUiThread {
            if (destroyed || exportPending || pendingShare != null) {
                call.reject("An image share is already pending or its owner has closed")
                return@runOnUiThread
            }
            var file: File? = null
            var pending: PendingShare? = null
            try {
                pruneShareCache()
                val payload = JSObjectPayloadBuffer(call.data)
                val encoded = StagedAttachmentExport.takeBase64Option(payload) ?: error("Missing image bytes")
                val bytes = Base64.decode(encoded, Base64.DEFAULT)
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                require(bounds.outWidth > 0 && bounds.outHeight > 0 &&
                    bounds.outWidth.toLong() * bounds.outHeight <= 32L * 1024 * 1024) { "Invalid or oversized image" }
                val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: error("Unable to decode image")
                val token = UUID.randomUUID().toString()
                try {
                    val directory = File(context.cacheDir, "shared-images").apply { check(isDirectory || mkdirs()) }
                    file = File(directory, "$token.png")
                    file.outputStream().use { output ->
                        if (bounds.outMimeType == "image/png") output.write(bytes)
                        else check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)) { "Unable to encode PNG" }
                    }
                } finally { bitmap.recycle() }
                val sharedFile = requireNotNull(file)
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.shared-images", sharedFile)
                val item = PendingShare(token, call, sharedFile)
                pending = item
                pendingShare = item
                val action = "${context.packageName}.SHARE_CHOSEN.$token"
                val receiver = object : BroadcastReceiver() {
                    override fun onReceive(context: Context, intent: Intent) {
                        if (intent.action != action) return
                        @Suppress("DEPRECATION")
                        val component = intent.getParcelableExtra<ComponentName>(Intent.EXTRA_CHOSEN_COMPONENT)
                        // Retain pending ownership until the chooser result so a second
                        // activity call cannot replace Capacitor's saved call prematurely.
                        item.result.chosen(token, component != null)
                    }
                }
                ContextCompat.registerReceiver(context, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
                item.receiver = receiver
                val flags = PendingIntent.FLAG_CANCEL_CURRENT or
                    (if (android.os.Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
                val sender = PendingIntent.getBroadcast(context, 0, Intent(action).setPackage(context.packageName), flags)
                item.sender = sender
                val send = Intent(Intent.ACTION_SEND).setType("image/png")
                    .putExtra(Intent.EXTRA_STREAM, uri)
                    .apply { clipData = ClipData.newUri(context.contentResolver, "Image", uri) }
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                val chooser = Intent.createChooser(send, "Share image", sender.intentSender)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                check(!call.data.has(StagedAttachmentExport.BASE64_KEY)) {
                    "Share call must not retain base64 before launching chooser"
                }
                if (BuildConfig.DEBUG || BuildConfig.ACCEPTANCE) {
                    Log.i(
                        "SilverhandExport",
                        "sharePng prepared bytes=${bytes.size} optionsBytes=${payload.serializedByteLength()}",
                    )
                }
                startActivityForResult(call, chooser, "imageShared")
            } catch (e: Exception) {
                if (pending != null) {
                    if (pending.result.failed(pending.token)) finishShare(pending)
                } else {
                    file?.delete()
                    call.reject(e.message ?: "Unable to share image")
                }
            }
        }
    }
    @ActivityCallback private fun imageShared(call: PluginCall?, result: ActivityResult) {
        val pending = pendingShare ?: return
        if (call?.callbackId != pending.call.callbackId) return
        // RESULT_CANCELED is also used by some successful chooser routes. A
        // target callback received first confirms handoff; otherwise return neutral unknown.
        if (pending.result.returned(pending.token)) finishShare(pending)
    }
    override fun handleOnStart() {
        core?.active(true)
        if (stopped) notifyListeners("foreground", JSObject())
        stopped = false
    }
    override fun handleOnStop() {
        stopped = true
        resetForegroundNotices()
        core?.active(false)
    }
    override fun handleOnResume() { resumed = true }
    override fun handleOnPause() { resumed = false }
    override fun handleOnDestroy() {
        destroyed = true
        toastOwner.invalidate()
        toastRenderer?.dispose()
        toastRenderer = null
        bannerOwner.invalidate()
        bannerRenderer?.dispose()
        bannerRenderer = null
        val pending = notificationPermissionCalls.toList()
        notificationPermissionCalls.clear()
        for (call in pending) notificationResult(call, "activity-owner-closed")
        pendingShare?.let { if (it.result.destroyed(it.token)) finishShare(it) }
        core?.shutdown()
        scope.cancel()
        core = null
    }
}

/** Theme-only state. SharedPreferences can change its in-memory map before a
 * failed commit; reading that map must not turn a failed save into an ack. */
internal class ThemePreferences {
    private var writeUnconfirmed = false
    private val ids = setOf("glass", "studio-light", "poster", "iris", "slack-dark")
    @Volatile private var confirmedTheme: String? = null

    // The app's default studio-light and the other fixed skins use light material.
    val usesDarkBannerMaterial: Boolean get() = confirmedTheme == "slack-dark"

    @Synchronized fun read(prefs: () -> SharedPreferences, checkActive: () -> Unit): String? {
        checkActive()
        check(!writeUnconfirmed) { "Previous theme save not confirmed" }
        val theme = prefs().getString("theme", null)
        check(theme == null || theme in ids) { "Invalid stored theme" }
        confirmedTheme = theme
        return theme
    }

    @Synchronized fun save(prefs: () -> SharedPreferences, theme: String?, checkActive: () -> Unit) {
        // Cancellation while blocked on this monitor must prevent a stale write.
        // Once commit has begun, cancellation is not a rollback guarantee.
        checkActive()
        require(theme in ids) { "Invalid theme" }
        writeUnconfirmed = true
        check(prefs().edit().putString("theme", theme).commit()) { "Theme save not confirmed" }
        confirmedTheme = theme
        writeUnconfirmed = false
    }
}
