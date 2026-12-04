package com.silverhand.android

import android.app.Application
import java.io.File

class SilverhandApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        if (BuildConfig.CRASH_DIAGNOSTICS && getProcessName() == "$packageName:diagnostics") return

        // Volatile SwiftPM resource layout is isolated here, before loading Swift.
        for (suffix in listOf("bundle", "resources")) {
            val bundle = File(filesDir, "SilverhandNative_SilverhandNative.$suffix").apply { mkdirs() }
            assets.open("SilverhandNative_SilverhandNative.resources/Protocol.json").use { input ->
                File(bundle, "Protocol.json").outputStream().use { input.copyTo(it) }
            }
        }
        NativeTrustBootstrap.install(this)
        skip.foundation.ProcessInfo.launch(this)
        System.loadLibrary("SilverhandCore")
    }
}
