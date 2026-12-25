package com.cadence.app.data

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.os.BatteryManager
import android.os.PowerManager
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream

object OutreachHelper {

    fun normalizeWhatsAppPhone(raw: String): String {
        val digits = raw.replace(Regex("[^0-9]"), "").trimStart('0')
        if (digits.isBlank()) return ""
        return when {
            digits.length == 10 -> "91$digits"
            digits.startsWith("91") && digits.length >= 12 -> digits
            digits.length >= 8 -> "91$digits"
            else -> digits
        }
    }

    fun buildWhatsAppIntro(vault: LocalVault, company: String, zoneLabel: String): String {
        val name = vault.candidateName.ifBlank { "Candidate" }
        val role = LocalVault.sanitizeEntryRole(vault.targetRole)
        val skills = vault.cvSkills.split(",").map { it.trim() }.filter { it.isNotEmpty() }.take(3)
            .joinToString(", ").ifBlank { "Customer Support and CRM" }
        val zone = zoneLabel.ifBlank { vault.targetLocation }
        val phoneLine = if (vault.candidatePhone.isNotBlank()) "\nContact: ${vault.candidatePhone}" else ""

        return "Hello $company Hiring Team,\n\n" +
            "My name is $name, and I am reaching out regarding entry-level $role openings at your $zone office. " +
            "I have hands-on skills in $skills and am genuinely interested in joining your team. " +
            "I have attached my updated CV here for your consideration.\n\n" +
            "Best regards,\n$name$phoneLine"
    }

    fun generateCvPdfFile(context: Context, vault: LocalVault): File {
        val dir = File(context.cacheDir, "cv").apply { mkdirs() }
        val safeName = vault.candidateName.ifBlank { "Candidate" }.replace(Regex("[^a-zA-Z0-9_-]+"), "_")
        val file = File(dir, "${safeName}_CV.pdf")

        val doc = PdfDocument()
        val pageInfo = PdfDocument.PageInfo.Builder(595, 842, 1).create() // A4
        val page = doc.startPage(pageInfo)
        val canvas = page.canvas

        val titlePaint = Paint().apply {
            color = Color.BLACK
            textSize = 18f
            isFakeBoldText = true
        }
        val subPaint = Paint().apply {
            color = Color.DKGRAY
            textSize = 11f
            isFakeBoldText = true
        }
        val bodyPaint = Paint().apply {
            color = Color.BLACK
            textSize = 10f
        }

        var y = 48f
        val left = 40f
        val maxWidth = 515f

        canvas.drawText(vault.candidateName.ifBlank { "Candidate" }.uppercase(), left, y, titlePaint)
        y += 18f
        canvas.drawText(LocalVault.sanitizeEntryRole(vault.targetRole), left, y, subPaint)
        y += 15f
        val contact = listOf(vault.accountEmail, vault.candidatePhone, vault.targetLocation)
            .filter { it.isNotBlank() }
            .joinToString("  |  ")
        canvas.drawText(contact, left, y, bodyPaint)
        y += 22f

        canvas.drawText("KEY SKILLS", left, y, subPaint)
        y += 14f
        canvas.drawText(vault.cvSkills, left, y, bodyPaint)
        y += 22f

        canvas.drawText("RESUME DETAILS", left, y, subPaint)
        y += 14f

        val lines = vault.rawCvText.ifBlank {
            "Entry-level ${LocalVault.sanitizeEntryRole(vault.targetRole)} seeking opportunities in ${vault.targetLocation}."
        }.split("\n")

        for (rawLine in lines) {
            var remaining = rawLine.trim()
            if (remaining.isEmpty()) {
                y += 8f
                continue
            }
            while (remaining.isNotEmpty() && y < 800f) {
                val count = bodyPaint.breakText(remaining, true, maxWidth, null)
                if (count <= 0) break
                canvas.drawText(remaining.substring(0, count), left, y, bodyPaint)
                remaining = remaining.substring(count).trimStart()
                y += 13f
            }
            if (y >= 800f) break
        }

        doc.finishPage(page)
        FileOutputStream(file).use { out -> doc.writeTo(out) }
        doc.close()
        return file
    }

    fun openDialer(context: Context, phone: String) {
        val clean = phone.replace(Regex("[^0-9+]"), "")
        if (clean.isBlank()) return
        val intent = Intent(Intent.ACTION_DIAL, Uri.parse("tel:$clean")).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    fun shareToWhatsAppWithCv(context: Context, vault: LocalVault, lead: MapsOfficeLead) {
        val pdf = generateCvPdfFile(context, vault)
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", pdf)
        val message = buildWhatsAppIntro(vault, lead.company, lead.zoneLabel)

        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = "application/pdf"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_TEXT, message)
            setPackage("com.whatsapp")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        val pm = context.packageManager
        if (shareIntent.resolveActivity(pm) != null) {
            context.startActivity(shareIntent)
            vault.appendLog("Outreach", "OK", "Opened WhatsApp with PDF CV + Intro for ${lead.company}")
        } else {
            val waPhone = normalizeWhatsAppPhone(lead.phone)
            val fallbackUrl = "https://api.whatsapp.com/send?phone=$waPhone&text=${Uri.encode(message)}"
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(fallbackUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            vault.appendLog("Outreach", "WARN", "WhatsApp package not found; opened browser link for ${lead.company}")
        }
    }

    fun getBatteryInfo(context: Context): Pair<Int, Boolean> {
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val pct = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: 100
        val saver = pm?.isPowerSaveMode ?: false
        return pct to saver
    }
}
