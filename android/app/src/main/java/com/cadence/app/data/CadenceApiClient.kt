package com.cadence.app.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class CadenceApiClient(private val vault: LocalVault) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private fun buildRequest(path: String, body: JSONObject? = null): Request {
        val url = "${vault.backendUrl}$path"
        val builder = Request.Builder().url(url)
        if (vault.accountEmail.isNotBlank()) {
            builder.header("X-Account-Email", vault.accountEmail)
        }
        if (body != null) {
            builder.post(body.toString().toRequestBody(jsonMedia))
        } else {
            builder.get()
        }
        return builder.build()
    }

    suspend fun checkHealth(): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            client.newCall(buildRequest("/api/settings/llm")).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) error("HTTP ${res.code}")
                val data = JSONObject(text).optJSONObject("data")
                val active = data?.optString("activeProvider", "gemini") ?: "gemini"
                val usage = data?.optJSONObject("usage")
                val status = usage?.optString("status") ?: "ok"
                "Connected ($active · $status)"
            }
        }
    }

    suspend fun fetchMapsOffices(): Result<List<MapsOfficeLead>> = withContext(Dispatchers.IO) {
        runCatching {
            client.newCall(buildRequest("/api/maps/offices")).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) error("Maps sync HTTP ${res.code}")
                val arr = JSONObject(text).optJSONArray("data") ?: JSONArray()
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
                            isDone = o.optBoolean("isDone", false)
                        )
                    )
                }
                vault.saveMapsLeads(out)
                out
            }
        }
    }

    suspend fun updateMapsOutreach(
        id: String,
        callStatus: String? = null,
        isDone: Boolean? = null
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val body = JSONObject().apply {
                put("id", id)
                if (callStatus != null) put("callStatus", callStatus)
                if (isDone != null) put("isDone", isDone)
            }
            client.newCall(buildRequest("/api/maps/offices/outreach", body)).execute().use { res ->
                if (!res.isSuccessful) error("Sync HTTP ${res.code}")
            }
        }
    }

    suspend fun fetchCallPrep(lead: MapsOfficeLead): Result<CallPrepOutput> = withContext(Dispatchers.IO) {
        runCatching {
            val role = LocalVault.sanitizeEntryRole(vault.targetRole)
            val skills = vault.cvSkills.split(",").map { it.trim() }.filter { it.isNotEmpty() }
            val body = JSONObject().apply {
                put("candidateName", vault.candidateName.ifBlank { "Candidate" })
                put("candidateHeadline", role)
                put("skills", JSONArray(skills))
                put("company", lead.company)
                put("roleTitle", role)
                put("zoneOrAddress", lead.zoneLabel.ifBlank { lead.address })
            }
            client.newCall(buildRequest("/api/maps/call-prep", body)).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) error("Call Prep HTTP ${res.code}")
                val data = JSONObject(text).optJSONObject("data") ?: error("Empty Call Prep")
                CallPrepOutput(
                    callIntro = data.optString("callIntro"),
                    directAsk = data.optString("directAsk"),
                    source = "Backend Gemini API"
                )
            }
        }
    }

    suspend fun fetchBackendLogs(limit: Int = 20): Result<List<AppLogEntry>> = withContext(Dispatchers.IO) {
        runCatching {
            client.newCall(buildRequest("/api/logs?limit=$limit")).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) error("Logs HTTP ${res.code}")
                val logsArr = JSONObject(text).optJSONObject("data")?.optJSONArray("logs") ?: JSONArray()
                val out = mutableListOf<AppLogEntry>()
                for (i in 0 until logsArr.length()) {
                    val o = logsArr.optJSONObject(i) ?: continue
                    val summary = o.optString("summary").ifBlank {
                        "${o.optString("company")} — ${o.optString("title")}"
                    }
                    out.add(
                        AppLogEntry(
                            timestamp = o.optString("timestamp").take(16).replace("T", " "),
                            category = o.optString("category", "server"),
                            level = o.optString("level", "info").uppercase(),
                            message = summary
                        )
                    )
                }
                out
            }
        }
    }

    suspend fun discoverJobs(
        roleQuery: String,
        location: String,
        skills: List<String>
    ): Result<List<JobLeadItem>> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject().apply {
                put("roleQuery", roleQuery)
                put("location", location)
                put("workMode", "Any")
                put("keywords", skills.joinToString(", "))
                put("strictConnectedOnly", false)
                put("includeRemoteInternational", false)
                put("profile", JSONObject().apply {
                    put("email", vault.accountEmail)
                    put("headline", roleQuery)
                    put("location", location)
                    put("skills", JSONArray(skills))
                })
            }

            client.newCall(buildRequest("/api/pipeline/discover", payload)).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) error("Discovery failed (HTTP ${res.code})")
                val root = JSONObject(text)
                val data = root.optJSONObject("data") ?: error("Invalid response")
                val arr = data.optJSONArray("leads") ?: JSONArray()
                val items = mutableListOf<JobLeadItem>()
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    val title = o.optString("title")
                    val company = o.optString("company")
                    items.add(
                        JobLeadItem(
                            id = "${company.lowercase()}::${title.lowercase()}",
                            title = title,
                            company = company,
                            location = o.optString("location"),
                            workMode = o.optString("workMode"),
                            sourcePortal = o.optString("sourcePortal", "Portal"),
                            sourceUrl = o.optString("sourceUrl"),
                            contactEmail = o.optString("contactEmail"),
                            contactPhone = o.optString("contactPhone"),
                            summary = o.optString("summary"),
                            matchRating = o.optInt("matchRating", 0)
                        )
                    )
                }
                items
            }
        }
    }

    suspend fun sendFollowUpEmail(job: JobLeadItem): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            if (job.contactEmail.isBlank()) error("No HR email available for ${job.company}")
            val cleanRole = LocalVault.sanitizeEntryRole(vault.targetRole)
            val payload = JSONObject().apply {
                put("to", job.contactEmail)
                put("replyTo", vault.accountEmail)
                put("subject", "Application for $cleanRole — ${vault.candidateName}")
                put(
                    "customMessage",
                    "Dear ${job.company} Hiring Team,\n\n" +
                        "My name is ${vault.candidateName}, and I am writing to express my sincere interest in entry-level $cleanRole opportunities at ${job.company}.\n\n" +
                        "Warm regards,\n${vault.candidateName}\n${vault.candidatePhone}\n${vault.accountEmail}"
                )
                put("candidateName", vault.candidateName)
                put("candidateHeadline", cleanRole)
                put("candidatePhone", vault.candidatePhone)
                put("company", job.company)
                put("jobTitle", cleanRole)
            }
            client.newCall(buildRequest("/api/pipeline/send-follow-up", payload)).execute().use { res ->
                if (!res.isSuccessful) error("Email HTTP ${res.code}")
                "Sent to ${job.contactEmail}"
            }
        }
    }
}
