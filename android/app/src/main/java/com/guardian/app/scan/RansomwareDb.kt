package com.guardian.app.scan

/**
 * 勒索病毒家族辨識 + 已知弱點/免費解密工具(「解藥」)查詢。
 *
 * 這是「找解藥」的真實、合法版本:辨識出是哪一隻勒索病毒,
 * 再查這個家族有沒有「已被資安社群公開的弱點或免費解密工具」。
 * 有些設計不良的勒索病毒確實有 bug,就能免費救回檔案;
 * 設計嚴謹的(如用對的 AES+RSA)則無法破解,只能靠備份還原。
 *
 * ⚠️ 本 App 不會、也做不到「自己破解任意勒索病毒」——那是不可能的。
 * 我們做的是:辨識家族 → 指向官方/資安社群釋出的「免費正版解藥」。
 */
data class Family(
    val name: String,
    val decryptorAvailable: Boolean,
    val note: String,
    /** 對應的官方/免費解藥(或進一步比對)網址。 */
    val url: String
)

object RansomwareDb {

    /** No More Ransom 計畫:全球執法 + 資安廠商合作的免費解藥資料庫。 */
    const val NO_MORE_RANSOM = "https://www.nomoreransom.org/"
    private const val NMR_TOOLS = "https://www.nomoreransom.org/en/decryption-tools.html"
    private const val NMR_SHERIFF = "https://www.nomoreransom.org/crypto-sheriff.php"
    private const val EMSISOFT_DJVU = "https://www.emsisoft.com/en/ransomware-decryption/stop-djvu/"

    // 以「加密副檔名」對應到家族
    private val BY_EXT = mapOf(
        "wncry" to "WannaCry", "wcry" to "WannaCry",
        "locky" to "Locky", "zepto" to "Locky", "odin" to "Locky",
        "vvv" to "TeslaCrypt", "ecc" to "TeslaCrypt", "ezz" to "TeslaCrypt", "micro" to "TeslaCrypt",
        "cerber" to "Cerber",
        "djvu" to "STOP/Djvu", "stop" to "STOP/Djvu",
        "phobos" to "Phobos", "ryk" to "Ryuk",
        "crab" to "GandCrab", "sage" to "Sage"
    )

    private val FAMILIES = mapOf(
        "WannaCry" to Family("WannaCry", true,
            "部分情況可用 wanakiwi/wannakey 從記憶體搶救金鑰(需未重開機)。", NMR_TOOLS),
        "TeslaCrypt" to Family("TeslaCrypt", true,
            "作者已公開主金鑰,有免費官方解密工具可完整還原。", NMR_TOOLS),
        "GandCrab" to Family("GandCrab", true,
            "No More Ransom 提供多版本免費解密工具。", NMR_TOOLS),
        "STOP/Djvu" to Family("STOP/Djvu", true,
            "離線金鑰加密的檔案可用 Emsisoft 解密工具還原(線上金鑰則不行)。", EMSISOFT_DJVU),
        "Sage" to Family("Sage", true,
            "No More Ransom 提供 Sage 的免費解密工具。", NMR_TOOLS),
        "Locky" to Family("Locky", false,
            "加密嚴謹,目前沒有免費解密工具,只能靠乾淨備份還原。", NMR_SHERIFF),
        "Cerber" to Family("Cerber", false,
            "新版無已知弱點,無法破解,只能靠備份還原。", NMR_SHERIFF),
        "Phobos" to Family("Phobos", false,
            "無已知通用解法,只能靠備份還原。", NMR_SHERIFF),
        "Ryuk" to Family("Ryuk", false,
            "針對性攻擊、加密嚴謹,無免費解法。", NMR_SHERIFF)
    )

    private val UNKNOWN = Family("未知家族", false,
        "無法辨識家族。建議用 No More Ransom 的 Crypto Sheriff 上傳樣本比對," +
            "並保留檔案等待未來可能釋出的解密工具。", NMR_SHERIFF)

    fun identify(reports: List<FileReport>): Family {
        // 從加密檔副檔名找家族
        for (r in reports) {
            val ext = r.name.lowercase().substringAfterLast('.', "")
            BY_EXT[ext]?.let { return FAMILIES[it] ?: UNKNOWN }
        }
        // 從勒索信檔名找線索
        for (r in reports) {
            if (r.category == FileCategory.RANSOM_NOTE) {
                val n = r.name.lowercase()
                if (n.contains("_readme")) return FAMILIES["STOP/Djvu"]!!
            }
        }
        return UNKNOWN
    }

    /**
     * 手動查「解藥」:輸入可以是加密副檔名(.locky / locky)、
     * 整個被加密的檔名(photo.jpg.wncry)、勒索信檔名(_readme.txt)或家族名稱。
     * 對不到已知家族時回傳 null,UI 再引導去 No More Ransom 比對。
     */
    fun lookup(input: String): Family? {
        val q = input.trim().lowercase().trimStart('.', '*', ' ')
        if (q.isEmpty()) return null
        val ext = q.substringAfterLast('.', q)
        BY_EXT[ext]?.let { return FAMILIES[it] }
        BY_EXT[q]?.let { return FAMILIES[it] }
        // 勒索信關鍵字
        if (q.contains("_readme")) return FAMILIES["STOP/Djvu"]
        // 直接打家族名稱
        for ((name, fam) in FAMILIES) {
            val nl = name.lowercase()
            if (q == nl || q.contains(nl) || nl.contains(q)) return fam
        }
        return null
    }

    /** 查不到家族時,給一個「未知」結果(帶 Crypto Sheriff 連結)讓 UI 顯示。 */
    fun unknown(): Family = UNKNOWN
}
