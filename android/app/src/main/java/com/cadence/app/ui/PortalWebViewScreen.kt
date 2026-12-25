package com.cadence.app.ui

import android.annotation.SuppressLint
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.cadence.app.data.LocalVault
import org.json.JSONObject

data class PortalPreset(val label: String, val url: String)

val PORTAL_PRESETS = listOf(
    PortalPreset("LinkedIn", "https://www.linkedin.com/jobs/"),
    PortalPreset("Naukri", "https://www.naukri.com/nlogin/login"),
    PortalPreset("Apna", "https://apna.co/"),
    PortalPreset("Shine", "https://www.shine.com/myshine/login/"),
    PortalPreset("Foundit", "https://www.foundit.in/rio/login")
)

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun PortalWebViewScreen(
    initialUrl: String,
    vault: LocalVault,
    onFreeRam: (() -> Unit)? = null
) {
    var activeUrl by remember(initialUrl) { mutableStateOf(initialUrl) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var pageTitle by remember { mutableStateOf("Loading...") }

    // Reclaim ~120-200MB Chromium renderer RAM immediately when leaving this tab
    DisposableEffect(Unit) {
        onDispose {
            webViewRef?.let { wv ->
                wv.stopLoading()
                wv.onPause()
                wv.removeAllViews()
                wv.destroy()
            }
            webViewRef = null
            vault.appendLog("System", "INFO", "Portal WebView destroyed to free RAM")
            onFreeRam?.invoke()
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 8.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            PORTAL_PRESETS.forEach { preset ->
                FilterChip(
                    selected = activeUrl.contains(preset.label.lowercase()),
                    onClick = {
                        activeUrl = preset.url
                        webViewRef?.loadUrl(preset.url)
                    },
                    label = { Text(preset.label) }
                )
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedButton(
                onClick = {
                    val name = JSONObject.quote(vault.candidateName)
                    val email = JSONObject.quote(vault.accountEmail)
                    val phone = JSONObject.quote(vault.candidatePhone)
                    val js = """
                        (function() {
                          const vals = { name: $name, email: $email, phone: $phone };
                          let filled = 0;
                          document.querySelectorAll('input').forEach(el => {
                            const k = (el.name + ' ' + el.id + ' ' + (el.placeholder||'')).toLowerCase();
                            if (k.includes('email') && vals.email) { el.value = vals.email; filled++; }
                            else if ((k.includes('phone') || k.includes('mobile')) && vals.phone) { el.value = vals.phone; filled++; }
                            else if (k.includes('name') && vals.name) { el.value = vals.name; filled++; }
                          });
                          return filled;
                        })();
                    """.trimIndent()
                    webViewRef?.evaluateJavascript(js) { count ->
                        vault.appendLog("Portal", "OK", "Auto-filled $count form field(s) in WebView")
                    }
                },
                modifier = Modifier.height(34.dp)
            ) {
                Text("Auto-Fill CV", style = MaterialTheme.typography.labelSmall)
            }

            OutlinedButton(
                onClick = { webViewRef?.reload() },
                modifier = Modifier.height(34.dp)
            ) {
                Text("Reload", style = MaterialTheme.typography.labelSmall)
            }
        }

        AndroidView(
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
                    settings.loadsImagesAutomatically = !vault.blockWebViewImages
                    webChromeClient = object : WebChromeClient() {
                        override fun onReceivedTitle(view: WebView?, title: String?) {
                            if (!title.isNullOrBlank()) pageTitle = title
                        }
                    }
                    webViewClient = object : WebViewClient() {
                        override fun onPageFinished(view: WebView?, url: String?) {
                            super.onPageFinished(view, url)
                            CookieManager.getInstance().flush()
                        }
                    }
                    loadUrl(activeUrl)
                    webViewRef = this
                }
            },
            update = { view ->
                view.settings.loadsImagesAutomatically = !vault.blockWebViewImages
                if (view.url != activeUrl && activeUrl.isNotBlank()) {
                    view.loadUrl(activeUrl)
                }
            }
        )
    }
}
