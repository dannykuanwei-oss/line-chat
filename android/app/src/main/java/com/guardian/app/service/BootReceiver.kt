package com.guardian.app.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.VpnService
import com.guardian.app.Prefs

/** 開機後,如果使用者先前開啟了即時防護 / VPN 攔截,就自動把服務再啟動起來。 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (Prefs.isRealtimeOn(context)) {
            RealtimeGuardService.start(context)
        }
        if (Prefs.isVpnOn(context) && VpnService.prepare(context) == null) {
            DnsGuardVpnService.start(context)
        }
    }
}
