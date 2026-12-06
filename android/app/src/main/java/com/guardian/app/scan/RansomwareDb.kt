package com.guardian.app.scan

/**
 * 勒索病毒家族辨識 + 已知弱點/免費解密工具查詢。
 *
 * 這是「找漏洞」的真實、合法版本:辨識出是哪一隻勒索病毒,
 * 再查這個家族有沒有「已被資安社群公開的弱點或免費解密工具」。
 * 有些設計不良的勒索病毒確實有 bug,就能免費救回檔案;
 * 設計嚴謹的(如用對的 AES+RSA)則無法破解,只能靠備份還原。
 *
 * 真實產品可改為即時查詢 No More Ransom 計畫的資料庫。
 */
data class Family(
    val name: String,
    val decryptorAvailable: Boolean,
    val note: String
)

object RansomwareDb {

    // 以「加密副檔名」或「勒索信關鍵字」對應到家族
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
            "部分情況可用 wanakiwi/wannakey 從記憶體搶救金鑰(需未重開機)。"),
        "TeslaCrypt" to Family("TeslaCrypt", true,
            "作者已公開主金鑰,有免費官方解密工具可完整還原。"),
        "GandCrab" to Family("GandCrab", true,
            "No More Ransom 提供多版本免費解密工具。"),
        "STOP/Djvu" to Family("STOP/Djvu", true,
            "離線金鑰加密的檔案可用 Emsisoft 解密工具還原(線上金鑰則不行)。"),
        "Locky" to Family("Locky", false,
            "加密嚴謹,目前沒有免費解密工具,只能靠乾淨備份還原。"),
        "Cerber" to Family("Cerber", false,
            "新版無已知弱點,無法破解,只能靠備份還原。"),
        "Phobos" to Family("Phobos", false,
            "無已知通用解法,只能靠備份還原。"),
        "Ryuk" to Family("Ryuk", false,
            "針對性攻擊、加密嚴謹,無免費解法。")
    )

    private val UNKNOWN = Family("未知家族", false,
        "無法辨識家族。建議上傳樣本到 ID Ransomware / No More Ransom 進一步比對,並保留檔案等待未來可能釋出的解密工具。")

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
}
