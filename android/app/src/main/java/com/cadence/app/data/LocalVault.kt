package com.cadence.app.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class JobLeadItem(
    val id: String,
    val title: String,
    val company: String,
    val location: String,
    val workMode: String,
    val sourcePortal: String,
    val sourceUrl: String,
    val contactEmail: String,
    val contactPhone: String,
    val summary: String,
    val matchRating: Int,
    val selectedForApply: Boolean = true,
    val appliedAt: String = "",
    val emailSent: Boolean = false
)

data class MapsOfficeLead(
    val id: String,
    val zoneLabel: String,
    val company: String,
    val address: String,
    val website: String,
    val phone: String,
    val hrEmail: String,
    val rating: Double = 0.0,
    val callStatus: String = "Ready to Call",
    val isDone: Boolean = false,
    val callIntro: String = "",
    val directAsk: String = ""
)

data class AppLogEntry(
    val timestamp: String,
    val category: String, // "LLM", "Portal", "Outreach", "System"
    val level: String,    // "INFO", "OK", "WARN", "ERR"
    val message: String
)

class LocalVault(context: Context) {
    private val prefs: SharedPreferences = run {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "cadence_secure_vault",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    // --- Google Account & Identity ---
    var accountEmail: String
        get() = prefs.getString("account_email", "") ?: ""
        set(value) = prefs.edit().putString("account_email", value.trim()).apply()

    var candidateName: String
        get() = prefs.getString("candidate_name", "Candidate") ?: "Candidate"
        set(value) = prefs.edit().putString("candidate_name", value.trim()).apply()

    var candidatePhone: String
        get() = prefs.getString("candidate_phone", "") ?: ""
        set(value) = prefs.edit().putString("candidate_phone", value.trim()).apply()

    var targetRole: String
        get() = prefs.getString("target_role", "Customer Support Executive") ?: "Customer Support Executive"
        set(value) = prefs.edit().putString("target_role", sanitizeEntryRole(value)).apply()

    var targetLocation: String
        get() = prefs.getString("target_location", "Kolkata, India") ?: "Kolkata, India"
        set(value) = prefs.edit().putString("target_location", value.trim()).apply()

    var cvSkills: String
        get() = prefs.getString("cv_skills", "Customer Support, CRM, Communication, Excel")
            ?: "Customer Support, CRM, Communication, Excel"
        set(value) = prefs.edit().putString("cv_skills", value.trim()).apply()

    var rawCvText: String
        get() = prefs.getString("raw_cv_text", "") ?: ""
        set(value) = prefs.edit().putString("raw_cv_text", value).apply()

    // --- Cloudflare Tunnel + FreeLLMAPI + Fallback LLM ---
    var cloudflareTunnelUrl: String
        get() = prefs.getString("cf_tunnel_url", "") ?: ""
        set(value) = prefs.edit().putString("cf_tunnel_url", value.trim().trimEnd('/')).apply()

    var freeLlmApiKey: String
        get() = prefs.getString("freellmapi_key", "") ?: ""
        set(value) = prefs.edit().putString("freellmapi_key", value.trim()).apply()

    var geminiApiKey: String
        get() = prefs.getString("gemini_api_key", "") ?: ""
        set(value) = prefs.edit().putString("gemini_api_key", value.trim()).apply()

    var openRouterApiKey: String
        get() = prefs.getString("openrouter_api_key", "") ?: ""
        set(value) = prefs.edit().putString("openrouter_api_key", value.trim()).apply()

    var backendUrl: String
        get() = prefs.getString("backend_url", "https://cadence-prototype-kohl.vercel.app")
            ?: "https://cadence-prototype-kohl.vercel.app"
        set(value) = prefs.edit().putString("backend_url", value.trim().trimEnd('/')).apply()

    // --- Battery & RAM Optimization Flags ---
    var blockWebViewImages: Boolean
        get() = prefs.getBoolean("block_webview_images", true)
        set(value) = prefs.edit().putBoolean("block_webview_images", value).apply()

    var darkMode: Boolean
        get() = prefs.getBoolean("dark_mode", true)
        set(value) = prefs.edit().putBoolean("dark_mode", value).apply()

    var batteryGuardEnabled: Boolean
        get() = prefs.getBoolean("battery_guard_enabled", true)
        set(value) = prefs.edit().putBoolean("battery_guard_enabled", value).apply()

    // --- Portal Jobs & Applied Jobs ---
    fun getAppliedJobs(): List<JobLeadItem> {
        val raw = prefs.getString("applied_jobs_json", "[]") ?: "[]"
        val arr = JSONArray(raw)
        val out = mutableListOf<JobLeadItem>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(
                JobLeadItem(
                    id = o.optString("id"),
                    title = o.optString("title"),
                    company = o.optString("company"),
                    location = o.optString("location"),
                    workMode = o.optString("workMode"),
                    sourcePortal = o.optString("sourcePortal"),
                    sourceUrl = o.optString("sourceUrl"),
                    contactEmail = o.optString("contactEmail"),
                    contactPhone = o.optString("contactPhone"),
                    summary = o.optString("summary"),
                    matchRating = o.optInt("matchRating", 0),
                    selectedForApply = o.optBoolean("selectedForApply", true),
                    appliedAt = o.optString("appliedAt"),
                    emailSent = o.optBoolean("emailSent", false)
                )
            )
        }
        return out
    }

    fun saveAppliedJob(item: JobLeadItem) {
        val current = getAppliedJobs().filterNot { it.id == item.id }.toMutableList()
        current.add(0, item)
        val arr = JSONArray()
        for (j in current.take(200)) {
            arr.put(
                JSONObject().apply {
                    put("id", j.id)
                    put("title", j.title)
                    put("company", j.company)
                    put("location", j.location)
                    put("workMode", j.workMode)
                    put("sourcePortal", j.sourcePortal)
                    put("sourceUrl", j.sourceUrl)
                    put("contactEmail", j.contactEmail)
                    put("contactPhone", j.contactPhone)
                    put("summary", j.summary)
                    put("matchRating", j.matchRating)
                    put("selectedForApply", j.selectedForApply)
                    put("appliedAt", j.appliedAt)
                    put("emailSent", j.emailSent)
                }
            )
        }
        prefs.edit().putString("applied_jobs_json", arr.toString()).apply()
    }

    // --- Google Maps Outreach Leads (Persistent Until Deleted) ---
    fun getMapsLeads(): List<MapsOfficeLead> {
        val raw = prefs.getString("maps_leads_json", "[]") ?: "[]"
        val arr = JSONArray(raw)
        val out = mutableListOf<MapsOfficeLead>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(
                MapsOfficeLead(
                    id = o.optString("id"),
                    zoneLabel = o.optString("zoneLabel"),
                    company = o.optString("company"),
                    address = o.optString("address"),
                    website = o.optString("website"),
                    phone = o.optString("phone"),
                    hrEmail = o.optString("hrEmail"),
                    rating = o.optDouble("rating", 0.0),
                    callStatus = o.optString("callStatus", "Ready to Call"),
                    isDone = o.optBoolean("isDone", false),
                    callIntro = o.optString("callIntro"),
                    directAsk = o.optString("directAsk")
                )
            )
        }
        return out
    }

    fun saveMapsLeads(leads: List<MapsOfficeLead>) {
        val arr = JSONArray()
        for (m in leads.take(150)) {
            arr.put(
                JSONObject().apply {
                    put("id", m.id)
                    put("zoneLabel", m.zoneLabel)
                    put("company", m.company)
                    put("address", m.address)
                    put("website", m.website)
                    put("phone", m.phone)
                    put("hrEmail", m.hrEmail)
                    put("rating", m.rating)
                    put("callStatus", m.callStatus)
                    put("isDone", m.isDone)
                    put("callIntro", m.callIntro)
                    put("directAsk", m.directAsk)
                }
            )
        }
        prefs.edit().putString("maps_leads_json", arr.toString()).apply()
    }

    fun upsertMapsLead(lead: MapsOfficeLead) {
        val list = getMapsLeads().filterNot { it.id == lead.id }.toMutableList()
        list.add(0, lead)
        saveMapsLeads(list)
    }

    fun deleteMapsLead(id: String) {
        saveMapsLeads(getMapsLeads().filterNot { it.id == id })
    }

    // --- Bounded Ring-Buffer Maintenance Logs (Max 250 entries to save RAM) ---
    fun getLogs(): List<AppLogEntry> {
        val raw = prefs.getString("app_logs_json", "[]") ?: "[]"
        val arr = JSONArray(raw)
        val out = mutableListOf<AppLogEntry>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(
                AppLogEntry(
                    timestamp = o.optString("timestamp"),
                    category = o.optString("category", "System"),
                    level = o.optString("level", "INFO"),
                    message = o.optString("message")
                )
            )
        }
        return out
    }

    fun appendLog(category: String, level: String, message: String) {
        val ts = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
        val current = getLogs().toMutableList()
        current.add(0, AppLogEntry(ts, category, level, message))
        val trimmed = current.take(250)
        val arr = JSONArray()
        for (l in trimmed) {
            arr.put(
                JSONObject().apply {
                    put("timestamp", l.timestamp)
                    put("category", l.category)
                    put("level", l.level)
                    put("message", l.message)
                }
            )
        }
        prefs.edit().putString("app_logs_json", arr.toString()).apply()
    }

    fun clearLogs() {
        prefs.edit().putString("app_logs_json", "[]").apply()
    }

    fun clearAll() {
        prefs.edit().clear().apply()
    }

    companion object {
        fun sanitizeEntryRole(raw: String?): String {
            val cleaned = (raw ?: "")
                .split("|")
                .map { it.trim() }
                .firstOrNull { part ->
                    part.isNotEmpty() && !Regex("\\b(lead|manager|director|head|vp|chief)\\b", RegexOption.IGNORE_CASE)
                        .containsMatchIn(part)
                }
            return cleaned ?: "Customer Support Executive"
        }
    }
}
