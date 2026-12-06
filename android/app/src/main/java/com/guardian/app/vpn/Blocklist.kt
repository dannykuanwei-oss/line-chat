package com.guardian.app.vpn

import android.content.Context
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * VPN 攔截用的網域封鎖清單。
 *
 * 只用「明確的封鎖名單」來硬擋連線(不套用模糊的啟發式判讀),
 * 避免誤擋到正常網站而讓你連不上網。模糊判讀留給「網址檢查」分頁與無障礙警告,
 * 那邊只是「警告」,不會真的切斷連線。
 *
 * 清單來源:
 *  1. 內建少量種子網域(seed)。
 *  2. 使用者一鍵下載的公開釣魚網域清單(Phishing Army,純網域格式),快取在本機。
 *     下載只送出一般的網路請求,不夾帶任何個人資料。
 */
object Blocklist {

    /** 公開的釣魚網域清單(純網域 / hosts 格式皆可解析)。 */
    private const val PHISH_FEED =
        "https://phishing.army/download/phishing_army_blocklist_extended.txt"

    /** 廣告 / 追蹤器封鎖清單(Hagezi light,平衡型,hosts 格式)。 */
    private const val ADS_FEED =
        "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/hosts/light.txt"

    /** 內建種子:下載清單前也先擋掉這幾個明顯用於測試/惡意的網域。 */
    private val SEED = setOf(
        "malware.testcategory.com",
        "phishing.testcategory.com",
        "test.phishing.army"
    )

    @Volatile private var set: Set<String> = SEED
    @Volatile private var loaded = false

    private fun cacheFile(ctx: Context) = File(ctx.filesDir, "blocklist.txt")

    /** 載入本機快取(第一次用時呼叫)。 */
    fun ensureLoaded(ctx: Context) {
        if (loaded) return
        synchronized(this) {
            if (loaded) return
            val s = HashSet<String>(SEED)
            val f = cacheFile(ctx)
            if (f.exists()) {
                runCatching {
                    f.forEachLine { line -> normalizeLine(line)?.let { s.add(it) } }
                }
            }
            set = s
            loaded = true
        }
    }

    fun countOrLoad(ctx: Context): Int {
        ensureLoaded(ctx)
        return set.size
    }

    fun count(): Int = set.size

    /**
     * 判斷某網域是否該被攔截:精確比對,或其任一父網域在清單內
     * (例如清單有 evil.com,則 login.evil.com 也擋)。
     */
    fun isBlocked(domain: String): Boolean {
        val d = domain.lowercase().trimEnd('.')
        if (d.isEmpty()) return false
        val s = set
        if (s.contains(d)) return true
        var rest = d
        var idx = rest.indexOf('.')
        while (idx >= 0) {
            rest = rest.substring(idx + 1)
            if (s.contains(rest)) return true
            idx = rest.indexOf('.')
        }
        return false
    }

    /**
     * 下載公開清單並更新快取。includeAds 為 true 時一併抓廣告/追蹤器清單。
     * 回傳清單網域數;若完全抓不到任何清單則回傳 -1(保留原快取)。於背景執行緒呼叫。
     */
    fun fetch(ctx: Context, includeAds: Boolean): Int {
        val s = HashSet<String>(SEED)
        val gotPhish = fetchInto(PHISH_FEED, s)
        val gotAds = if (includeAds) fetchInto(ADS_FEED, s) else false
        if (!gotPhish && !gotAds) return -1
        runCatching { cacheFile(ctx).writeText(s.joinToString("\n")) }
        synchronized(this) {
            set = s
            loaded = true
        }
        return s.size
    }

    private fun fetchInto(url: String, into: MutableSet<String>): Boolean = runCatching {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15000
            readTimeout = 30000
            requestMethod = "GET"
            setRequestProperty("User-Agent", "GuardianDnsGuard/1.0")
        }
        try {
            if (conn.responseCode !in 200..299) return false
            conn.inputStream.bufferedReader().use { br ->
                br.forEachLine { line -> normalizeLine(line)?.let { into.add(it) } }
            }
            true
        } finally {
            conn.disconnect()
        }
    }.getOrDefault(false)

    private fun normalizeLine(raw: String): String? {
        val line = raw.trim()
        if (line.isEmpty() || line.startsWith("#") || line.startsWith("!")) return null
        val parts = line.split(Regex("\\s+"))
        var d = if (parts.size >= 2 && (parts[0] == "0.0.0.0" || parts[0] == "127.0.0.1"))
            parts[1] else parts[0]
        d = d.lowercase().trimEnd('.')
        if (d.isEmpty() || d == "localhost" || !d.contains('.')) return null
        // 基本格式檢查:只允許網域允許的字元
        if (!d.matches(Regex("^[a-z0-9.-]+$"))) return null
        return d
    }
}
