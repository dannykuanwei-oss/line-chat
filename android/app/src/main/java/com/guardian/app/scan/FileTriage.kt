package com.guardian.app.scan

import kotlin.math.ln

enum class FileCategory { HEALTHY, SUSPICIOUS, ENCRYPTED, RANSOM_NOTE, UNKNOWN }

data class FileReport(
    val name: String,
    val category: FileCategory,
    val detail: String,
    val entropy: Double
)

/**
 * 「標靶辨識」核心:判斷一個檔案是健康的照片/文件,還是被勒索病毒加密過的檔案。
 *
 * 原理(全部離線、不上傳):
 *  1. 比對檔案開頭的「魔術數字(magic bytes)」與副檔名自稱的類型是否相符。
 *     正常 JPEG 一定以 FF D8 FF 開頭;若副檔名是 .jpg 卻不是,通常已被加密/破壞。
 *  2. 檢查是否為已知的勒索病毒副檔名(.locked / .crypt …)。
 *  3. 計算資訊熵(entropy):加密資料接近 8.0(完全隨機),可輔助佐證。
 *  4. 辨識勒索病毒留下的「勒索信」檔名。
 */
object FileTriage {

    // 副檔名 -> 該類型檔案開頭應有的魔術數字(多組擇一符合即可)
    private val MAGIC: Map<String, List<ByteArray>> = mapOf(
        "jpg" to listOf(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte())),
        "jpeg" to listOf(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte())),
        "png" to listOf(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)),
        "gif" to listOf("GIF8".toByteArray()),
        "bmp" to listOf("BM".toByteArray()),
        "pdf" to listOf("%PDF".toByteArray()),
        "mp3" to listOf("ID3".toByteArray(), byteArrayOf(0xFF.toByte(), 0xFB.toByte())),
        "zip" to listOf(byteArrayOf(0x50, 0x4B, 0x03, 0x04)),
        "docx" to listOf(byteArrayOf(0x50, 0x4B, 0x03, 0x04)),
        "xlsx" to listOf(byteArrayOf(0x50, 0x4B, 0x03, 0x04))
    )

    private val RANSOM_EXT = listOf(
        "locked", "crypt", "crypted", "encrypted", "enc", "wncry", "wcry",
        "locky", "zepto", "odin", "cerber", "vvv", "ecc", "ezz", "micro",
        "ryk", "phobos", "djvu", "stop", "pays", "crab", "sage", "wallet"
    )

    private val RANSOM_NOTE_HINTS = listOf(
        "decrypt", "how_to", "howto", "readme", "_readme", "recover",
        "restore", "help_", "unlock", "ransom", "!!!", "@_readme"
    )

    // 安裝檔
    private val APK_EXT = listOf("apk", "xapk", "apks", "apkm")
    // 可執行檔 / 腳本
    private val EXEC_EXT = listOf("sh", "bash", "dex", "so", "elf", "bin", "run", "exe", "bat", "cmd", "scr", "com", "msi", "jar", "vbs", "ps1")
    // 常見正常檔案類型(用於偵測雙重副檔名偽裝)
    private val SAFE_EXT = listOf("jpg", "jpeg", "png", "gif", "bmp", "pdf", "mp3", "mp4", "txt", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "zip")

    fun classify(name: String, head: ByteArray, entropy: Double): FileReport {
        val lower = name.lowercase()
        val ext = lower.substringAfterLast('.', "")

        // 1) 勒索信
        if ((ext == "txt" || ext == "html" || ext == "hta" || ext.isEmpty()) &&
            RANSOM_NOTE_HINTS.any { lower.contains(it) }
        ) {
            return FileReport(name, FileCategory.RANSOM_NOTE, "疑似勒索病毒留下的勒索訊息檔", entropy)
        }

        // 2) 已知勒索病毒副檔名
        if (RANSOM_EXT.contains(ext)) {
            return FileReport(name, FileCategory.ENCRYPTED, "副檔名「.$ext」是已知勒索病毒加密標記", entropy)
        }

        // 2.5) 偽裝檔(雙重副檔名)/ 安裝檔 / 可執行檔
        val parts = lower.split('.')
        if (parts.size >= 3 && SAFE_EXT.contains(parts[parts.size - 2]) &&
            (APK_EXT.contains(ext) || EXEC_EXT.contains(ext))
        ) {
            return FileReport(name, FileCategory.SUSPICIOUS, "雙重副檔名,疑似偽裝成一般檔案的安裝檔/執行檔", entropy)
        }
        if (APK_EXT.contains(ext)) {
            return FileReport(name, FileCategory.SUSPICIOUS, "安裝檔 (.$ext) — 請確認來源,切勿安裝來路不明的 App", entropy)
        }
        if (EXEC_EXT.contains(ext)) {
            return FileReport(name, FileCategory.SUSPICIOUS, "可執行檔/腳本 (.$ext) — 非一般使用者檔案,請留意", entropy)
        }

        // 3) 內容 vs 自稱類型 不符(標靶辨識主力)
        val expected = MAGIC[ext]
        if (expected != null) {
            val match = expected.any { startsWith(head, it) }
            return if (match) {
                FileReport(name, FileCategory.HEALTHY, "檔案開頭符合 .$ext 格式,內容完整", entropy)
            } else {
                val hint = if (entropy >= 7.5) "內容為高度隨機資料(entropy ${fmt(entropy)}),特徵等同被加密" else "內容與 .$ext 格式不符,可能已被加密或損毀"
                FileReport(name, FileCategory.ENCRYPTED, "自稱 .$ext,實際內容不符 — $hint", entropy)
            }
        }

        // 4) 未知副檔名:用熵輔助判斷
        if (entropy >= 7.9 && head.isNotEmpty()) {
            return FileReport(name, FileCategory.ENCRYPTED, "內容幾乎完全隨機(entropy ${fmt(entropy)}),高度疑似被加密", entropy)
        }

        return FileReport(name, FileCategory.UNKNOWN, "無法判定的檔案類型", entropy)
    }

    /** Shannon entropy,0~8;越接近 8 越隨機(加密/壓縮資料的特徵)。 */
    fun entropyOf(bytes: ByteArray): Double {
        if (bytes.isEmpty()) return 0.0
        val counts = IntArray(256)
        for (b in bytes) counts[b.toInt() and 0xFF]++
        var e = 0.0
        val n = bytes.size.toDouble()
        for (c in counts) if (c > 0) {
            val p = c / n
            e -= p * (ln(p) / ln(2.0))
        }
        return e
    }

    private fun startsWith(data: ByteArray, prefix: ByteArray): Boolean {
        if (data.size < prefix.size) return false
        for (i in prefix.indices) if (data[i] != prefix[i]) return false
        return true
    }

    private fun fmt(d: Double) = String.format("%.2f", d)
}
