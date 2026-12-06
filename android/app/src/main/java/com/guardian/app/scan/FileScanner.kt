package com.guardian.app.scan

import android.content.Context
import android.net.Uri
import androidx.documentfile.provider.DocumentFile

data class RansomScanResult(
    val reports: List<FileReport>,
    val family: Family,
    val healthy: Int,
    val encrypted: Int,
    val notes: Int
)

/**
 * 掃描使用者選取的資料夾,對每個檔案做標靶辨識,再彙整出勒索病毒家族。
 * 透過 SAF(Storage Access Framework)讀取,只在使用者授權的資料夾內運作。
 */
object FileScanner {

    private const val MAX_FILES = 500
    private const val HEAD_BYTES = 16
    private const val SAMPLE_BYTES = 8192

    fun scanTree(context: Context, treeUri: Uri): RansomScanResult {
        val root = DocumentFile.fromTreeUri(context, treeUri)
        val reports = ArrayList<FileReport>()
        if (root != null) walk(context, root, reports)

        val healthy = reports.count { it.category == FileCategory.HEALTHY }
        val encrypted = reports.count { it.category == FileCategory.ENCRYPTED }
        val notes = reports.count { it.category == FileCategory.RANSOM_NOTE }
        val family = RansomwareDb.identify(reports)

        // 排序:加密檔與勒索信排前面
        val sorted = reports.sortedBy {
            when (it.category) {
                FileCategory.ENCRYPTED -> 0
                FileCategory.RANSOM_NOTE -> 1
                FileCategory.UNKNOWN -> 2
                FileCategory.HEALTHY -> 3
            }
        }
        return RansomScanResult(sorted, family, healthy, encrypted, notes)
    }

    private fun walk(context: Context, dir: DocumentFile, out: ArrayList<FileReport>) {
        if (out.size >= MAX_FILES) return
        for (child in dir.listFiles()) {
            if (out.size >= MAX_FILES) return
            if (child.isDirectory) {
                walk(context, child, out)
            } else {
                val name = child.name ?: continue
                val sample: ByteArray = try {
                    context.contentResolver.openInputStream(child.uri)?.use { ins ->
                        val buf = ByteArray(SAMPLE_BYTES)
                        val n = ins.read(buf)
                        if (n <= 0) ByteArray(0) else buf.copyOf(n)
                    } ?: ByteArray(0)
                } catch (e: Exception) {
                    continue
                }
                val head = sample.copyOf(minOf(HEAD_BYTES, sample.size))
                val entropy = FileTriage.entropyOf(sample)
                out.add(FileTriage.classify(name, head, entropy))
            }
        }
    }
}
