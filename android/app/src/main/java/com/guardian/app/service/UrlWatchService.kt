package com.guardian.app.service

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.guardian.app.notify.Notifier
import com.guardian.app.scam.ScamDetector
import com.guardian.app.url.UrlChecker
import com.guardian.app.url.UrlVerdict

/**
 * 無障礙服務:即時監看瀏覽器的網址列,抓到釣魚特徵就跳通知。
 *
 * 這是合法防毒 / 家長監護 App 普遍採用的機制。使用者必須在
 * 「設定 → 無障礙」手動開啟本服務,App 無法自行啟用。
 *
 * 本服務只讀取網址文字做比對,不蒐集、不上傳任何內容。
 */
class UrlWatchService : AccessibilityService() {

    // 常見瀏覽器網址列的 view id
    private val urlBarIds = listOf(
        "com.android.chrome:id/url_bar",
        "org.mozilla.firefox:id/mozac_browser_toolbar_url_view",
        "com.microsoft.emmx:id/url_bar",
        "com.brave.browser:id/url_bar",
        "com.opera.browser:id/url_field"
    )

    private var lastChecked: String = ""
    private var lastTime: Long = 0L
    private var lastScamSig: Int = 0
    private var lastScamTime: Long = 0L

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        event ?: return
        val root = rootInActiveWindow ?: return
        val pkg = event.packageName?.toString() ?: return

        // 1) 瀏覽器 → 網址釣魚檢查
        if (isBrowser(pkg)) {
            val candidate = findUrlInBar(root) ?: findUrlLikeText(root)
            candidate?.let { handleUrl(it) }
        }

        // 2) 任何 App(Gmail / LINE / 簡訊…)→ 螢幕文字詐騙偵測(略過本 App 自己)
        if (pkg != packageName) {
            scanScreenForScam(root, pkg)
        }
    }

    private fun isBrowser(pkg: String): Boolean =
        pkg.contains("chrome") || pkg.contains("firefox") || pkg.contains("browser") ||
            pkg.contains("emmx") || pkg.contains("opera")

    /** 讀取目前畫面上的文字,判讀是否疑似詐騙;高風險就立即跳通知。 */
    private fun scanScreenForScam(root: AccessibilityNodeInfo, pkg: String) {
        val sb = StringBuilder()
        collectText(root, sb, 0)
        if (sb.length < 12) return
        val text = sb.toString()
        val sig = text.hashCode()
        val now = System.currentTimeMillis()
        if (sig == lastScamSig && now - lastScamTime < 8000) return

        val v = ScamDetector.check(text)
        if (v.level == ScamDetector.Level.HIGH) {
            lastScamSig = sig
            lastScamTime = now
            Notifier.warnScam(this, appLabel(pkg), v.reasons.firstOrNull() ?: "疑似詐騙內容")
        }
    }

    private fun collectText(node: AccessibilityNodeInfo?, sb: StringBuilder, depth: Int) {
        if (node == null || depth > 40 || sb.length > 4000) return
        node.text?.let { if (it.isNotBlank()) sb.append(it).append(' ') }
        for (i in 0 until node.childCount) collectText(node.getChild(i), sb, depth + 1)
    }

    private fun appLabel(pkg: String): String = runCatching {
        val pm = packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
    }.getOrDefault(pkg)

    private fun handleUrl(url: String) {
        val now = System.currentTimeMillis()
        if (url == lastChecked && now - lastTime < 4000) return
        lastChecked = url
        lastTime = now

        val result = UrlChecker.check(url)
        if (result.verdict == UrlVerdict.DANGEROUS) {
            Notifier.warnPhishing(this, result.host)
        }
    }

    private fun findUrlInBar(root: AccessibilityNodeInfo): String? {
        for (id in urlBarIds) {
            val nodes = root.findAccessibilityNodeInfosByViewId(id)
            if (!nodes.isNullOrEmpty()) {
                val text = nodes[0].text?.toString()
                if (!text.isNullOrBlank()) return text
            }
        }
        return null
    }

    /** 後備方案:在畫面節點中找出看起來像網址的文字。 */
    private fun findUrlLikeText(node: AccessibilityNodeInfo?): String? {
        node ?: return null
        val t = node.text?.toString()
        if (t != null && looksLikeUrl(t)) return t
        for (i in 0 until node.childCount) {
            val r = findUrlLikeText(node.getChild(i))
            if (r != null) return r
        }
        return null
    }

    private fun looksLikeUrl(s: String): Boolean {
        val v = s.trim()
        if (v.contains(' ')) return false
        return v.startsWith("http://") || v.startsWith("https://") ||
            Regex("""^[\w.-]+\.[a-z]{2,}(/.*)?$""", RegexOption.IGNORE_CASE).matches(v)
    }

    override fun onInterrupt() {}

    override fun onServiceConnected() {
        super.onServiceConnected()
        Notifier.ensureChannels(this)
    }
}
