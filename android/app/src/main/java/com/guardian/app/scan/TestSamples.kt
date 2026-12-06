package com.guardian.app.scan

import android.content.Context
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.SecureRandom

/**
 * 產生「無害的測試樣本」,用來驗證防毒能不能正確辨識各類威脅特徵。
 *
 * ⚠️ 這些全部是假的、無害的檔案:沒有任何惡意程式碼、不會執行、不會傷害手機,
 * 只是「長得像」病毒特徵(假勒索副檔名、假勒索信、改錯副檔名的亂碼、偽裝的假 APK…)。
 * 這是資安界測試防毒的標準做法(類似 EICAR 測試檔的概念)。
 *
 * 寫在 App 自己的外部目錄(getExternalFilesDir),免特殊權限;掃完可一鍵刪除。
 */
object TestSamples {

    const val DIR_NAME = "guardian-test"

    /** 建立全套測試樣本,回傳存放的資料夾。 */
    fun create(context: Context): File {
        val dir = File(context.getExternalFilesDir(null), DIR_NAME)
        dir.mkdirs()
        // 清掉上次的樣本,避免累積
        dir.listFiles()?.forEach { runCatching { it.delete() } }

        val rnd = SecureRandom()
        fun random(n: Int): ByteArray = ByteArray(n).also { rnd.nextBytes(it) }

        // 1) 健康的 JPEG(正確的檔頭 + 低亂度內容)→ 應判為「健康」,不該誤報
        val jpg = ByteArrayOutputStream()
        jpg.write(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte()))
        jpg.write("JFIF".toByteArray())
        jpg.write(ByteArray(3000) { 0x20.toByte() }) // 重複空白,低亂度
        writeBytes(dir, "正常照片.jpg", jpg.toByteArray())

        // 2) 已知勒索副檔名(.locked)+ 亂碼內容 → 應判為「疑似加密」
        writeBytes(dir, "我的文件.docx.locked", random(4096))

        // 3) 自稱 .jpg 但內容是高亂度亂碼(檔頭不符)→ 標靶辨識:應判為「疑似加密」
        writeBytes(dir, "假裝成照片.jpg", random(4096))

        // 4) 假的勒索信(純文字,含 decrypt/ransom 字樣)→ 應判為「勒索信」
        writeText(
            dir, "HOW_TO_DECRYPT_FILES.txt",
            "[測試用假勒索信,無害]\nYour files have been encrypted.\n" +
                "To decrypt and recover your files you must pay...\n" +
                "(這是測試樣本,不是真的勒索訊息)"
        )

        // 5) 偽裝成 PDF 的假「安裝檔」(雙重副檔名)→ 應判為「可疑」
        writeText(dir, "發票.pdf.apk", "這是無害的測試檔,不是真的 APK,不會安裝任何東西。")

        // 6) 可執行腳本 → 應判為「可疑」
        writeText(dir, "測試腳本.sh", "#!/bin/sh\necho hello test\n")

        // 7) 未知副檔名 + 高亂度亂碼 → 應判為「可疑(高亂度)」
        writeBytes(dir, "隨機資料.dat", random(4096))

        return dir
    }

    /** 刪除測試樣本資料夾。 */
    fun clear(context: Context) {
        val dir = File(context.getExternalFilesDir(null), DIR_NAME)
        dir.listFiles()?.forEach { runCatching { it.delete() } }
        runCatching { dir.delete() }
    }

    private fun writeBytes(dir: File, name: String, bytes: ByteArray) {
        runCatching { File(dir, name).writeBytes(bytes) }
    }

    private fun writeText(dir: File, name: String, text: String) {
        runCatching { File(dir, name).writeText(text) }
    }
}
