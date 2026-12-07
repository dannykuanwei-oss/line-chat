package com.guardian.app.scam

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import androidx.core.content.ContextCompat

data class ScamSms(
    val address: String,
    val snippet: String,
    val verdict: ScamDetector.Verdict
)

/**
 * 掃描手機的簡訊收件匣,找出疑似詐騙簡訊。
 * 需要 READ_SMS 權限;只在本機比對,不上傳任何內容。
 */
object SmsScanner {

    fun hasPermission(ctx: Context): Boolean =
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_SMS) ==
            PackageManager.PERMISSION_GRANTED

    fun scanInbox(ctx: Context, max: Int = 300): List<ScamSms> {
        val out = ArrayList<ScamSms>()
        val uri = Uri.parse("content://sms/inbox")
        val cols = arrayOf("address", "body")
        try {
            ctx.contentResolver.query(uri, cols, null, null, "date DESC")?.use { c ->
                val ai = c.getColumnIndex("address")
                val bi = c.getColumnIndex("body")
                var n = 0
                while (c.moveToNext() && n < max) {
                    n++
                    val addr = if (ai >= 0) c.getString(ai) ?: "" else ""
                    val body = if (bi >= 0) c.getString(bi) ?: "" else ""
                    if (body.isBlank()) continue
                    val v = ScamDetector.check(body)
                    if (v.level != ScamDetector.Level.CLEAN) {
                        out.add(ScamSms(addr.ifEmpty { "(未知號碼)" }, body.take(90), v))
                    }
                }
            }
        } catch (e: Exception) {
            // 讀不到就回空清單
        }
        // 高風險排前面
        return out.sortedByDescending { it.verdict.score }
    }
}
