package com.guardian.app.scan

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import androidx.core.content.ContextCompat
import androidx.documentfile.provider.DocumentFile
import java.io.File
import java.io.FileInputStream

data class RansomScanResult(
    val reports: List<FileReport>,
    val family: Family,
    val healthy: Int,
    val suspicious: Int,
    val encrypted: Int,
    val notes: Int,
    val scanned: Int
)

/**
 * 掃描手機檔案,對每個檔案做標靶辨識,找出可疑 APK、偽裝檔、可執行檔、
 * 被加密的檔案與勒索信,再彙整勒索病毒家族。
 *
 * 兩種模式:
 *  - scanAllStorage:掃描整支手機的共用儲存空間(需「所有檔案存取權」)
 *  - scanTree:掃描使用者用 SAF 選取的單一資料夾(免特殊權限)
 */
object FileScanner {

    private const val MAX_FILES = 3000
    private const val HEAD_BYTES = 16
    private const val SAMPLE_BYTES = 8192

    /** 是否已取得掃描整支手機所需的儲存權限。 */
    fun hasStorageAccess(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            ContextCompat.checkSelfPermission(
                context, Manifest.permission.READ_EXTERNAL_STORAGE
            ) == PackageManager.PERMISSION_GRANTED
        }
    }

    /** 掃描整支手機的共用儲存空間。 */
    fun scanAllStorage(context: Context): RansomScanResult {
        val reports = ArrayList<FileReport>()
        val root = Environment.getExternalStorageDirectory()
        if (root != null && root.canRead()) walkFile(root, reports)
        return summarize(reports)
    }

    /** 掃描指定的資料夾(java.io.File),用於測試樣本等 App 自己可讀的目錄。 */
    fun scanFolder(dir: File): RansomScanResult {
        val reports = ArrayList<FileReport>()
        if (dir.isDirectory && dir.canRead()) walkFile(dir, reports)
        return summarize(reports)
    }

    /**
     * 刪除一個掃描報告對應的檔案(用於「消滅」可疑的惡意安裝檔/執行檔)。
     * path 來自整機/資料夾掃描,uri 來自 SAF 選取的資料夾。成功回傳 true。
     */
    fun deleteReport(context: Context, report: FileReport): Boolean {
        return try {
            when {
                report.path != null -> File(report.path).delete()
                report.uri != null ->
                    DocumentFile.fromSingleUri(context, Uri.parse(report.uri))?.delete() ?: false
                else -> false
            }
        } catch (e: Exception) {
            false
        }
    }

    /** 掃描使用者選取的資料夾(SAF)。 */
    fun scanTree(context: Context, treeUri: Uri): RansomScanResult {
        val root = DocumentFile.fromTreeUri(context, treeUri)
        val reports = ArrayList<FileReport>()
        if (root != null) walkTree(context, root, reports)
        return summarize(reports)
    }

    private fun summarize(reports: List<FileReport>): RansomScanResult {
        val healthy = reports.count { it.category == FileCategory.HEALTHY }
        val suspicious = reports.count { it.category == FileCategory.SUSPICIOUS }
        val encrypted = reports.count { it.category == FileCategory.ENCRYPTED }
        val notes = reports.count { it.category == FileCategory.RANSOM_NOTE }
        val family = RansomwareDb.identify(reports)
        val sorted = reports.sortedBy {
            when (it.category) {
                FileCategory.ENCRYPTED -> 0
                FileCategory.RANSOM_NOTE -> 1
                FileCategory.SUSPICIOUS -> 2
                FileCategory.UNKNOWN -> 3
                FileCategory.HEALTHY -> 4
            }
        }
        return RansomScanResult(sorted, family, healthy, suspicious, encrypted, notes, reports.size)
    }

    // ---- 以 java.io.File 走訪整支手機 ----
    private fun walkFile(dir: File, out: ArrayList<FileReport>) {
        if (out.size >= MAX_FILES) return
        val kids = dir.listFiles() ?: return
        for (f in kids) {
            if (out.size >= MAX_FILES) return
            try {
                if (f.isDirectory) {
                    walkFile(f, out)
                } else if (f.isFile && f.canRead()) {
                    val sample = FileInputStream(f).use { ins ->
                        val buf = ByteArray(SAMPLE_BYTES)
                        val n = ins.read(buf)
                        if (n <= 0) ByteArray(0) else buf.copyOf(n)
                    }
                    val head = sample.copyOf(minOf(HEAD_BYTES, sample.size))
                    out.add(FileTriage.classify(f.name, head, FileTriage.entropyOf(sample))
                        .copy(path = f.absolutePath))
                }
            } catch (e: Exception) {
                // 讀不到的檔案/資料夾直接略過
            }
        }
    }

    // ---- 以 SAF DocumentFile 走訪選取的資料夾 ----
    private fun walkTree(context: Context, dir: DocumentFile, out: ArrayList<FileReport>) {
        if (out.size >= MAX_FILES) return
        for (child in dir.listFiles()) {
            if (out.size >= MAX_FILES) return
            if (child.isDirectory) {
                walkTree(context, child, out)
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
                out.add(FileTriage.classify(name, head, FileTriage.entropyOf(sample))
                    .copy(uri = child.uri.toString()))
            }
        }
    }
}
