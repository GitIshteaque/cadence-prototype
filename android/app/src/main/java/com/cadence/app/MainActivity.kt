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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.cadence.app.data.*
import com.cadence.app.ui.PortalWebViewScreen
import kotlinx.coroutines.launch
import java.time.LocalDate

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
                CadenceAppShell(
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
fun CadenceAppShell(
    vault: LocalVault,
    api: CadenceApiClient,
    llm: LlmRouter,
    updater: AppUpdateManager,
    isDark: Boolean,
    onToggleDark: (Boolean) -> Unit
) {
    var selectedTab by remember { mutableIntStateOf(0) }
    var webViewUrl by remember { mutableStateOf("https://www.linkedin.com/jobs/") }
    var statusBanner by remember { mutableStateOf<String?>(null) }
    var updateInfo by remember { mutableStateOf<AppUpdateInfo?>(null) }
    var installingUpdate by remember { mutableStateOf(false) }

    var jobs by remember { mutableStateOf<List<JobLeadItem>>(emptyList()) }
    var appliedJobs by remember { mutableStateOf(vault.getAppliedJobs()) }
    var mapsLeads by remember { mutableStateOf(vault.getMapsLeads()) }
    var logs by remember { mutableStateOf(vault.getLogs()) }
    var loadingJobs by remember { mutableStateOf(false) }

    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    LaunchedEffect(Unit) {
        updater.checkForUpdate().onSuccess { info ->
            if (info.isUpdateAvailable) {
                updateInfo = info
            }
        }
    }

    fun refreshLogs() {
        logs = vault.getLogs()
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text("Cadence Career", fontWeight = FontWeight.SemiBold)
                        Text(
                            if (vault.cloudflareTunnelUrl.isNotBlank()) "Tunnel Ready" else "Local Vault Mode",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                },
                actions = {
                    IconButton(onClick = { onToggleDark(!isDark) }) {
                        Icon(
                            if (isDark) Icons.Default.LightMode else Icons.Default.DarkMode,
                            contentDescription = "Toggle Theme"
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
                    icon = { Icon(Icons.Default.Search, contentDescription = "Jobs") },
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
                    icon = { Icon(Icons.Default.Phone, contentDescription = "Outreach") },
                    label = { Text("Outreach") }
                )
                NavigationBarItem(
                    selected = selectedTab == 3,
                    onClick = { refreshLogs(); selectedTab = 3 },
                    icon = { Icon(Icons.Default.ListAlt, contentDescription = "Logs") },
                    label = { Text("Logs") }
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
        Box(modifier = Modifier.padding(padding).fillMaxSize()) {
            Column(modifier = Modifier.fillMaxSize()) {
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
                                Text(
                                    "Update v${info.versionName} Available",
                                    fontWeight = FontWeight.SemiBold,
                                    style = MaterialTheme.typography.labelMedium
                                )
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
                                            .onFailure { err ->
                                                Toast.makeText(context, err.message, Toast.LENGTH_LONG).show()
                                            }
                                        installingUpdate = false
                                    }
                                }
                            ) {
                                Text(if (installingUpdate) "Downloading..." else "Install Update")
                            }
                        }
                    }
                }
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            when (selectedTab) {
                // TAB 0: FIND JOBS
                0 -> {
                    var role by remember { mutableStateOf(vault.targetRole) }
                    var loc by remember { mutableStateOf(vault.targetLocation) }
                    Column(modifier = Modifier.fillMaxSize().padding(12.dp)) {
                        OutlinedTextField(
                            value = role,
                            onValueChange = { role = it; vault.targetRole = it },
                            label = { Text("Target Role (Entry-Level)") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true
                        )
                        Spacer(Modifier.height(8.dp))
                        OutlinedTextField(
                            value = loc,
                            onValueChange = { loc = it; vault.targetLocation = it },
                            label = { Text("City / Hub") },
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
                                    api.discoverJobs(LocalVault.sanitizeEntryRole(role), loc, skills)
                                        .onSuccess {
                                            jobs = it
                                            statusBanner = "Found ${it.size} CV-matched jobs"
                                            vault.appendLog("Portal", "OK", "Discovered ${it.size} jobs for $loc")
                                        }
                                        .onFailure {
                                            statusBanner = it.message
                                            vault.appendLog("Portal", "ERR", "Discovery error: ${it.message}")
                                        }
                                    loadingJobs = false
                                    refreshLogs()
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
                            items(jobs, key = { it.id }) { job ->
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Column(modifier = Modifier.padding(12.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Checkbox(
                                                checked = job.selectedForApply,
                                                onCheckedChange = { checked ->
                                                    jobs = jobs.map { if (it.id == job.id) it.copy(selectedForApply = checked) else it }
                                                }
                                            )
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(job.title, fontWeight = FontWeight.SemiBold)
                                                Text("${job.company} · ${job.location}", style = MaterialTheme.typography.bodySmall)
                                            }
                                        }
                                        Spacer(Modifier.height(6.dp))
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            OutlinedButton(onClick = {
                                                if (job.sourceUrl.isNotBlank()) {
                                                    webViewUrl = job.sourceUrl
                                                    selectedTab = 1
                                                }
                                            }) { Text("Open & Apply") }

                                            Button(onClick = {
                                                val saved = job.copy(appliedAt = LocalDate.now().toString())
                                                vault.saveAppliedJob(saved)
                                                appliedJobs = vault.getAppliedJobs()
                                                vault.appendLog("Portal", "OK", "Marked applied: ${job.company}")
                                                Toast.makeText(context, "Saved to Applied", Toast.LENGTH_SHORT).show()
                                            }) { Text("Mark Applied") }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // TAB 1: PERSISTENT PORTALS (SINGLE RECYCLED WEBVIEW)
                1 -> PortalWebViewScreen(
                    initialUrl = webViewUrl,
                    vault = vault,
                    onFreeRam = { refreshLogs() }
                )

                // TAB 2: OUTREACH (GOOGLE MAPS EXCEL GRID + PORTAL QUEUE)
                2 -> {
                    var outreachMode by remember { mutableIntStateOf(0) } // 0 = Maps Manual Grid, 1 = Portal Applied
                    var newCompany by remember { mutableStateOf("") }
                    var newZone by remember { mutableStateOf("Salt Lake Sector V") }
                    var newPhone by remember { mutableStateOf("") }
                    var newEmail by remember { mutableStateOf("") }
                    var showAddForm by remember { mutableStateOf(false) }

                    Column(modifier = Modifier.fillMaxSize().padding(12.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilterChip(
                                selected = outreachMode == 0,
                                onClick = { outreachMode = 0 },
                                label = { Text("Maps Call & WhatsApp (${mapsLeads.size})") }
                            )
                            FilterChip(
                                selected = outreachMode == 1,
                                onClick = { outreachMode = 1 },
                                label = { Text("Portal Applied (${appliedJobs.size})") }
                            )
                        }
                        Spacer(Modifier.height(8.dp))

                        if (outreachMode == 0) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                val doneCount = mapsLeads.count { it.isDone }
                                Text("Progress: $doneCount/${mapsLeads.size} ticked ✓", style = MaterialTheme.typography.labelMedium)
                                OutlinedButton(onClick = { showAddForm = !showAddForm }) {
                                    Text(if (showAddForm) "Close" else "+ Add Office")
                                }
                            }

                            if (showAddForm) {
                                Card(modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
                                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        OutlinedTextField(value = newCompany, onValueChange = { newCompany = it }, label = { Text("Company Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                                        OutlinedTextField(value = newZone, onValueChange = { newZone = it }, label = { Text("Kolkata Hub / Zone") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                                        OutlinedTextField(value = newPhone, onValueChange = { newPhone = it }, label = { Text("Phone / WhatsApp") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                                        OutlinedTextField(value = newEmail, onValueChange = { newEmail = it }, label = { Text("HR Email (Optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                                        Button(
                                            onClick = {
                                                if (newCompany.isNotBlank()) {
                                                    val lead = MapsOfficeLead(
                                                        id = "${System.currentTimeMillis()}",
                                                        zoneLabel = newZone,
                                                        company = newCompany.trim(),
                                                        address = newZone,
                                                        website = "",
                                                        phone = newPhone.trim(),
                                                        hrEmail = newEmail.trim()
                                                    )
                                                    vault.upsertMapsLead(lead)
                                                    mapsLeads = vault.getMapsLeads()
                                                    newCompany = ""; newPhone = ""; newEmail = ""; showAddForm = false
                                                }
                                            },
                                            modifier = Modifier.fillMaxWidth()
                                        ) { Text("Save to Outreach Grid") }
                                    }
                                }
                            }

                            Spacer(Modifier.height(6.dp))
                            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(mapsLeads, key = { it.id }) { lead ->
                                    Card(modifier = Modifier.fillMaxWidth()) {
                                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Row(verticalAlignment = Alignment.CenterVertically) {
                                                Checkbox(
                                                    checked = lead.isDone,
                                                    onCheckedChange = { checked ->
                                                        vault.upsertMapsLead(lead.copy(isDone = checked))
                                                        mapsLeads = vault.getMapsLeads()
                                                    }
                                                )
                                                Column(modifier = Modifier.weight(1f)) {
                                                    Text(lead.company, fontWeight = FontWeight.SemiBold)
                                                    Text("${lead.zoneLabel} · ${lead.phone.ifBlank { "No phone" }}", style = MaterialTheme.typography.bodySmall)
                                                }
                                                IconButton(onClick = {
                                                    vault.deleteMapsLead(lead.id)
                                                    mapsLeads = vault.getMapsLeads()
                                                }) {
                                                    Icon(Icons.Default.Delete, contentDescription = "Delete")
                                                }
                                            }

                                            Row(
                                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                                            ) {
                                                if (lead.phone.isNotBlank()) {
                                                    Button(onClick = {
                                                        OutreachHelper.openDialer(context, lead.phone)
                                                        vault.upsertMapsLead(lead.copy(isDone = true, callStatus = "Called"))
                                                        mapsLeads = vault.getMapsLeads()
                                                    }) { Text("Call") }

                                                    OutlinedButton(onClick = {
                                                        OutreachHelper.shareToWhatsAppWithCv(context, vault, lead)
                                                        vault.upsertMapsLead(lead.copy(isDone = true, callStatus = "WhatsApp Sent"))
                                                        mapsLeads = vault.getMapsLeads()
                                                        refreshLogs()
                                                    }) { Text("WhatsApp + CV") }
                                                }

                                                OutlinedButton(onClick = {
                                                    scope.launch {
                                                        val prep = llm.generateCallPrep(lead)
                                                        vault.upsertMapsLead(
                                                            lead.copy(callIntro = prep.callIntro, directAsk = prep.directAsk)
                                                        )
                                                        mapsLeads = vault.getMapsLeads()
                                                        refreshLogs()
                                                    }
                                                }) { Text("Call Prep") }
                                            }

                                            if (lead.callIntro.isNotBlank()) {
                                                Surface(
                                                    color = MaterialTheme.colorScheme.surfaceVariant,
                                                    shape = MaterialTheme.shapes.small,
                                                    modifier = Modifier.fillMaxWidth()
                                                ) {
                                                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                                        Text("1. CALL INTRO", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                                                        Text(lead.callIntro, style = MaterialTheme.typography.bodySmall)
                                                        Text("2. DIRECT ASK", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                                                        Text(lead.directAsk, style = MaterialTheme.typography.bodySmall)
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        } else {
                            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(appliedJobs, key = { it.id }) { job ->
                                    Card(modifier = Modifier.fillMaxWidth()) {
                                        Column(modifier = Modifier.padding(12.dp)) {
                                            Text(job.title, fontWeight = FontWeight.SemiBold)
                                            Text("${job.company} · Applied ${job.appliedAt}", style = MaterialTheme.typography.bodySmall)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // TAB 3: LOGS & BATTERY/RAM MAINTENANCE
                3 -> {
                    val (batteryPct, powerSaver) = OutreachHelper.getBatteryInfo(context)
                    val runtime = Runtime.getRuntime()
                    val usedMb = (runtime.totalMemory() - runtime.freeMemory()) / (1024 * 1024)

                    Column(modifier = Modifier.fillMaxSize().padding(12.dp)) {
                        Card(modifier = Modifier.fillMaxWidth()) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text("System Health & Battery Guard", fontWeight = FontWeight.SemiBold)
                                Text(
                                    "RAM Used: ${usedMb} MB · Battery: ${batteryPct}% ${if (powerSaver) "(Power Saver ON)" else ""}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedButton(onClick = {
                                        System.gc()
                                        vault.appendLog("System", "OK", "Triggered GC & cache trim")
                                        refreshLogs()
                                    }) { Text("Free RAM") }
                                    OutlinedButton(onClick = {
                                        vault.clearLogs()
                                        refreshLogs()
                                    }) { Text("Clear Logs") }
                                }
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                        LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            items(logs) { log ->
                                Text(
                                    "[${log.timestamp}] ${log.category} (${log.level}): ${log.message}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                        }
                    }
                }

                // TAB 4: SETTINGS (CLOUDFLARE TUNNEL, FALLBACK, PROFILE & BATTERY GUARD)
                4 -> {
                    var cfUrl by remember { mutableStateOf(vault.cloudflareTunnelUrl) }
                    var freeKey by remember { mutableStateOf(vault.freeLlmApiKey) }
                    var orKey by remember { mutableStateOf(vault.openRouterApiKey) }
                    var name by remember { mutableStateOf(vault.candidateName) }
                    var email by remember { mutableStateOf(vault.accountEmail) }
                    var phone by remember { mutableStateOf(vault.candidatePhone) }
                    var skills by remember { mutableStateOf(vault.cvSkills) }
                    var rawCv by remember { mutableStateOf(vault.rawCvText) }
                    var blockImgs by remember { mutableStateOf(vault.blockWebViewImages) }
                    var tunnelStatus by remember { mutableStateOf<String?>(null) }

                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text("Cloudflare Tunnel & Laptop FreeLLMAPI", fontWeight = FontWeight.SemiBold)
                        OutlinedTextField(
                            value = cfUrl,
                            onValueChange = { cfUrl = it; vault.cloudflareTunnelUrl = it },
                            label = { Text("Cloudflare Tunnel URL (https://...trycloudflare.com)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedTextField(
                            value = freeKey,
                            onValueChange = { freeKey = it; vault.freeLlmApiKey = it },
                            label = { Text("FreeLLMAPI Key") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Button(
                            onClick = {
                                scope.launch {
                                    tunnelStatus = "Testing..."
                                    llm.testCloudflareTunnel()
                                        .onSuccess { tunnelStatus = it }
                                        .onFailure { tunnelStatus = "Failed: ${it.message}" }
                                    refreshLogs()
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) { Text("Test Cloudflare Tunnel Connection") }
                        tunnelStatus?.let { Text(it, style = MaterialTheme.typography.bodySmall) }

                        OutlinedTextField(
                            value = orKey,
                            onValueChange = { orKey = it; vault.openRouterApiKey = it },
                            label = { Text("OpenRouter Fallback Key (Optional)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )

                        HorizontalDivider(Modifier.padding(vertical = 4.dp))
                        Text("Candidate Profile & Master CV", fontWeight = FontWeight.SemiBold)
                        OutlinedTextField(value = name, onValueChange = { name = it; vault.candidateName = it }, label = { Text("Full Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                        OutlinedTextField(value = email, onValueChange = { email = it; vault.accountEmail = it }, label = { Text("Google Account Email") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                        OutlinedTextField(value = phone, onValueChange = { phone = it; vault.candidatePhone = it }, label = { Text("Phone Number") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                        OutlinedTextField(value = skills, onValueChange = { skills = it; vault.cvSkills = it }, label = { Text("Key Skills (comma separated)") }, modifier = Modifier.fillMaxWidth())
                        OutlinedTextField(value = rawCv, onValueChange = { rawCv = it; vault.rawCvText = it }, label = { Text("Master CV Text (used for PDF CV)") }, minLines = 4, modifier = Modifier.fillMaxWidth())

                        HorizontalDivider(Modifier.padding(vertical = 4.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Block WebView Images (Saves 60% RAM & Data)")
                            Switch(checked = blockImgs, onCheckedChange = { blockImgs = it; vault.blockWebViewImages = it })
                        }

                        HorizontalDivider(Modifier.padding(vertical = 4.dp))
                        var updateCheckMsg by remember { mutableStateOf("Current version: v${BuildConfig.VERSION_NAME}") }
                        Text("App Updates (Auto-Check)", fontWeight = FontWeight.SemiBold)
                        Text(updateCheckMsg, style = MaterialTheme.typography.bodySmall)
                        OutlinedButton(
                            onClick = {
                                scope.launch {
                                    updateCheckMsg = "Checking..."
                                    updater.checkForUpdate()
                                        .onSuccess { info ->
                                            if (info.isUpdateAvailable) {
                                                updateInfo = info
                                                updateCheckMsg = "New version v${info.versionName} ready above!"
                                            } else {
                                                updateCheckMsg = "You are on the latest version (v${BuildConfig.VERSION_NAME})"
                                            }
                                        }
                                        .onFailure { err -> updateCheckMsg = "Update check failed: ${err.message}" }
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) { Text("Check for Updates") }
                    }
                }
            }
            }
            }
        }
    }
}
