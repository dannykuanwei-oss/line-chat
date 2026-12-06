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
import com.guardian.app.scan.AppRisk
import com.guardian.app.scan.RiskLevel

/** 統一管理通知頻道與發送。 */
object Notifier {

    const val CH_THREAT = "threat"
    const val CH_PHISH = "phishing"
    const val CH_SERVICE = "service"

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
    }

    /** 即時防護前景服務的常駐通知。 */
    fun ongoing(context: Context): Notification =
        NotificationCompat.Builder(context, CH_SERVICE)
            .setSmallIcon(R.drawable.ic_shield)
            .setContentTitle("守護者即時防護運作中")
            .setContentText("正在監看新安裝的 App")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    /** 偵測到剛安裝的高/中風險 App 時的警告(點擊可直接前往移除)。 */
    fun warnNewApp(context: Context, risk: AppRisk) {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${risk.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val pi = PendingIntent.getActivity(context, risk.packageName.hashCode(), intent, flags)
        val lvl = if (risk.level == RiskLevel.HIGH) "高風險" else "風險"
        val reason = risk.reasons.firstOrNull() ?: "要求可疑權限"
        val n = NotificationCompat.Builder(context, CH_THREAT)
            .setSmallIcon(R.drawable.ic_shield)
            .setContentTitle("新安裝的 App 有$lvl:${risk.label}")
            .setContentText(reason)
            .setStyle(NotificationCompat.BigTextStyle().bigText("$reason\n點此前往移除"))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .addAction(0, "前往移除", pi)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(("new" + risk.packageName).hashCode(), n)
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
