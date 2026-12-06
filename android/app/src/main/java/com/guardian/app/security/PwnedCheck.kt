package com.guardian.app.security

import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * 密碼外洩檢查(Have I Been Pwned - Pwned Passwords,k-匿名)。
 *
 * 做法:把密碼算成 SHA-1,只把雜湊的「前 5 碼」送出去查,伺服器回傳一批
 * 以這 5 碼開頭的雜湊尾段,我們在本機比對剩下的部分。完整密碼、甚至完整雜湊
 * 都不會離開手機,所以查詢本身是安全的。免 API 金鑰。
 */
object PwnedCheck {

    data class Result(val leaked: Boolean, val count: Long, val error: String? = null)

    fun check(password: String): Result {
        if (password.isEmpty()) return Result(false, 0, "請先輸入要檢查的密碼")
        return try {
            val sha1 = sha1Hex(password).uppercase()
            val prefix = sha1.substring(0, 5)
            val suffix = sha1.substring(5)
            val conn = (URL("https://api.pwnedpasswords.com/range/$prefix").openConnection()
                    as HttpURLConnection).apply {
                connectTimeout = 15000
                readTimeout = 20000
                requestMethod = "GET"
                setRequestProperty("User-Agent", "GuardianSecurity/1.0")
                setRequestProperty("Add-Padding", "true") // 讓回應長度固定,旁觀者無法推斷結果
            }
            try {
                if (conn.responseCode != 200) {
                    return Result(false, 0, "查詢失敗(HTTP ${conn.responseCode})")
                }
                val text = conn.inputStream.bufferedReader().use { it.readText() }
                var count = 0L
                for (line in text.lineSequence()) {
                    val idx = line.indexOf(':')
                    if (idx <= 0) continue
                    if (line.substring(0, idx).equals(suffix, ignoreCase = true)) {
                        count = line.substring(idx + 1).trim().toLongOrNull() ?: 0L
                        break
                    }
                }
                Result(count > 0, count)
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            Result(false, 0, e.message ?: "查詢失敗,請檢查網路")
        }
    }

    private fun sha1Hex(s: String): String {
        val digest = MessageDigest.getInstance("SHA-1").digest(s.toByteArray(Charsets.UTF_8))
        val hex = "0123456789abcdef"
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) {
            val v = b.toInt() and 0xFF
            sb.append(hex[v ushr 4]); sb.append(hex[v and 0x0F])
        }
        return sb.toString()
    }
}
