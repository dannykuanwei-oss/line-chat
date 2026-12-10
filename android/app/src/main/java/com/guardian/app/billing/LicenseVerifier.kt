package com.guardian.app.billing

import android.util.Base64
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/**
 * 離線授權碼驗證(自家金流 + 序號方案用)。
 *
 * 授權碼格式:  <payloadBase64Url>.<signatureBase64Url>
 *   payload 文字 = "exp=<到期的 Unix 秒數>;id=<任意識別字,可空>"
 *   signature   = 用「私鑰」對 payload 位元組做 SHA256withRSA 簽章
 *
 * App 內只放「公鑰」(可公開);只有你手上的「私鑰」能簽出有效授權碼,
 * 所以別人就算反編譯 App 也偽造不出來。驗證完全在本機,不需連網。
 *
 * 產生授權碼的工具見 repo 的 tools/genlicense.js(需要你的私鑰,切勿外流/上傳)。
 */
object LicenseVerifier {

    // 公鑰(DER, Base64)。可公開,放進 App 沒問題。
    private const val PUBLIC_KEY_B64 =
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAx4uY+fiaUw9gql8Y18HuU94LhvSOA3g8aI4yN7CWPe6St0+NtLtH7HIbvg4jW4j7UWjQfg2J43WYJDDdJgJLADeaON9lPRnZEuHT4Kftr3ocjej7aUEzqJfKJc0KD5fb2RXrd1Heb96wu9T4f53ch3dpEXqp6BkgSEb42E96RsEQt8SN32J3b/xSWOdgF+HsaB9MjP5/TNrIjcGZ5HQCjPyV+b1ZM6eqKROHqjwfss8tBoC2VKmiJm6uQfQy4JK5u5GpoCpOVj+2EE04xqWpeVbuK85D4l+iYU0ADj3B3E+ieX29EhiktzEiBpQnvWGeu1Y+Yaj166yZ39rq5h48oQIDAQAB"

    data class Result(val valid: Boolean, val expiryEpochSec: Long = 0L, val reason: String = "")

    /** 驗證授權碼本身是否有效且未過期。 */
    fun verify(license: String): Result {
        val raw = license.trim().replace("\\s".toRegex(), "")
        if (raw.isEmpty()) return Result(false, reason = "沒有輸入授權碼")
        val dot = raw.indexOf('.')
        if (dot <= 0 || dot >= raw.length - 1) return Result(false, reason = "授權碼格式錯誤")
        val payloadB64 = raw.substring(0, dot)
        val sigB64 = raw.substring(dot + 1)
        return try {
            val payload = decode(payloadB64)
            val sig = decode(sigB64)
            val keySpec = X509EncodedKeySpec(Base64.decode(PUBLIC_KEY_B64, Base64.DEFAULT))
            val pub = KeyFactory.getInstance("RSA").generatePublic(keySpec)
            val verifier = Signature.getInstance("SHA256withRSA")
            verifier.initVerify(pub)
            verifier.update(payload)
            if (!verifier.verify(sig)) return Result(false, reason = "授權碼無效(簽章不符)")
            val exp = parseExpiry(String(payload, Charsets.UTF_8))
            if (exp <= 0L) return Result(false, reason = "授權碼缺少到期資訊")
            val now = System.currentTimeMillis() / 1000L
            if (exp < now) Result(false, exp, "授權碼已過期")
            else Result(true, exp)
        } catch (e: Exception) {
            Result(false, reason = "授權碼無法解析")
        }
    }

    private fun parseExpiry(payload: String): Long {
        for (part in payload.split(';')) {
            val kv = part.split('=', limit = 2)
            if (kv.size == 2 && kv[0].trim() == "exp") return kv[1].trim().toLongOrNull() ?: 0L
        }
        return 0L
    }

    private fun decode(s: String): ByteArray =
        Base64.decode(s, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
}
