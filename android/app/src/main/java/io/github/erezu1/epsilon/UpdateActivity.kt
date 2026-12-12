package io.github.erezu1.epsilon

import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.FileProvider
import java.io.File

/**
 * Installs the update found (see [Updates]): asks Android's leave to install apps when Epsilon lacks it (with one
 * sentence why), downloads the APK with a progress dialog, and hands it to the system's installer.
 */
class UpdateActivity : ComponentActivity() {

    private lateinit var release: Releases.Release
    @Volatile private var stopped = false
    private var started = false
    private var dialog: AlertDialog? = null
    private var bar: ProgressBar? = null

    private val askLeave = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (canInstall()) download()
        else {
            Toast.makeText(this, R.string.update_not_allowed, Toast.LENGTH_LONG).show()
            finish()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        NotificationManagerCompat.from(this).cancel(Updates.ID)
        val r = Updates.available(this)
        if (r == null) {
            Toast.makeText(this, R.string.update_none, Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        release = r
        if (canInstall()) download() else explain()
    }

    private fun canInstall() = packageManager.canRequestPackageInstalls()

    private fun explain() {
        AlertDialog.Builder(this)
            .setTitle(R.string.update_leave_title)
            .setMessage(R.string.update_leave_text)
            .setPositiveButton(R.string.notif_ask_ok) { _, _ ->
                askLeave.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            }
            .setNegativeButton(android.R.string.cancel) { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .show()
    }

    private fun download() {
        if (started) return
        started = true
        val pad = (20 * resources.displayMetrics.density).toInt()
        val p = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100; isIndeterminate = true }
        bar = p
        val box = LinearLayout(this).apply { setPadding(pad + pad / 2, pad / 2, pad + pad / 2, 0); addView(p) }
        dialog = AlertDialog.Builder(this)
            .setTitle(getString(R.string.update_downloading, release.name))
            .setView(box)
            .setNegativeButton(android.R.string.cancel) { _, _ -> stopped = true; finish() }
            .setCancelable(false)
            .show()
        Thread {
            try {
                var shown = -1
                val f = Updates.download(applicationContext, release) { done, total ->
                    if (total > 0) {
                        val pc = (done * 100 / total).toInt().coerceIn(0, 100)
                        if (pc != shown) { shown = pc; runOnUiThread { p.isIndeterminate = false; p.progress = pc } }
                    }
                    !stopped
                }
                runOnUiThread { install(f) }
            } catch (e: Exception) {
                runOnUiThread {
                    if (!stopped) Toast.makeText(this, getString(R.string.update_failed, e.message ?: ""), Toast.LENGTH_LONG).show()
                    finish()
                }
            }
        }.start()
    }

    private fun install(f: File) {
        dialog?.dismiss()
        if (stopped || isFinishing) return
        // the file must be this app, newer than this one (the installer itself checks the signing key)
        val info = packageManager.getPackageArchiveInfo(f.path, 0)
        val code = info?.let { if (Build.VERSION.SDK_INT >= 28) it.longVersionCode else @Suppress("DEPRECATION") it.versionCode.toLong() }
        if (info == null || info.packageName != packageName || code == null || code <= BuildConfig.VERSION_CODE) {
            f.delete()
            Toast.makeText(this, getString(R.string.update_failed, "not a newer Epsilon"), Toast.LENGTH_LONG).show()
            finish()
            return
        }
        val uri = FileProvider.getUriForFile(this, "$packageName.files", f)
        try {
            startActivity(Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            Toast.makeText(this, getString(R.string.update_failed, e.message ?: ""), Toast.LENGTH_LONG).show()
        }
        finish()
    }

    override fun onDestroy() {
        dialog?.dismiss()
        super.onDestroy()
    }
}
