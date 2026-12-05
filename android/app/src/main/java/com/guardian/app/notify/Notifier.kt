package com.guardian.app.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.guardian.app.R

/** 統一管理通知頻道與發送。 */
object Notifier {

    const val CH_THREAT = "threat"
    const val CH_PHISH = "phishing"

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = context.getSystemService(NotificationManager::class.java)
        mgr.createNotificationChannel(
            NotificationChannel(CH_THREAT, "高風險 App 警告", NotificationManager.IMPORTANCE_HIGH)
        )
        mgr.createNotificationChannel(
            NotificationChannel(CH_PHISH, "釣魚網址警告", NotificationManager.IMPORTANCE_HIGH)
        )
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
