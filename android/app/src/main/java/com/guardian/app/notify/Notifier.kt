package com.guardian.app.notify

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.guardian.app.R
import com.guardian.app.RemovePromptActivity
import com.guardian.app.scan.AppRisk
import com.guardian.app.scan.RiskLevel

/** 統一管理通知頻道與發送。 */
object Notifier {

    const val CH_THREAT = "threat"
    const val CH_PHISH = "phishing"
    const val CH_SERVICE = "service"
    const val CH_VPN = "vpn_block"

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = context.getSystemService(NotificationManager::class.java)
        mgr.createNotificationChannel(
            NotificationChannel(CH_THREAT, "高風險 App 警告", NotificationManager.IMPORTANCE_HIGH)
        )
        mgr.createNotificationChannel(
            NotificationChannel(CH_PHISH, "釣魚網址警告", NotificationManager.IMPORTANCE_HIGH)
        )
        mgr.createNotificationChannel(
            NotificationChannel(CH_SERVICE, "即時防護運作中", NotificationManager.IMPORTANCE_LOW)
        )
        mgr.createNotificationChannel(
            NotificationChannel(CH_VPN, "已攔截惡意連線", NotificationManager.IMPORTANCE_DEFAULT)
        )
    }

    /** VPN 式攔截前景服務的常駐通知。 */
    fun vpnOngoing(context: Context): Notification =
        NotificationCompat.Builder(context, CH_SERVICE)
            .setSmallIcon(R.drawable.ic_shield)
            .setContentTitle("Antivirus Vaccine 釣魚攔截運作中")
            .setContentText("正在過濾惡意網域的連線")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    /** 攔下一次往惡意/釣魚網域的連線時通知。 */
    fun warnBlocked(context: Context, domain: String) {
        notify(
            context, CH_VPN, domain.hashCode(),
            "🛡️ 已攔截惡意連線",
            "$domain 在封鎖清單中,已阻止這次連線。"
        )
    }

    /** 即時防護前景服務的常駐通知。 */
    fun ongoing(context: Context): Notification =
        NotificationCompat.Builder(context, CH_SERVICE)
            .setSmallIcon(R.drawable.ic_shield)
            .setContentTitle("Antivirus Vaccine 即時防護運作中")
            .setContentText("正在監看新安裝的 App")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    /**
     * 偵測到剛安裝的高/中風險 App 時的警告。
     * 高風險:用全螢幕 intent 直接彈出系統「移除」視窗(背景也能叫起)。
     * 中風險:跳通知,點一下再前往移除。
     * 仍需使用者在系統視窗按確定——Android 不允許 App 靜默移除別的 App。
     */
    fun warnNewApp(context: Context, risk: AppRisk) {
        val removeIntent = Intent(context, RemovePromptActivity::class.java).apply {
            putExtra(RemovePromptActivity.EXTRA_PKG, risk.packageName)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val pi = PendingIntent.getActivity(context, risk.packageName.hashCode(), removeIntent, flags)
        val high = risk.level == RiskLevel.HIGH
        val lvl = if (high) "高風險" else "風險"
        val reason = risk.reasons.firstOrNull() ?: "要求可疑權限"
        val b = NotificationCompat.Builder(context, CH_THREAT)
            .setSmallIcon(R.drawable.ic_shield)
            .setContentTitle("新安裝的 App 有$lvl:${risk.label}")
            .setContentText(reason)
            .setStyle(NotificationCompat.BigTextStyle().bigText("$reason\n點此前往移除"))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .addAction(0, "移除", pi)
        if (high) b.setFullScreenIntent(pi, true)  // 高風險:自動彈出移除視窗
        try {
            NotificationManagerCompat.from(context).notify(("new" + risk.packageName).hashCode(), b.build())
        } catch (e: SecurityException) {
        }
    }

    fun warnApp(context: Context, title: String, text: String) {
        notify(context, CH_THREAT, 1001, title, text)
    }

    fun warnPhishing(context: Context, host: String) {
        notify(
            context, CH_PHISH, host.hashCode(),
            "⚠️ 偵測到可疑網站",
            "$host 疑似釣魚網站,建議立即關閉、不要輸入帳號密碼。"
        )
    }

    /** 螢幕上偵測到疑似詐騙內容(Gmail / LINE / 簡訊 / 任何 App)。 */
    fun warnScam(context: Context, source: String, reason: String) {
        notify(
            context, CH_PHISH, ("scam" + source + reason).hashCode(),
            "🚨 疑似詐騙!($source)",
            "$reason。別急著匯款、點連結或給驗證碼;可先向 165 反詐騙專線求證。"
        )
    }

    /** 可疑來電提醒。 */
    fun warnCall(context: Context, number: String, reason: String) {
        notify(
            context, CH_PHISH, ("call" + number).hashCode(),
            "📞 可疑來電:$number",
            "$reason。接到要求匯款 / 給驗證碼 / 操作 ATM 的電話,先掛斷並撥 165 求證。"
        )
    }

    private fun notify(context: Context, channel: String, id: Int, title: String, text: String) {
        val n = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_shield)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(id, n)
        } catch (e: SecurityException) {
            // 使用者未授予通知權限時忽略
        }
    }
}
