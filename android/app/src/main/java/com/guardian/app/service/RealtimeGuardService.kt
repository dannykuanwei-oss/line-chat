package com.guardian.app.service

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.IBinder
import com.guardian.app.notify.Notifier
import com.guardian.app.scan.AppScanner
import com.guardian.app.scan.RiskLevel

/**
 * 即時防護:常駐前景服務,監看「新安裝的 App」。
 * 一有新 App 安裝,立刻評估它的權限;若為高/中風險,馬上跳通知警告並一鍵帶去移除。
 *
 * 用 runtime 註冊的 BroadcastReceiver 接收 PACKAGE_ADDED(前景服務讓程序保持存活)。
 * 這是第三方 App 能做到的最強防護;Android 不允許 App 自動靜默移除別的 App。
 */
class RealtimeGuardService : Service() {

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            if (intent.action != Intent.ACTION_PACKAGE_ADDED) return
            if (intent.getBooleanExtra(Intent.EXTRA_REPLACING, false)) return  // 只看「新安裝」,忽略更新
            val pkg = intent.data?.schemeSpecificPart ?: return
            if (pkg == ctx.packageName) return
            val risk = AppScanner.evaluatePackage(ctx, pkg) ?: return
            // 官方商店來源的中風險不打擾;高風險、或非官方來源的中風險才示警
            if (risk.level == RiskLevel.HIGH ||
                (risk.level == RiskLevel.MEDIUM && !risk.isTrustedSource)) {
                Notifier.warnNewApp(ctx, risk)
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Notifier.ensureChannels(this)
        startForeground(ONGOING_ID, Notifier.ongoing(this))
        val filter = IntentFilter(Intent.ACTION_PACKAGE_ADDED).apply { addDataScheme("package") }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(receiver, filter)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        super.onDestroy()
        try { unregisterReceiver(receiver) } catch (e: Exception) {}
    }

    companion object {
        const val ONGOING_ID = 2001
        fun start(ctx: Context) {
            val i = Intent(ctx, RealtimeGuardService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i) else ctx.startService(i)
        }
        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, RealtimeGuardService::class.java))
        }
    }
}
