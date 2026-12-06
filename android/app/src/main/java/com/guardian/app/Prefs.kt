package com.guardian.app

import android.content.Context

/** 簡單的偏好設定儲存。 */
object Prefs {
    private const val FILE = "guardian_prefs"
    private const val KEY_RT = "realtime_on"
    private const val KEY_VPN = "vpn_on"

    private fun prefs(c: Context) = c.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun isRealtimeOn(c: Context): Boolean = prefs(c).getBoolean(KEY_RT, false)
    fun setRealtime(c: Context, on: Boolean) = prefs(c).edit().putBoolean(KEY_RT, on).apply()

    /** VPN 式釣魚攔截是否開啟。 */
    fun isVpnOn(c: Context): Boolean = prefs(c).getBoolean(KEY_VPN, false)
    fun setVpn(c: Context, on: Boolean) = prefs(c).edit().putBoolean(KEY_VPN, on).apply()
}
