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
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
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
            client.newCall(buildRequest("/api/pipeline/modules")).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) error("HTTP ${res.code}: $text")
                val json = JSONObject(text)
                val provider = json.optString("provider", "unknown")
                val usage = json.optJSONObject("llmUsage")
                val status = usage?.optString("status") ?: "ok"
                "Connected ($provider · $status)"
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
                    put("hardGates", JSONObject().apply {
                        put("experienceLevel", "fresher")
                        put("targetRoles", JSONArray(listOf(roleQuery)))
                        put("preferredLocations", JSONArray(listOf(location)))
                    })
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
            val payload = JSONObject().apply {
                put("to", job.contactEmail)
                put("subject", "Application for ${job.title} — ${job.company}")
                put(
                    "bodyText",
                    "Dear Hiring Team at ${job.company},\n\n" +
                        "I recently applied for the ${job.title} position (${job.location}) and wanted to share my profile directly for your consideration.\n\n" +
                        "Best regards,\n${vault.accountEmail}"
                )
                put("company", job.company)
                put("jobTitle", job.title)
            }
            client.newCall(buildRequest("/api/pipeline/send-follow-up", payload)).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) error("Email failed (HTTP ${res.code}): $text")
                "Follow-up email sent to ${job.contactEmail}"
            }
        }
    }
}
