package com.guardian.app.url

import android.net.Uri

enum class UrlVerdict { DANGEROUS, SUSPICIOUS, SAFE }

data class UrlResult(
    val input: String,
    val host: String,
    val verdict: UrlVerdict,
    val score: Int,
    val reasons: List<String>
)

/**
 * 釣魚網址判讀(離線啟發式)。
 *
 * 依網址結構的常見釣魚特徵加權:@ 轉址、IP 主機、Punycode 偽裝、
 * 可疑頂級網域、過度子網域、誘導字詞、夾帶知名品牌名稱等。
 *
 * 可另外接 Google 安全瀏覽 API(見 SafeBrowsing.kt)做名單比對,強化準確度。
 */
object UrlChecker {

    private val BAD_TLDS = listOf(
        ".xyz", ".top", ".click", ".live", ".gq", ".tk", ".cf",
        ".work", ".loan", ".zip", ".review", ".country", ".kim", ".mom"
    )
    private val LURE = listOf(
        "login", "secure", "verify", "account", "update", "bank",
        "wallet", "gift", "free", "otp", "invoice", "confirm", "signin", "password"
    )
    private val BRANDS = listOf(
        "google", "apple", "line", "paypal", "facebook", "instagram",
        "amazon", "post", "gov", "bank", "fubon", "ctbc", "cathay", "esun", "momo"
    )

    fun check(raw: String): UrlResult {
        val trimmed = raw.trim()
        var score = 0
        val reasons = ArrayList<String>()
        var host = ""

        val uri: Uri? = runCatching {
            Uri.parse(if (trimmed.contains("://")) trimmed else "http://$trimmed")
        }.getOrNull()

        host = uri?.host ?: ""

        if (host.isEmpty()) {
            reasons.add("無法解析的網址格式")
            score += 2
        } else {
            val lower = trimmed.lowercase()

            if (uri?.userInfo != null || trimmed.contains("@")) {
                score += 3
                reasons.add("網址含「@」轉址,真正前往的是 @ 後面的主機(常見釣魚手法)")
            }
            if (Regex("""^\d{1,3}(\.\d{1,3}){3}$""").matches(host)) {
                score += 3
                reasons.add("直接使用 IP 位址而非網域名稱")
            }
            if (uri?.scheme == "http") {
                score += 1
                reasons.add("使用未加密的 http(資料可被竊聽)")
            }
            if (host.contains("xn--")) {
                score += 3
                reasons.add("含 Punycode 編碼,可能偽裝成知名網站")
            }
            if (BAD_TLDS.any { host.endsWith(it) }) {
                score += 2
                reasons.add("使用常被濫用的頂級網域 (.${host.substringAfterLast('.')})")
            }
            if (host.count { it == '.' } >= 4) {
                score += 2
                reasons.add("子網域層數異常多,可能用來混淆真實網域")
            }
            val hits = LURE.filter { lower.contains(it) }
            if (hits.size >= 2) {
                score += 2
                reasons.add("含多個誘導字詞 (${hits.take(3).joinToString(", ")})")
            }
            if (host.length > 35) {
                score += 1
                reasons.add("網域名稱異常冗長")
            }
            val mainLabel = host.substringBefore('.')
            if (mainLabel.contains('-') && BRANDS.any { host.contains(it) }) {
                score += 3
                reasons.add("網域夾帶知名品牌名稱,疑似仿冒")
            }
        }

        val verdict = when {
            score >= 5 -> UrlVerdict.DANGEROUS
            score >= 2 -> UrlVerdict.SUSPICIOUS
            else -> UrlVerdict.SAFE
        }
        if (reasons.isEmpty()) reasons.add("未命中已知釣魚特徵")

        return UrlResult(trimmed, host.ifEmpty { trimmed }, verdict, score, reasons)
    }
}
