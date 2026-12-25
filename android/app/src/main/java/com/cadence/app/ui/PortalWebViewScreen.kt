package com.cadence.app.ui

import android.annotation.SuppressLint
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView

data class PortalPreset(val label: String, val url: String)

val PORTAL_PRESETS = listOf(
    PortalPreset("LinkedIn", "https://www.linkedin.com/login"),
    PortalPreset("Naukri", "https://www.naukri.com/nlogin/login"),
    PortalPreset("Apna", "https://apna.co/"),
    PortalPreset("Internshala", "https://internshala.com/login/student")
)

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun PortalWebViewScreen(initialUrl: String) {
    var activeUrl by remember(initialUrl) { mutableStateOf(initialUrl) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            PORTAL_PRESETS.forEach { preset ->
                FilterChip(
                    selected = activeUrl.startsWith(preset.url.substringBefore("/login")),
                    onClick = {
                        activeUrl = preset.url
                        webViewRef?.loadUrl(preset.url)
                    },
                    label = { Text(preset.label) }
                )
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
                    webChromeClient = WebChromeClient()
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
                if (view.url != activeUrl && activeUrl.isNotBlank()) {
                    view.loadUrl(activeUrl)
                }
            }
        )
    }
}
