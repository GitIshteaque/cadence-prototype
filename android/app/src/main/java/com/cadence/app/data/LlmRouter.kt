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

data class CallPrepOutput(
    val callIntro: String,
    val directAsk: String,
    val source: String
)

class LlmRouter(private val vault: LocalVault) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    suspend fun testCloudflareTunnel(): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val base = vault.cloudflareTunnelUrl.trim().trimEnd('/')
            if (base.isBlank()) error("Enter your Cloudflare Tunnel URL first (e.g. https://xxx.trycloudflare.com)")
            val url = if (base.endsWith("/v1")) "$base/models" else "$base/v1/models"
            val reqBuilder = Request.Builder().url(url).get()
            if (vault.freeLlmApiKey.isNotBlank()) {
                reqBuilder.header("Authorization", "Bearer ${vault.freeLlmApiKey}")
            }
            val start = System.currentTimeMillis()
            client.newCall(reqBuilder.build()).execute().use { res ->
                val ms = System.currentTimeMillis() - start
                if (!res.isSuccessful) error("Tunnel HTTP ${res.code}")
                vault.appendLog("LLM", "OK", "Cloudflare Tunnel live (${ms}ms): $base")
                "Cloudflare Tunnel Live (${ms}ms)"
            }
        }.onFailure { err ->
            vault.appendLog("LLM", "ERR", "Cloudflare Tunnel check failed: ${err.message}")
        }
    }

    suspend fun generateCallPrep(lead: MapsOfficeLead): CallPrepOutput = withContext(Dispatchers.IO) {
        val role = LocalVault.sanitizeEntryRole(vault.targetRole)
        val name = vault.candidateName.ifBlank { "Candidate" }
        val skills = vault.cvSkills.split(",").map { it.trim() }.filter { it.isNotEmpty() }.take(3)
            .joinToString(", ").ifBlank { "Customer Support, CRM, and Communication" }
        val company = lead.company.ifBlank { "your organization" }
        val zone = lead.zoneLabel.ifBlank { vault.targetLocation }

        val prompt = """
            Write two short, confident, polite spoken paragraphs for an entry-level fresher calling $company ($zone) for $role openings.
            Candidate: $name. Key skills: $skills.
            Rules:
            1) Never use titles like Lead or Manager.
            2) Paragraph 1 (CALL_INTRO): Introduce $name, state why they called (entry-level $role opportunities), mention skills, and express genuine interest.
            3) Paragraph 2 (DIRECT_ASK): Ask if there are any current job openings or walk-in interviews available, and state CV is ready to share via HR email or WhatsApp.
            Return JSON only: {"callIntro":"...","directAsk":"..."}
        """.trimIndent()

        // 1. Try Cloudflare Tunnel (Laptop FreeLLMAPI)
        val cfBase = vault.cloudflareTunnelUrl.trim().trimEnd('/')
        if (cfBase.isNotBlank()) {
            val tunnelResult = callOpenAiCompatible(
                endpoint = if (cfBase.endsWith("/v1")) "$cfBase/chat/completions" else "$cfBase/v1/chat/completions",
                apiKey = vault.freeLlmApiKey,
                model = "auto",
                prompt = prompt
            )
            if (tunnelResult != null) {
                vault.appendLog("LLM", "OK", "Call Prep generated via Cloudflare Tunnel for $company")
                return@withContext tunnelResult.copy(source = "Cloudflare Tunnel (Laptop)")
            }
        }

        // 2. Fallback: OpenRouter
        if (vault.openRouterApiKey.isNotBlank()) {
            val orResult = callOpenAiCompatible(
                endpoint = "https://openrouter.ai/api/v1/chat/completions",
                apiKey = vault.openRouterApiKey,
                model = "google/gemini-2.0-flash-exp:free",
                prompt = prompt
            )
            if (orResult != null) {
                vault.appendLog("LLM", "WARN", "Used OpenRouter fallback for $company")
                return@withContext orResult.copy(source = "OpenRouter Fallback")
            }
        }

        // 3. Offline / Instant Zero-Latency Template Fallback
        val intro = "Good morning/afternoon. My name is $name, and I am calling from Kolkata regarding entry-level $role opportunities at $company. " +
            "I have hands-on skills in $skills, and I am genuinely interested in joining your team and contributing right away."
        val ask = "I wanted to check if there are any current job openings or walk-in interviews available at your $zone office, as I would love to be considered and can send over my updated CV right away. " +
            "Please let me know the best HR email address or WhatsApp number so I can share my profile today."

        CallPrepOutput(intro, ask, "Instant Local Template")
    }

    private fun callOpenAiCompatible(
        endpoint: String,
        apiKey: String,
        model: String,
        prompt: String
    ): CallPrepOutput? = runCatching {
        val body = JSONObject().apply {
            put("model", model)
            put("temperature", 0.3)
            put("messages", JSONArray().apply {
                put(JSONObject().apply {
                    put("role", "user")
                    put("content", prompt)
                })
            })
        }
        val req = Request.Builder()
            .url(endpoint)
            .apply {
                if (apiKey.isNotBlank()) header("Authorization", "Bearer $apiKey")
            }
            .post(body.toString().toRequestBody(jsonMedia))
            .build()

        client.newCall(req).execute().use { res ->
            if (!res.isSuccessful) return null
            val raw = res.body?.string().orEmpty()
            val content = JSONObject(raw)
                .optJSONArray("choices")
                ?.optJSONObject(0)
                ?.optJSONObject("message")
                ?.optString("content")
                .orEmpty()
            val jsonMatch = Regex("\\{[\\s\\S]*\\}").find(content)?.value ?: return null
            val parsed = JSONObject(jsonMatch)
            val intro = parsed.optString("callIntro").trim()
            val ask = parsed.optString("directAsk").trim()
            if (intro.isBlank() || ask.isBlank()) return null
            CallPrepOutput(intro, ask, "AI")
        }
    }.getOrNull()
}
