package com.cadence.app.data

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import com.cadence.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.TimeUnit

data class AppUpdateInfo(
    val versionCode: Int,
    val versionName: String,
    val apkUrl: String,
    val releaseNotes: String,
    val isUpdateAvailable: Boolean
)

class AppUpdateManager(private val vault: LocalVault) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    suspend fun checkForUpdate(): Result<AppUpdateInfo> = withContext(Dispatchers.IO) {
        runCatching {
            val base = vault.backendUrl.trim().trimEnd('/')
            val url = "$base/downloads/version.json?t=${System.currentTimeMillis()}"
            val req = Request.Builder().url(url).get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) error("Update check HTTP ${res.code}")
                val json = JSONObject(res.body?.string().orEmpty())
                val remoteCode = json.optInt("versionCode", 1)
                val remoteName = json.optString("versionName", "1.0.0")
                val rawApkUrl = json.optString("apkUrl", "/downloads/cadence-android.apk")
                val fullApkUrl = if (rawApkUrl.startsWith("http")) rawApkUrl else "$base$rawApkUrl"
                val notes = json.optString("releaseNotes", "")
                AppUpdateInfo(
                    versionCode = remoteCode,
                    versionName = remoteName,
                    apkUrl = fullApkUrl,
                    releaseNotes = notes,
                    isUpdateAvailable = remoteCode > BuildConfig.VERSION_CODE
                )
            }
        }
    }

    suspend fun downloadAndPromptInstall(context: Context, apkUrl: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                val dir = File(context.cacheDir, "updates").apply { mkdirs() }
                val apkFile = File(dir, "cadence-update.apk")
                val req = Request.Builder().url(apkUrl).get().build()
                client.newCall(req).execute().use { res ->
                    if (!res.isSuccessful) error("APK download failed (HTTP ${res.code})")
                    val body = res.body ?: error("Empty APK response")
                    body.byteStream().use { input ->
                        FileOutputStream(apkFile).use { output ->
                            input.copyTo(output)
                        }
                    }
                }
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apkFile)
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(installIntent)
                vault.appendLog("System", "OK", "Downloaded APK update and launched installer")
            }
        }
}
