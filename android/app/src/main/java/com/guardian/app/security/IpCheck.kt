package com.guardian.app.security

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * IP 洩漏檢測:查詢「目前對外顯示」的公開 IP(IPv4 / IPv6)與國家、ISP。
 *
 * 用法:開 VPN 前後各查一次比對——
 *  - 開 VPN 後國家還是你真實所在地 → VPN 沒生效。
 *  - 開 VPN 後仍查得到 IPv6 → 可能有 IPv6 洩漏。
 *
 * 查的是「你自己的」對外 IP,不送出任何個人資料。
 */
object IpCheck {

    data class IpInfo(
        val ipv4: String?,
        val ipv6: String?,
        val country: String?,
        val org: String?,
        val error: String?
    )

    fun check(): IpInfo {
        val v4 = fetch("https://api.ipify.org")
        val v6raw = fetch("https://api6.ipify.org")
        val v6 = if (v6raw != null && v6raw.contains(":")) v6raw else null

        var country: String? = null
        var org: String? = null
        fetch("https://ipapi.co/json/")?.let { geo ->
            runCatching {
                val j = JSONObject(geo)
                country = j.optString("country_name").ifBlank { null }
                org = j.optString("org").ifBlank { null }
            }
        }

        val error = if (v4 == null && v6 == null) "查詢失敗,請檢查網路" else null
        return IpInfo(v4, v6, country, org, error)
    }

    private fun fetch(url: String): String? = runCatching {
        val c = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 10000
            readTimeout = 12000
            requestMethod = "GET"
            setRequestProperty("User-Agent", "GuardianSecurity/1.0")
        }
        try {
            if (c.responseCode != 200) return@runCatching null
            c.inputStream.bufferedReader().use { it.readText().trim() }.ifBlank { null }
        } finally {
            c.disconnect()
        }
    }.getOrNull()
}
