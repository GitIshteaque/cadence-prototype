package com.cadence.app

import android.annotation.SuppressLint
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.cadence.app.data.*
import com.cadence.app.ui.PortalWebViewScreen
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val vault = LocalVault(applicationContext)
        val updater = AppUpdateManager(vault)

        setContent {
            var isDark by remember { mutableStateOf(vault.darkMode) }
            MaterialTheme(
                colorScheme = if (isDark) darkColorScheme() else lightColorScheme()
            ) {
                CadenceReplicaShell(
                    vault = vault,
                    updater = updater,
                    isDark = isDark,
                    onToggleDark = { next ->
                        isDark = next
                        vault.darkMode = next
                    }
                )
            }
        }
    }
}

class CadenceAndroidBridge(
    private val context: android.content.Context,
    private val vault: LocalVault,
    private val onOpenPortal: (String) -> Unit
) {
    @JavascriptInterface
    fun dial(phone: String) {
        OutreachHelper.openDialer(context, phone)
    }

    @JavascriptInterface
    fun shareWhatsAppWithCv(phone: String, company: String, zone: String, introText: String) {
        val lead = MapsOfficeLead(
            id = "wa-${System.currentTimeMillis()}",
            zoneLabel = zone,
            company = company,
            address = zone,
            website = "",
            phone = phone,
            hrEmail = ""
        )
        OutreachHelper.shareToWhatsAppWithCv(context, vault, lead)
    }

    @JavascriptInterface
    fun openPortal(url: String) {
        onOpenPortal(url)
    }
}

@SuppressLint("SetJavaScriptEnabled")
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CadenceReplicaShell(
    vault: LocalVault,
    updater: AppUpdateManager,
    isDark: Boolean,
    onToggleDark: (Boolean) -> Unit
) {
    var mode by remember { mutableStateOf("app") } // "app" | "portals" | "config"
    var portalUrl by remember { mutableStateOf("https://www.linkedin.com/jobs/") }
    var appWebView by remember { mutableStateOf<WebView?>(null) }
    var updateInfo by remember { mutableStateOf<AppUpdateInfo?>(null) }
    var installingUpdate by remember { mutableStateOf(false) }

    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    LaunchedEffect(Unit) {
        updater.checkForUpdate().onSuccess { info ->
            if (info.isUpdateAvailable) updateInfo = info
        }
    }

    BackHandler(enabled = mode != "app" || (appWebView?.canGoBack() == true)) {
        if (mode != "app") {
            mode = "app"
        } else if (appWebView?.canGoBack() == true) {
            appWebView?.goBack()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text("Cadence Career", fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleMedium)
                        Text(
                            "v${BuildConfig.VERSION_NAME} · ${if (mode == "portals") "Persistent Portal" else "1:1 Web Replica"}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                },
                actions = {
                    TextButton(onClick = { mode = if (mode == "portals") "app" else "portals" }) {
                        Text(if (mode == "portals") "Back to App" else "Portal Logins")
                    }
                    IconButton(onClick = { appWebView?.reload() }) {
                        Icon(Icons.Default.Refresh, contentDescription = "Reload")
                    }
                    IconButton(onClick = { mode = if (mode == "config") "app" else "config" }) {
                        Icon(Icons.Default.Settings, contentDescription = "Mobile Config")
                    }
                }
            )
        }
    ) { padding ->
        Column(modifier = Modifier.padding(padding).fillMaxSize()) {
            updateInfo?.takeIf { it.isUpdateAvailable }?.let { info ->
                Surface(
                    color = MaterialTheme.colorScheme.primaryContainer,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Update v${info.versionName} Available", fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.labelMedium)
                            if (info.releaseNotes.isNotBlank()) {
                                Text(info.releaseNotes, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        Button(
                            enabled = !installingUpdate,
                            onClick = {
                                installingUpdate = true
                                scope.launch {
                                    updater.downloadAndPromptInstall(context, info.apkUrl)
                                        .onFailure { Toast.makeText(context, it.message, Toast.LENGTH_LONG).show() }
                                    installingUpdate = false
                                }
                            }
                        ) {
                            Text(if (installingUpdate) "Downloading..." else "Install")
                        }
                    }
                }
            }

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                when (mode) {
                    "portals" -> PortalWebViewScreen(
                        initialUrl = portalUrl,
                        vault = vault
                    )

                    "config" -> {
                        var serverUrl by remember { mutableStateOf(vault.backendUrl) }
                        var blockImgs by remember { mutableStateOf(vault.blockWebViewImages) }
                        var updateStatus by remember { mutableStateOf("Installed: v${BuildConfig.VERSION_NAME}") }

                        Column(
                            modifier = Modifier.fillMaxSize().padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Text("Android Connection & Optimization", fontWeight = FontWeight.SemiBold)
                            OutlinedTextField(
                                value = serverUrl,
                                onValueChange = { serverUrl = it; vault.backendUrl = it },
                                label = { Text("Cadence App URL (Vercel or PC LAN/Tunnel)") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Button(
                                onClick = {
                                    mode = "app"
                                    appWebView?.loadUrl(vault.backendUrl)
                                },
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Load App Viewer") }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("Block Portal Images (Saves 60% RAM)")
                                Switch(checked = blockImgs, onCheckedChange = { blockImgs = it; vault.blockWebViewImages = it })
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("Dark Theme Shell")
                                Switch(checked = isDark, onCheckedChange = onToggleDark)
                            }

                            HorizontalDivider()
                            Text(updateStatus, style = MaterialTheme.typography.bodySmall)
                            OutlinedButton(
                                onClick = {
                                    scope.launch {
                                        updateStatus = "Checking..."
                                        updater.checkForUpdate()
                                            .onSuccess { info ->
                                                if (info.isUpdateAvailable) {
                                                    updateInfo = info
                                                    updateStatus = "Update v${info.versionName} ready above!"
                                                } else {
                                                    updateStatus = "Up to date (v${BuildConfig.VERSION_NAME})"
                                                }
                                            }
                                            .onFailure { updateStatus = "Check failed: ${it.message}" }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Check for APK Updates") }
                        }
                    }

                    else -> AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { ctx ->
                            WebView(ctx).apply {
                                val cm = CookieManager.getInstance()
                                cm.setAcceptCookie(true)
                                cm.setAcceptThirdPartyCookies(this, true)
                                settings.javaScriptEnabled = true
                                settings.domStorageEnabled = true
                                settings.databaseEnabled = true
                                settings.cacheMode = WebSettings.LOAD_DEFAULT
                                settings.useWideViewPort = true
                                settings.loadWithOverviewMode = true
                                addJavascriptInterface(
                                    CadenceAndroidBridge(ctx, vault) { url ->
                                        post {
                                            portalUrl = url
                                            mode = "portals"
                                        }
                                    },
                                    "CadenceAndroid"
                                )
                                webChromeClient = WebChromeClient()
                                webViewClient = object : WebViewClient() {
                                    override fun onPageFinished(view: WebView?, url: String?) {
                                        super.onPageFinished(view, url)
                                        CookieManager.getInstance().flush()
                                    }
                                }
                                loadUrl(vault.backendUrl)
                                appWebView = this
                            }
                        }
                    )
                }
            }
        }
    }
}
