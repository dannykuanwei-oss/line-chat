package com.guardian.app.scam

/**
 * 詐騙內容判讀(離線啟發式)。
 *
 * 給一段文字(螢幕上的訊息、簡訊內容…),依常見詐騙話術特徵算分:
 * 誘餌字詞(中獎/退稅/帳號異常…)+ 要求動作(匯款/輸入/點連結)+ 索取個資(驗證碼/密碼)。
 * 全部在本機完成,不上傳任何內容。
 */
object ScamDetector {

    enum class Level { HIGH, SUSPICIOUS, CLEAN }
    data class Verdict(val level: Level, val score: Int, val reasons: List<String>)

    // 詐騙常見誘餌 / 情境字詞(中、英)
    private val STRONG = listOf(
        "中獎", "您中獎", "恭喜您", "退稅", "退款", "帳戶異常", "帳號異常", "帳戶凍結", "凍結",
        "解除凍結", "解除限制", "監管帳戶", "安全帳戶", "檢警", "地檢署", "涉及洗錢", "通緝",
        "健保局", "包裹", "海關", "補稅", "欠費", "停話", "保證獲利", "穩賺", "飆股", "內線",
        "老師帶單", "帶你賺", "加賴", "加line", "加賴id", "私訊我", "一對一", "投資", "虛擬貨幣",
        "usdt", "比特幣", "點擊連結", "點此", "點我", "輸入帳號", "輸入密碼", "提供驗證碼",
        "otp", "一次性密碼", "遠端協助", "anydesk", "teamviewer", "解除分期", "分期設定錯誤",
        "操作atm", "工本費", "手續費", "帳號將被停用", "限時", "立即處理", "逾期", "緊急",
        "你的帳號", "重新驗證", "帳戶安全", "winner", "prize", "verify your account",
        "bitcoin", "gift card", "urgent", "suspended", "click the link", "confirm your"
    )

    // 要求動作的字詞
    private val ACTION = listOf(
        "匯款", "轉帳", "付款", "繳費", "輸入", "提供", "點", "下載", "安裝",
        "聯繫客服", "撥打", "回撥", "填寫", "登入", "驗證"
    )

    private val URL_RE = Regex(
        """https?://|[a-z0-9.-]+\.(com|net|org|xyz|top|cc|link|info|co|vip|club|site|online|tw|cn)(/|\b)""",
        RegexOption.IGNORE_CASE
    )

    fun check(text: String): Verdict {
        if (text.isBlank()) return Verdict(Level.CLEAN, 0, emptyList())
        val t = text.lowercase()
        var score = 0
        val reasons = ArrayList<String>()

        val hits = STRONG.filter { t.contains(it.lowercase()) }.distinct()
        if (hits.isNotEmpty()) {
            score += hits.size * 2
            reasons.add("含詐騙常見字詞:" + hits.take(4).joinToString("、"))
        }

        val hasUrl = URL_RE.containsMatchIn(t)
        if (hasUrl) {
            score += 1
            reasons.add("訊息含連結 — 小心假冒官網的釣魚頁")
        }

        val actionHit = ACTION.any { t.contains(it) }
        if (actionHit && (hits.isNotEmpty() || hasUrl)) {
            score += 2
            reasons.add("要求你操作(匯款 / 輸入 / 點擊 / 下載)— 詐騙常見手法")
        }

        if (t.contains("驗證碼") || t.contains("otp") || t.contains("一次性密碼") || t.contains("密碼")) {
            score += 2
            reasons.add("要你提供驗證碼 / 密碼 — 正規銀行、客服絕不會這樣要")
        }

        val level = when {
            score >= 5 -> Level.HIGH
            score >= 2 -> Level.SUSPICIOUS
            else -> Level.CLEAN
        }
        if (reasons.isEmpty()) reasons.add("未發現明顯詐騙特徵")
        return Verdict(level, score, reasons)
    }
}
