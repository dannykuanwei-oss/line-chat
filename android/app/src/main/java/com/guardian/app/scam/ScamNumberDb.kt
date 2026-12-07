package com.guardian.app.scam

/**
 * 來電號碼的詐騙特徵判讀(啟發式,非完整資料庫)。
 *
 * 真正完整的詐騙號碼資料庫需要持續更新的雲端服務;這裡用「號碼特徵」做提醒:
 * 隱藏號碼、非本國的國際來電、極短的改號碼等,都是詐騙常見樣式。
 */
object ScamNumberDb {

    /** 回傳(是否可疑, 原因)。 */
    fun assess(rawNumber: String): Pair<Boolean, String> {
        val n = rawNumber.replace(" ", "").replace("-", "").trim()
        if (n.isEmpty() || n.equals("unknown", true)) {
            return true to "隱藏 / 未顯示號碼來電 — 詐騙常見"
        }
        if (n.startsWith("+") && !n.startsWith("+886")) {
            return true to "國際來電($n)— 假冒親友、客服、投資的詐騙常用"
        }
        if (n.length in 1..5) {
            return true to "極短號碼($n)— 可能是網路改號 / 偽冒"
        }
        if (n.startsWith("+886") && n.length > 13) {
            return true to "號碼格式異常 — 可能經過改號"
        }
        return false to "號碼無明顯詐騙特徵(但仍請留意內容)"
    }
}
