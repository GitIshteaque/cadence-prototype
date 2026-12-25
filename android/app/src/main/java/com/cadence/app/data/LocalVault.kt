package com.cadence.app.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import org.json.JSONObject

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
    val appliedAt: String = "",
    val emailSent: Boolean = false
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

    var accountEmail: String
        get() = prefs.getString("account_email", "") ?: ""
        set(value) = prefs.edit().putString("account_email", value.trim()).apply()

    var backendUrl: String
        get() = prefs.getString("backend_url", "https://cadence-prototype-kohl.vercel.app")
            ?: "https://cadence-prototype-kohl.vercel.app"
        set(value) = prefs.edit().putString("backend_url", value.trim().trimEnd('/')).apply()

    var targetRole: String
        get() = prefs.getString("target_role", "Customer Support Executive") ?: "Customer Support Executive"
        set(value) = prefs.edit().putString("target_role", value.trim()).apply()

    var targetLocation: String
        get() = prefs.getString("target_location", "Kolkata, India") ?: "Kolkata, India"
        set(value) = prefs.edit().putString("target_location", value.trim()).apply()

    var cvSkills: String
        get() = prefs.getString("cv_skills", "Customer Support, CRM, Excel") ?: "Customer Support, CRM, Excel"
        set(value) = prefs.edit().putString("cv_skills", value.trim()).apply()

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
        for (j in current) {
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
                    put("appliedAt", j.appliedAt)
                    put("emailSent", j.emailSent)
                }
            )
        }
        prefs.edit().putString("applied_jobs_json", arr.toString()).apply()
    }

    fun clearAll() {
        prefs.edit().clear().apply()
    }
}
