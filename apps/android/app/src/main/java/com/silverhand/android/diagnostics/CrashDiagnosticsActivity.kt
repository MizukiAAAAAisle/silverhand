package com.silverhand.android.diagnostics

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.doOnPreDraw
import com.silverhand.android.R
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class CrashDiagnosticsActivity : Activity() {
    private val screenScope = MainScope()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        val padding = (24 * resources.displayMetrics.density).toInt()
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        ViewCompat.setOnApplyWindowInsetsListener(layout) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(safe.left + padding, safe.top + padding, safe.right + padding, safe.bottom + padding)
            insets
        }
        layout.addView(TextView(this).apply {
            setText(R.string.crash_diagnostics_title)
            setTextAppearance(android.R.style.TextAppearance_Material_Title)
        })
        layout.addView(TextView(this).apply { setText(R.string.crash_diagnostics_description) })

        val preview = TextView(this).apply {
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
            setPadding(0, padding, 0, padding)
        }
        layout.addView(ScrollView(this).apply {
            addView(preview, MATCH_PARENT, WRAP_CONTENT)
        }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))

        val share = Button(this).apply {
            setText(R.string.crash_diagnostics_share)
            isEnabled = false
        }
        layout.addView(share)
        setContentView(layout)

        layout.doOnPreDraw {
            layout.post {
                screenScope.launch {
                    val report = withContext(Dispatchers.IO) {
                        exportDirectory().let(::pruneOldExports)
                        readCrashReport(applicationContext).toString(2) + "\n"
                    }
                    preview.text = report
                    share.isEnabled = true
                    share.setOnClickListener { shareReport(report, share) }
                }
            }
        }
    }

    override fun onDestroy() {
        screenScope.cancel()
        super.onDestroy()
    }

    private fun shareReport(report: String, button: Button) {
        button.isEnabled = false
        screenScope.launch {
            try {
                val uri = withContext(Dispatchers.IO) {
                    val directory = exportDirectory()
                    directory.mkdirs()
                    pruneOldExports(directory)
                    val file = File.createTempFile("silverhand-diagnostics-", ".json", directory)
                    file.writeText(report)
                    FileProvider.getUriForFile(this@CrashDiagnosticsActivity, "$packageName.crash-export", file)
                }
                val share = Intent(Intent.ACTION_SEND).apply {
                    type = "application/json"
                    putExtra(Intent.EXTRA_STREAM, uri)
                    clipData = ClipData.newRawUri("Silverhand diagnostics", uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                startActivity(Intent.createChooser(share, null))
            } catch (_: IOException) {
                showShareError()
            } catch (_: ActivityNotFoundException) {
                showShareError()
            } finally {
                button.isEnabled = true
            }
        }
    }

    private fun showShareError() {
        Toast.makeText(this, R.string.crash_diagnostics_share_failed, Toast.LENGTH_LONG).show()
    }

    private fun exportDirectory() = File(cacheDir, "crash-exports")

    private fun pruneOldExports(directory: File) {
        // A receiver may open the URI well after the chooser closes.
        val cutoff = System.currentTimeMillis() - TimeUnit.HOURS.toMillis(24)
        directory.listFiles()?.forEach { file ->
            if (file.isFile && file.lastModified() < cutoff) file.delete()
        }
    }
}

class CrashExportProvider : FileProvider()
