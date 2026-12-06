package com.guardian.app.scan

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build

/**
 * 真正掃描手機上已安裝的 App。
 *
 * 作法:透過 PackageManager 取得每個 App「宣告要求的權限」與「安裝來源」,
 * 依照常見惡意程式的特徵加權算出風險分數。全部在本機離線完成,不上傳任何資料。
 */
object AppScanner {

    // 高風險權限:竊取簡訊/通話、偷裝程式、畫面覆蓋(常用於詐騙覆蓋層)
    private val HIGH = mapOf(
        "android.permission.READ_SMS" to "可讀取你的簡訊(常用來竊取驗證碼 OTP)",
        "android.permission.RECEIVE_SMS" to "可攔截收到的簡訊",
        "android.permission.SEND_SMS" to "可自動發送簡訊(可能產生費用)",
        "android.permission.READ_CALL_LOG" to "可讀取通話紀錄",
        "android.permission.PROCESS_OUTGOING_CALLS" to "可監看/攔截撥出的電話",
        "android.permission.REQUEST_INSTALL_PACKAGES" to "可自行安裝其他 App(木馬下載器常見行為)",
        "android.permission.SYSTEM_ALERT_WINDOW" to "可覆蓋在其他 App 上方(詐騙假畫面常用)"
    )

    // 中風險權限:隱私敏感,但正常 App 也可能合理使用
    private val MEDIUM = mapOf(
        "android.permission.READ_CONTACTS" to "可讀取通訊錄",
        "android.permission.RECORD_AUDIO" to "可使用麥克風錄音",
        "android.permission.CAMERA" to "可使用相機",
        "android.permission.ACCESS_FINE_LOCATION" to "可取得精確定位",
        "android.permission.READ_PHONE_STATE" to "可讀取裝置識別碼/電話狀態",
        "android.permission.READ_EXTERNAL_STORAGE" to "可讀取儲存空間檔案"
    )

    private const val PLAY_STORE = "com.android.vending"

    // 官方 / 主流 App 商店:這些來源已經過商店審查,風險較低,不會被標成高風險
    private val TRUSTED_STORES = setOf(
        "com.android.vending",             // Google Play
        "com.google.android.feedback",     // Google Play(舊)
        "com.sec.android.app.samsungapps", // 三星 Galaxy Store
        "com.amazon.venezia",              // Amazon Appstore
        "com.huawei.appmarket",            // 華為 AppGallery
        "com.xiaomi.market",               // 小米 GetApps
        "com.xiaomi.mipicks",
        "com.heytap.market",               // OPPO
        "com.oppo.market",
        "com.bbk.appstore",                // vivo
        "com.sec.android.easyMover",       // 三星轉移
        "org.fdroid.fdroid",               // F-Droid
        "com.aurora.store"                 // Aurora Store
    )

    fun scan(context: Context, includeSystem: Boolean = false): List<AppRisk> {
        val pm = context.packageManager
        val self = context.packageName
        val flags = PackageManager.GET_PERMISSIONS
        val packages: List<PackageInfo> = pm.getInstalledPackages(flags)

        val results = ArrayList<AppRisk>()
        for (pkg in packages) {
            val appInfo = pkg.applicationInfo ?: continue
            if (pkg.packageName == self) continue
            val isSystem = (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
            if (isSystem && !includeSystem) continue

            val risk = evaluate(context, pm, pkg, appInfo, isSystem)
            results.add(risk)
        }
        // 依風險等級排序(高風險在前,可信/官方商店沉到最後)
        fun rank(l: RiskLevel) = when (l) {
            RiskLevel.HIGH -> 0; RiskLevel.MEDIUM -> 1; RiskLevel.LOW -> 2; RiskLevel.TRUSTED -> 3
        }
        return results.sortedWith(
            compareBy<AppRisk> { rank(it.level) }
                .thenByDescending { it.score }
                .thenBy { it.label.lowercase() }
        )
    }

    /** 即時防護用:評估單一(剛安裝的)App 的風險。 */
    fun evaluatePackage(context: Context, packageName: String): AppRisk? {
        val pm = context.packageManager
        return try {
            val pkg = pm.getPackageInfo(packageName, PackageManager.GET_PERMISSIONS)
            val ai = pkg.applicationInfo ?: return null
            val isSystem = (ai.flags and ApplicationInfo.FLAG_SYSTEM) != 0
            evaluate(context, pm, pkg, ai, isSystem)
        } catch (e: Exception) {
            null
        }
    }

    private fun evaluate(
        context: Context,
        pm: PackageManager,
        pkg: PackageInfo,
        appInfo: ApplicationInfo,
        isSystem: Boolean
    ): AppRisk {
        val label = runCatching { pm.getApplicationLabel(appInfo).toString() }
            .getOrDefault(pkg.packageName)
        val requested = pkg.requestedPermissions?.toList() ?: emptyList()

        // 先判斷安裝來源:通過官方商店審核的一律視為可信
        val installer = installerOf(pm, pkg.packageName)
        val trustedSource = installer != null && TRUSTED_STORES.contains(installer)

        var score = 0
        val reasons = ArrayList<String>()
        // 可信來源:權限只用中性符號「列出來供參考」,不當成風險警示
        val hi = if (trustedSource) "•" else "⛔"
        val me = if (trustedSource) "•" else "⚠️"

        var highCount = 0
        for (p in requested) {
            HIGH[p]?.let { score += 3; highCount++; reasons.add("$hi $it") }
        }
        for (p in requested) {
            MEDIUM[p]?.let { score += 1; reasons.add("$me $it") }
        }

        // 同時要簡訊 + 覆蓋層 → 盜刷木馬典型組合(但官方商店 App 多為正當用途,如來電辨識,不計入)
        val criticalCombo = requested.contains("android.permission.READ_SMS") &&
            requested.contains("android.permission.SYSTEM_ALERT_WINDOW")
        if (criticalCombo && !trustedSource) {
            score += 3
            reasons.add("⛔ 同時要求「讀簡訊 + 畫面覆蓋」,是盜刷木馬的典型組合")
        }

        // 安裝來源說明 / 側載加權
        if (!isSystem) {
            when {
                trustedSource ->
                    reasons.add("✅ 來自官方商店($installer),已通過商店審核,視為可信")
                installer == null -> {
                    score += 2
                    reasons.add("⚠️ 無法確認安裝來源(可能為側載 APK)")
                }
                else -> {
                    score += 1
                    reasons.add("ℹ️ 安裝來源非主流商店($installer)")
                }
            }
        }

        // 側載 App 索取多項敏感權限才加權(官方商店 App 不計)
        if (highCount >= 3 && !trustedSource) {
            score += 2
            reasons.add("⚠️ 索取多項敏感權限,建議確認是否與用途相符")
        }

        val level = when {
            isSystem -> RiskLevel.TRUSTED
            trustedSource -> RiskLevel.TRUSTED   // 官方商店審核過 → 可信,不標風險
            score >= 6 -> RiskLevel.HIGH
            score >= 3 -> RiskLevel.MEDIUM
            else -> RiskLevel.LOW
        }
        if (reasons.isEmpty()) reasons.add("未命中常見高風險特徵;權限看起來正常")

        return AppRisk(
            label = label,
            packageName = pkg.packageName,
            level = level,
            score = score,
            reasons = reasons,
            isSystem = isSystem,
            installerName = installer,
            isTrustedSource = trustedSource
        )
    }

    private fun installerOf(pm: PackageManager, pkgName: String): String? {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                pm.getInstallSourceInfo(pkgName).installingPackageName
            } else {
                @Suppress("DEPRECATION")
                pm.getInstallerPackageName(pkgName)
            }
        } catch (e: Exception) {
            null
        }
    }
}
