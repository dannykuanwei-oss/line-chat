package com.guardian.app.scan

import kotlin.math.ln

enum class FileCategory { HEALTHY, SUSPICIOUS, ENCRYPTED, RANSOM_NOTE, UNKNOWN }

data class FileReport(
    val name: String,
    val category: FileCategory,
    val detail: String,
    val entropy: Double,
    val path: String? = null,   // java.io.File 絕對路徑(可直接刪)
    val uri: String? = null     // SAF document uri 字串(可透過 DocumentFile 刪)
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
        "locked", "crypted", "wncry", "wcry",
        "locky", "zepto", "odin", "cerber", "vvv", "ecc", "ezz", "micro",
        "ryk", "phobos", "djvu", "pays", "crab", "sage", "wallet"
    )

    // 這些副檔名本來就是「已壓縮/已編碼」的檔案,亂度接近 8 是正常現象,不該被當成加密
    private val HIGH_ENTROPY_NORMAL = listOf(
        "mp4", "mkv", "mov", "avi", "webm", "m4v", "3gp", "ts",
        "mp3", "aac", "flac", "ogg", "opus", "wma", "m4a",
        "jpg", "jpeg", "png", "gif", "webp", "heic", "heif",
        "zip", "7z", "gz", "bz2", "xz", "rar", "tgz", "tar",
        "apk", "jar", "iso", "dmg", "mobi", "epub"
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
            return FileReport(name, FileCategory.ENCRYPTED, "副檔名「.$ext」是已知勒索病毒常用的加密標記", entropy)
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
            return when {
                match ->
                    FileReport(name, FileCategory.HEALTHY, "檔案開頭符合 .$ext 格式,內容完整", entropy)
                // 結構化檔(圖片/文件)卻是高亂度亂碼 → 典型被加密特徵(也可能是改名或損毀)
                entropy >= 7.9 ->
                    FileReport(name, FileCategory.ENCRYPTED,
                        "自稱 .$ext 但內容是高亂度亂碼(entropy ${fmt(entropy)})," +
                            "符合被加密的特徵(也可能是被改名或檔案損毀)", entropy)
                // 不符但非高亂度 → 多半是改名/損毀,不急著當成病毒
                else ->
                    FileReport(name, FileCategory.SUSPICIOUS,
                        "內容與 .$ext 格式不符,可能是被改過副檔名或檔案損毀(未必是病毒)", entropy)
            }
        }

        // 4) 未知副檔名
        //   先排除「本來就高亂度」的壓縮/影音檔,避免誤判
        if (HIGH_ENTROPY_NORMAL.contains(ext)) {
            return FileReport(name, FileCategory.HEALTHY,
                "已壓縮/編碼的檔案(.$ext),高亂度屬正常,非加密", entropy)
        }
        //   亂度極高且不是已知壓縮格式 → 提醒,但明講未必是病毒
        if (entropy >= 7.95 && head.isNotEmpty()) {
            return FileReport(name, FileCategory.SUSPICIOUS,
                "內容幾乎完全隨機(entropy ${fmt(entropy)})。壓縮檔或加密檔都會這樣," +
                    "若你認得這個檔案就沒關係;不認得才需留意", entropy)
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
