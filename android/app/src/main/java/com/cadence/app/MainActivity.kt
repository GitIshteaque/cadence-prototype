package com.cadence.app

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.cadence.app.data.CadenceApiClient
import com.cadence.app.data.JobLeadItem
import com.cadence.app.data.LocalVault
import com.cadence.app.ui.PortalWebViewScreen
import kotlinx.coroutines.launch
import java.time.LocalDate

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val vault = LocalVault(applicationContext)
        val api = CadenceApiClient(vault)

        setContent {
            MaterialTheme {
                CadenceAppShell(vault = vault, api = api)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CadenceAppShell(vault: LocalVault, api: CadenceApiClient) {
    var selectedTab by remember { mutableIntStateOf(0) }
    var webViewUrl by remember { mutableStateOf("https://www.linkedin.com/jobs/") }
    var statusBanner by remember { mutableStateOf<String?>(null) }

    var jobs by remember { mutableStateOf<List<JobLeadItem>>(emptyList()) }
    var appliedJobs by remember { mutableStateOf(vault.getAppliedJobs()) }
    var loadingJobs by remember { mutableStateOf(false) }

    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Cadence Career", fontWeight = FontWeight.SemiBold) }
            )
        },
        bottomBar = {
            NavigationBar {
                NavigationBarItem(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    icon = { Icon(Icons.Default.Search, contentDescription = "Find Jobs") },
                    label = { Text("Jobs") }
                )
                NavigationBarItem(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    icon = { Icon(Icons.Default.Language, contentDescription = "Portals") },
                    label = { Text("Portals") }
                )
                NavigationBarItem(
                    selected = selectedTab == 2,
                    onClick = { selectedTab = 2 },
                    icon = { Icon(Icons.Default.CheckCircle, contentDescription = "Applied") },
                    label = { Text("Applied") }
                )
                NavigationBarItem(
                    selected = selectedTab == 3,
                    onClick = { selectedTab = 3 },
                    icon = { Icon(Icons.Default.Settings, contentDescription = "Settings") },
                    label = { Text("Settings") }
                )
            }
        }
    ) { padding ->
        Box(modifier = Modifier.padding(padding).fillMaxSize()) {
            when (selectedTab) {
                0 -> {
                    var role by remember { mutableStateOf(vault.targetRole) }
                    var loc by remember { mutableStateOf(vault.targetLocation) }
                    Column(modifier = Modifier.fillMaxSize().padding(12.dp)) {
                        OutlinedTextField(
                            value = role,
                            onValueChange = { role = it; vault.targetRole = it },
                            label = { Text("Target Role") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true
                        )
                        Spacer(Modifier.height(8.dp))
                        OutlinedTextField(
                            value = loc,
                            onValueChange = { loc = it; vault.targetLocation = it },
                            label = { Text("City / Location") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true
                        )
                        Spacer(Modifier.height(8.dp))
                        Button(
                            onClick = {
                                loadingJobs = true
                                statusBanner = null
                                scope.launch {
                                    val skills = vault.cvSkills.split(",").map { it.trim() }.filter { it.isNotEmpty() }
                                    api.discoverJobs(role, loc, skills)
                                        .onSuccess { jobs = it; statusBanner = "Found ${it.size} CV-matched jobs" }
                                        .onFailure { statusBanner = it.message }
                                    loadingJobs = false
                                }
                            },
                            enabled = !loadingJobs,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(if (loadingJobs) "Searching..." else "Find Fresh Jobs")
                        }
                        statusBanner?.let {
                            Spacer(Modifier.height(6.dp))
                            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                        }
                        Spacer(Modifier.height(8.dp))
                        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(jobs) { job ->
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text("${job.title} (${job.matchRating}%)", fontWeight = FontWeight.Bold)
                                        Text("${job.company} · ${job.location} · ${job.sourcePortal}", style = MaterialTheme.typography.bodySmall)
                                        if (job.contactPhone.isNotBlank()) {
                                            TextButton(
                                                onClick = {
                                                    val intent = Intent(Intent.ACTION_DIAL, Uri.parse("tel:${job.contactPhone}"))
                                                    context.startActivity(intent)
                                                },
                                                contentPadding = PaddingValues(0.dp)
                                            ) {
                                                Icon(Icons.Default.Phone, contentDescription = null, modifier = Modifier.size(16.dp))
                                                Spacer(Modifier.width(4.dp))
                                                Text(job.contactPhone)
                                            }
                                        }
                                        if (job.contactEmail.isNotBlank()) {
                                            Text("HR: ${job.contactEmail}", style = MaterialTheme.typography.bodySmall)
                                        }
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            if (job.sourceUrl.isNotBlank()) {
                                                OutlinedButton(onClick = {
                                                    webViewUrl = job.sourceUrl
                                                    selectedTab = 1
                                                }) { Text("Open & Apply") }
                                            }
                                            Button(onClick = {
                                                val saved = job.copy(appliedAt = LocalDate.now().toString())
                                                vault.saveAppliedJob(saved)
                                                appliedJobs = vault.getAppliedJobs()
                                                selectedTab = 2
                                                statusBanner = "Marked ${job.company} as Applied"
                                            }) { Text("Mark Applied") }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                1 -> PortalWebViewScreen(initialUrl = webViewUrl)
                2 -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize().padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        items(appliedJobs) { job ->
                            Card(modifier = Modifier.fillMaxWidth()) {
                                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(job.title, fontWeight = FontWeight.Bold)
                                    Text("${job.company} · Applied ${job.appliedAt}", style = MaterialTheme.typography.bodySmall)
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                        if (job.contactEmail.isNotBlank()) {
                                            Button(onClick = {
                                                scope.launch {
                                                    api.sendFollowUpEmail(job)
                                                        .onSuccess {
                                                            vault.saveAppliedJob(job.copy(emailSent = true))
                                                            appliedJobs = vault.getAppliedJobs()
                                                            statusBanner = it
                                                        }
                                                        .onFailure { statusBanner = it.message }
                                                }
                                            }) {
                                                Text(if (job.emailSent) "Email Sent" else "Send Follow-Up Email")
                                            }
                                        }
                                        if (job.contactPhone.isNotBlank()) {
                                            OutlinedButton(onClick = {
                                                context.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:${job.contactPhone}")))
                                            }) { Text("Call HR") }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                3 -> {
                    var email by remember { mutableStateOf(vault.accountEmail) }
                    var serverUrl by remember { mutableStateOf(vault.backendUrl) }
                    var healthText by remember { mutableStateOf("Not checked") }
                    Column(modifier = Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Account & Backend Sync", fontWeight = FontWeight.Bold)
                        OutlinedTextField(
                            value = email,
                            onValueChange = { email = it; vault.accountEmail = it },
                            label = { Text("Google Account Email") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true
                        )
                        OutlinedTextField(
                            value = serverUrl,
                            onValueChange = { serverUrl = it; vault.backendUrl = it },
                            label = { Text("Backend Server URL") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true
                        )
                        Button(onClick = {
                            scope.launch {
                                api.checkHealth()
                                    .onSuccess { healthText = it }
                                    .onFailure { healthText = "Error: ${it.message}" }
                            }
                        }) { Text("Test Backend Connection") }
                        Text("Status: $healthText", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    }
}
