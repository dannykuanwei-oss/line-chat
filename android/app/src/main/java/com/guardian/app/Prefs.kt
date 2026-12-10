package com.guardian.app

import android.content.Context

/** 簡單的偏好設定儲存。 */
object Prefs {
    private const val FILE = "guardian_prefs"
    private const val KEY_RT = "realtime_on"
    private const val KEY_VPN = "vpn_on"
    private const val KEY_WG_ON = "wg_on"
    private const val KEY_WG_CONF = "wg_conf"
    private const val KEY_ADBLOCK = "adblock_on"
    private const val KEY_BYPASS = "bypass_apps"
    private const val KEY_LICENSE = "license_key"

    private fun prefs(c: Context) = c.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun isRealtimeOn(c: Context): Boolean = prefs(c).getBoolean(KEY_RT, false)
    fun setRealtime(c: Context, on: Boolean) = prefs(c).edit().putBoolean(KEY_RT, on).apply()

    /** VPN 式釣魚攔截是否開啟。 */
    fun isVpnOn(c: Context): Boolean = prefs(c).getBoolean(KEY_VPN, false)
    fun setVpn(c: Context, on: Boolean) = prefs(c).edit().putBoolean(KEY_VPN, on).apply()

    /** 遠端 VPN(WireGuard)是否開啟。 */
    fun isRemoteVpnOn(c: Context): Boolean = prefs(c).getBoolean(KEY_WG_ON, false)
    fun setRemoteVpn(c: Context, on: Boolean) = prefs(c).edit().putBoolean(KEY_WG_ON, on).apply()

    /** 使用者匯入的 WireGuard 設定檔內容。 */
    fun wgConfig(c: Context): String = prefs(c).getString(KEY_WG_CONF, "") ?: ""
    fun setWgConfig(c: Context, conf: String) = prefs(c).edit().putString(KEY_WG_CONF, conf).apply()

    /** 是否一併封鎖廣告 / 追蹤器。 */
    fun isAdBlockOn(c: Context): Boolean = prefs(c).getBoolean(KEY_ADBLOCK, false)
    fun setAdBlock(c: Context, on: Boolean) = prefs(c).edit().putBoolean(KEY_ADBLOCK, on).apply()

    /** 分流:要「略過 VPN」的 App 套件名(這些 App 不走 VPN)。 */
    fun bypassApps(c: Context): Set<String> =
        prefs(c).getStringSet(KEY_BYPASS, emptySet())?.toHashSet() ?: emptySet()
    fun setBypassApps(c: Context, pkgs: Set<String>) =
        prefs(c).edit().putStringSet(KEY_BYPASS, HashSet(pkgs)).apply()

    /** 已啟用的授權碼(自家金流 + 序號方案用)。 */
    fun license(c: Context): String = prefs(c).getString(KEY_LICENSE, "") ?: ""
    fun setLicense(c: Context, key: String) = prefs(c).edit().putString(KEY_LICENSE, key).apply()
    fun clearLicense(c: Context) = prefs(c).edit().remove(KEY_LICENSE).apply()
}
