package com.cadence.app

import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.cadence.app.data.*
import com.cadence.app.ui.PortalWebViewScreen
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val vault = LocalVault(applicationContext)
        val api = CadenceApiClient(vault)
        val llm = LlmRouter(vault)
        val updater = AppUpdateManager(vault)

        setContent {
            var isDark by remember { mutableStateOf(vault.darkMode) }
            MaterialTheme(
                colorScheme = if (isDark) darkColorScheme() else lightColorScheme()
            ) {
                CadenceCompanionApp(
                    vault = vault,
                    api = api,
                    llm = llm,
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CadenceCompanionApp(
    vault: LocalVault,
    api: CadenceApiClient,
    llm: LlmRouter,
    updater: AppUpdateManager,
    isDark: Boolean,
    onToggleDark: (Boolean) -> Unit
) {
    var selectedTab by remember { mutableIntStateOf(0) } // 0=Home, 1=Calls, 2=Due, 3=Queue, 4=Settings
    var showPortalWebView by remember { mutableStateOf(false) }
    var portalWebUrl by remember { mutableStateOf("https://www.linkedin.com/jobs/") }

    var mapsLeads by remember { mutableStateOf(vault.getMapsLeads()) }
    var appliedJobs by remember { mutableStateOf(vault.getAppliedJobs()) }
    var serverLogs by remember { mutableStateOf(vault.getLogs()) }
    var syncing by remember { mutableStateOf(false) }
    var syncStatus by remember { mutableStateOf("Tap Sync to fetch live data") }

    var updateInfo by remember { mutableStateOf<AppUpdateInfo?>(null) }
    var installingUpdate by remember { mutableStateOf(false) }

    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current

    fun syncFromBackend() {
        scope.launch {
            syncing = true
            api.fetchMapsOffices()
                .onSuccess {
                    mapsLeads = it
                    syncStatus = "Synced ${it.size} offices for ${vault.accountEmail.ifBlank { "account" }}"
                }
                .onFailure { syncStatus = "Offline/Sync: ${it.message}" }
            api.fetchBackendLogs(20).onSuccess { serverLogs = it }
            syncing = false
        }
    }

    LaunchedEffect(Unit) {
        syncFromBackend()
        updater.checkForUpdate().onSuccess { info ->
            if (info.isUpdateAvailable) updateInfo = info
        }
    }

    if (showPortalWebView) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text("Persistent Portal Login") },
                    navigationIcon = {
                        IconButton(onClick = { showPortalWebView = false }) {
                            Icon(Icons.Default.ArrowBack, contentDescription = "Back")
                        }
                    }
                )
            }
        ) { pad ->
            Box(Modifier.padding(pad).fillMaxSize()) {
                PortalWebViewScreen(initialUrl = portalWebUrl, vault = vault)
            }
        }
        return
    }

    val callsDoneCount = mapsLeads.count { it.isDone }
    val readyToCallCount = mapsLeads.count { it.callStatus == "Ready to Call" && !it.isDone }
    val dailyMinTarget = 2
    val dailyMet = callsDoneCount >= dailyMinTarget

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text("Cadence Companion", fontWeight = FontWeight.SemiBold)
                        Text(
                            "${vault.accountEmail.ifBlank { "Set Google Email in Settings" }} · v${BuildConfig.VERSION_NAME}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                },
                actions = {
                    IconButton(onClick = { syncFromBackend() }, enabled = !syncing) {
                        Icon(Icons.Default.Refresh, contentDescription = "Sync Live Data")
                    }
                    IconButton(onClick = { onToggleDark(!isDark) }) {
                        Icon(
                            if (isDark) Icons.Default.LightMode else Icons.Default.DarkMode,
                            contentDescription = "Theme"
                        )
                    }
                }
            )
        },
        bottomBar = {
            NavigationBar {
                NavigationBarItem(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    icon = { Icon(Icons.Default.Home, contentDescription = "Home") },
                    label = { Text("Home") }
                )
                NavigationBarItem(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    icon = { Icon(Icons.Default.Phone, contentDescription = "Calls") },
                    label = { Text("Calls") }
                )
                NavigationBarItem(
                    selected = selectedTab == 2,
                    onClick = { selectedTab = 2 },
                    icon = { Icon(Icons.Default.Mail, contentDescription = "Due") },
                    label = { Text("Due") }
                )
                NavigationBarItem(
                    selected = selectedTab == 3,
                    onClick = { selectedTab = 3 },
                    icon = { Icon(Icons.Default.List, contentDescription = "Queue") },
                    label = { Text("Queue") }
                )
                NavigationBarItem(
                    selected = selectedTab == 4,
                    onClick = { selectedTab = 4 },
                    icon = { Icon(Icons.Default.Settings, contentDescription = "Settings") },
                    label = { Text("Settings") }
                )
            }
        }
    ) { padding ->
        Column(modifier = Modifier.padding(padding).fillMaxSize()) {
            // Auto-Update Banner
            updateInfo?.takeIf { it.isUpdateAvailable }?.let { info ->
                Surface(color = MaterialTheme.colorScheme.primaryContainer, modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Update v${info.versionName} Available", fontWeight = FontWeight.SemiBold)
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
                        ) { Text(if (installingUpdate) "Downloading..." else "Install") }
                    }
                }
            }

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                when (selectedTab) {
                    // TAB 0: OVERVIEW DASHBOARD
                    0 -> Column(
                        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Card(modifier = Modifier.fillMaxWidth()) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text("Daily Outreach (Min 2 Calls)", fontWeight = FontWeight.SemiBold)
                                    AssistChip(
                                        onClick = { selectedTab = 1 },
                                        label = {
                                            Text(if (dailyMet) "Target Met ✓" else "${callsDoneCount}/$dailyMinTarget Min")
                                        }
                                    )
                                }
                                Text(
                                    "$callsDoneCount of ${mapsLeads.size} Kolkata offices contacted",
                                    style = MaterialTheme.typography.bodySmall
                                )
                                LinearProgressIndicator(
                                    progress = { if (mapsLeads.isEmpty()) 0f else callsDoneCount.toFloat() / mapsLeads.size },
                                    modifier = Modifier.fillMaxWidth()
                                )
                                Text(syncStatus, style = MaterialTheme.typography.labelSmall)
                            }
                        }

                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Card(onClick = { selectedTab = 1 }, modifier = Modifier.weight(1f)) {
                                Column(modifier = Modifier.padding(12.dp)) {
                                    Text("READY TO CALL", style = MaterialTheme.typography.labelSmall)
                                    Text("$readyToCallCount", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                                    Text("Open dialer →", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                                }
                            }
                            Card(onClick = { selectedTab = 2 }, modifier = Modifier.weight(1f)) {
                                Column(modifier = Modifier.padding(12.dp)) {
                                    Text("APPLIED / DUE", style = MaterialTheme.typography.labelSmall)
                                    Text("${appliedJobs.size}", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                                    Text("Follow-ups →", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                                }
                            }
                        }

                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Card(onClick = { selectedTab = 3 }, modifier = Modifier.weight(1f)) {
                                Column(modifier = Modifier.padding(12.dp)) {
                                    Text("PORTAL QUEUE", style = MaterialTheme.typography.labelSmall)
                                    Text("Live", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                                    Text("Browse & Login →", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                                }
                            }
                            Card(onClick = { selectedTab = 4 }, modifier = Modifier.weight(1f)) {
                                Column(modifier = Modifier.padding(12.dp)) {
                                    Text("SERVER LOGS", style = MaterialTheme.typography.labelSmall)
                                    Text("${serverLogs.size}", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                                    Text("View logs & keys →", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                                }
                            }
                        }
                    }

                    // TAB 1: CALLS & WHATSAPP (GOOGLE MAPS)
                    1 -> {
                        var searchQuery by remember { mutableStateOf("") }
                        var statusFilter by remember { mutableStateOf("All") }
                        var openPrepIds by remember { mutableStateOf(setOf<String>()) }

                        val filtered = mapsLeads.filter { row ->
                            val matchStatus = when (statusFilter) {
                                "All" -> true
                                "Done ✓" -> row.isDone
                                else -> row.callStatus == statusFilter
                            }
                            val q = searchQuery.trim().lowercase()
                            val matchSearch = q.isEmpty() ||
                                row.company.lowercase().contains(q) ||
                                row.zoneLabel.lowercase().contains(q) ||
                                row.phone.lowercase().contains(q)
                            matchStatus && matchSearch
                        }

                        Column(modifier = Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = searchQuery,
                                onValueChange = { searchQuery = it },
                                placeholder = { Text("Search company, zone, phone...") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )

                            Row(
                                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                listOf("All", "Ready to Call", "Called — No Answer", "Called — Follow Up", "Email Sent", "Done ✓").forEach { st ->
                                    FilterChip(
                                        selected = statusFilter == st,
                                        onClick = { statusFilter = st },
                                        label = { Text(st.removePrefix("Called — ")) }
                                    )
                                }
                            }

                            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(filtered, key = { it.id }) { lead ->
                                    val isPrepOpen = openPrepIds.contains(lead.id) && lead.callIntro.isNotBlank()
                                    Card(modifier = Modifier.fillMaxWidth()) {
                                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Row(verticalAlignment = Alignment.CenterVertically) {
                                                Checkbox(
                                                    checked = lead.isDone,
                                                    onCheckedChange = { checked ->
                                                        val updated = lead.copy(isDone = checked)
                                                        vault.upsertMapsLead(updated)
                                                        mapsLeads = vault.getMapsLeads()
                                                        scope.launch { api.updateMapsOutreach(lead.id, isDone = checked) }
                                                    }
                                                )
                                                Column(modifier = Modifier.weight(1f)) {
                                                    Text(lead.company, fontWeight = FontWeight.SemiBold)
                                                    Text("${lead.zoneLabel} · ${lead.callStatus}", style = MaterialTheme.typography.bodySmall)
                                                    if (lead.phone.isNotBlank()) {
                                                        Text(lead.phone, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                                                    }
                                                }
                                            }

                                            Row(
                                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                                            ) {
                                                if (lead.phone.isNotBlank()) {
                                                    Button(onClick = {
                                                        OutreachHelper.openDialer(context, lead.phone)
                                                        vault.upsertMapsLead(lead.copy(isDone = true, callStatus = "Called — Follow Up"))
                                                        mapsLeads = vault.getMapsLeads()
                                                        scope.launch { api.updateMapsOutreach(lead.id, callStatus = "Called — Follow Up", isDone = true) }
                                                    }) { Text("Call") }

                                                    OutlinedButton(onClick = {
                                                        OutreachHelper.shareToWhatsAppWithCv(context, vault, lead)
                                                        vault.upsertMapsLead(lead.copy(isDone = true))
                                                        mapsLeads = vault.getMapsLeads()
                                                        scope.launch { api.updateMapsOutreach(lead.id, isDone = true) }
                                                    }) { Text("WhatsApp + CV") }
                                                }

                                                OutlinedButton(onClick = {
                                                    if (lead.callIntro.isNotBlank()) {
                                                        openPrepIds = if (isPrepOpen) openPrepIds - lead.id else openPrepIds + lead.id
                                                    } else {
                                                        scope.launch {
                                                            val prep = api.fetchCallPrep(lead).getOrElse { llm.generateCallPrep(lead) }
                                                            vault.upsertMapsLead(lead.copy(callIntro = prep.callIntro, directAsk = prep.directAsk))
                                                            mapsLeads = vault.getMapsLeads()
                                                            openPrepIds = openPrepIds + lead.id
                                                        }
                                                    }
                                                }) { Text(if (isPrepOpen) "Hide Prep" else "Call Prep") }
                                            }

                                            if (isPrepOpen) {
                                                Surface(
                                                    color = MaterialTheme.colorScheme.surfaceVariant,
                                                    shape = MaterialTheme.shapes.small,
                                                    modifier = Modifier.fillMaxWidth()
                                                ) {
                                                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                                        Row(
                                                            modifier = Modifier.fillMaxWidth(),
                                                            horizontalArrangement = Arrangement.SpaceBetween,
                                                            verticalAlignment = Alignment.CenterVertically
                                                        ) {
                                                            Text("1. CALL INTRO", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                                                            TextButton(onClick = {
                                                                clipboard.setText(AnnotatedString(lead.callIntro))
                                                                Toast.makeText(context, "Intro copied", Toast.LENGTH_SHORT).show()
                                                            }) { Text("Copy") }
                                                        }
                                                        Text(lead.callIntro, style = MaterialTheme.typography.bodySmall)
                                                        Row(
                                                            modifier = Modifier.fillMaxWidth(),
                                                            horizontalArrangement = Arrangement.SpaceBetween,
                                                            verticalAlignment = Alignment.CenterVertically
                                                        ) {
                                                            Text("2. DIRECT ASK", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                                                            TextButton(onClick = {
                                                                clipboard.setText(AnnotatedString(lead.directAsk))
                                                                Toast.makeText(context, "Ask copied", Toast.LENGTH_SHORT).show()
                                                            }) { Text("Copy") }
                                                        }
                                                        Text(lead.directAsk, style = MaterialTheme.typography.bodySmall)
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // TAB 2: DUE / FOLLOW-UPS (PORTAL-WISE DISTRIBUTION)
                    2 -> {
                        var portalFilter by remember { mutableStateOf("All") }
                        val portals = listOf("All") + appliedJobs.map { it.sourcePortal.ifBlank { "Other" } }.distinct()
                        val filteredApplied = if (portalFilter == "All") appliedJobs else appliedJobs.filter {
                            it.sourcePortal.ifBlank { "Other" } == portalFilter
                        }

                        Column(modifier = Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                portals.forEach { p ->
                                    val count = if (p == "All") appliedJobs.size else appliedJobs.count { it.sourcePortal.ifBlank { "Other" } == p }
                                    FilterChip(
                                        selected = portalFilter == p,
                                        onClick = { portalFilter = p },
                                        label = { Text("$p ($count)") }
                                    )
                                }
                            }

                            if (filteredApplied.isEmpty()) {
                                Text("No applied jobs in this portal filter yet.", style = MaterialTheme.typography.bodySmall)
                            } else {
                                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    items(filteredApplied, key = { it.id }) { job ->
                                        Card(modifier = Modifier.fillMaxWidth()) {
                                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                                Text(job.title, fontWeight = FontWeight.SemiBold)
                                                Text("${job.company} · ${job.sourcePortal} · ${job.appliedAt}", style = MaterialTheme.typography.bodySmall)
                                                if (job.contactEmail.isNotBlank()) {
                                                    Button(onClick = {
                                                        scope.launch {
                                                            api.sendFollowUpEmail(job)
                                                                .onSuccess { Toast.makeText(context, it, Toast.LENGTH_SHORT).show() }
                                                                .onFailure { Toast.makeText(context, it.message, Toast.LENGTH_LONG).show() }
                                                        }
                                                    }) { Text("Send Follow-Up Email") }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // TAB 3: QUEUE & PORTALS (PORTAL-WISE DISTRIBUTION + PERSISTENT WEBVIEW)
                    3 -> {
                        var role by remember { mutableStateOf(vault.targetRole) }
                        var loc by remember { mutableStateOf(vault.targetLocation) }
                        var discovered by remember { mutableStateOf<List<JobLeadItem>>(emptyList()) }
                        var portalFilter by remember { mutableStateOf("All") }
                        var loading by remember { mutableStateOf(false) }

                        val portals = listOf("All") + discovered.map { it.sourcePortal.ifBlank { "Other" } }.distinct()
                        val visibleDiscovered = if (portalFilter == "All") discovered else discovered.filter {
                            it.sourcePortal.ifBlank { "Other" } == portalFilter
                        }

                        Column(modifier = Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                Button(
                                    onClick = {
                                        loading = true
                                        scope.launch {
                                            val skills = vault.cvSkills.split(",").map { it.trim() }.filter { it.isNotEmpty() }
                                            api.discoverJobs(LocalVault.sanitizeEntryRole(role), loc, skills)
                                                .onSuccess { discovered = it }
                                                .onFailure { Toast.makeText(context, it.message, Toast.LENGTH_LONG).show() }
                                            loading = false
                                        }
                                    },
                                    enabled = !loading,
                                    modifier = Modifier.weight(1f)
                                ) { Text(if (loading) "Syncing..." else "Sync Portal Jobs") }

                                OutlinedButton(
                                    onClick = { showPortalWebView = true },
                                    modifier = Modifier.weight(1f)
                                ) { Text("Portal Logins") }
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                portals.forEach { p ->
                                    val count = if (p == "All") discovered.size else discovered.count { it.sourcePortal.ifBlank { "Other" } == p }
                                    FilterChip(
                                        selected = portalFilter == p,
                                        onClick = { portalFilter = p },
                                        label = { Text("$p ($count)") }
                                    )
                                }
                            }

                            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(visibleDiscovered, key = { it.id }) { job ->
                                    Card(modifier = Modifier.fillMaxWidth()) {
                                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Text(job.title, fontWeight = FontWeight.SemiBold)
                                            Text("${job.company} · ${job.sourcePortal} · ${job.location}", style = MaterialTheme.typography.bodySmall)
                                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                if (job.sourceUrl.isNotBlank()) {
                                                    OutlinedButton(onClick = {
                                                        portalWebUrl = job.sourceUrl
                                                        showPortalWebView = true
                                                    }) { Text("Open Portal") }
                                                }
                                                Button(onClick = {
                                                    vault.saveAppliedJob(job.copy(appliedAt = java.time.LocalDate.now().toString()))
                                                    appliedJobs = vault.getAppliedJobs()
                                                    Toast.makeText(context, "Moved to Due / Applied", Toast.LENGTH_SHORT).show()
                                                }) { Text("Mark Applied") }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // TAB 4: SETTINGS, GOOGLE ACCOUNT SYNC, GEMINI API & BACKEND SERVER LOGS
                    4 -> {
                        var email by remember { mutableStateOf(vault.accountEmail) }
                        var name by remember { mutableStateOf(vault.candidateName) }
                        var phone by remember { mutableStateOf(vault.candidatePhone) }
                        var backend by remember { mutableStateOf(vault.backendUrl) }
                        var geminiKey by remember { mutableStateOf(vault.geminiApiKey) }
                        var skills by remember { mutableStateOf(vault.cvSkills) }
                        var rawCv by remember { mutableStateOf(vault.rawCvText) }
                        var healthMsg by remember { mutableStateOf("Tap Test Backend to verify Google Account + Gemini sync") }
                        var updateMsg by remember { mutableStateOf("Installed: v${BuildConfig.VERSION_NAME}") }

                        Column(
                            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text("Google Account & Backend Sync", fontWeight = FontWeight.SemiBold)
                            OutlinedTextField(value = email, onValueChange = { email = it; vault.accountEmail = it }, label = { Text("Google Account Email") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            OutlinedTextField(value = backend, onValueChange = { backend = it; vault.backendUrl = it }, label = { Text("Backend Server URL") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            OutlinedTextField(value = geminiKey, onValueChange = { geminiKey = it; vault.geminiApiKey = it }, label = { Text("Google Gemini API Key (Optional direct fallback)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            Button(
                                onClick = {
                                    scope.launch {
                                        healthMsg = "Testing..."
                                        api.checkHealth()
                                            .onSuccess { healthMsg = it; syncFromBackend() }
                                            .onFailure { healthMsg = "Error: ${it.message}" }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Save & Sync Google Account") }
                            Text(healthMsg, style = MaterialTheme.typography.bodySmall)

                            HorizontalDivider(Modifier.padding(vertical = 4.dp))
                            Text("Candidate Profile & CV", fontWeight = FontWeight.SemiBold)
                            OutlinedTextField(value = name, onValueChange = { name = it; vault.candidateName = it }, label = { Text("Full Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            OutlinedTextField(value = phone, onValueChange = { phone = it; vault.candidatePhone = it }, label = { Text("Phone Number") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            OutlinedTextField(value = skills, onValueChange = { skills = it; vault.cvSkills = it }, label = { Text("Key Skills") }, modifier = Modifier.fillMaxWidth())
                            OutlinedTextField(value = rawCv, onValueChange = { rawCv = it; vault.rawCvText = it }, label = { Text("Master CV Text") }, minLines = 3, modifier = Modifier.fillMaxWidth())

                            HorizontalDivider(Modifier.padding(vertical = 4.dp))
                            Text("Backend Server Logs (${serverLogs.size})", fontWeight = FontWeight.SemiBold)
                            serverLogs.take(8).forEach { log ->
                                Text(
                                    "[${log.level}] ${log.category}: ${log.message}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }

                            HorizontalDivider(Modifier.padding(vertical = 4.dp))
                            Text(updateMsg, style = MaterialTheme.typography.bodySmall)
                            OutlinedButton(
                                onClick = {
                                    scope.launch {
                                        updateMsg = "Checking..."
                                        updater.checkForUpdate()
                                            .onSuccess { info ->
                                                if (info.isUpdateAvailable) {
                                                    updateInfo = info
                                                    updateMsg = "Update v${info.versionName} ready at top!"
                                                } else {
                                                    updateMsg = "Up to date (v${BuildConfig.VERSION_NAME})"
                                                }
                                            }
                                            .onFailure { updateMsg = "Check failed: ${it.message}" }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Check for APK Updates") }
                        }
                    }
                }
            }
        }
    }
}
