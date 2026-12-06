package com.guardian.app

import android.content.Context

/** 簡單的偏好設定儲存。 */
object Prefs {
    private const val FILE = "guardian_prefs"
    private const val KEY_RT = "realtime_on"

    fun isRealtimeOn(c: Context): Boolean =
        c.getSharedPreferences(FILE, Context.MODE_PRIVATE).getBoolean(KEY_RT, false)

    fun setRealtime(c: Context, on: Boolean) =
        c.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putBoolean(KEY_RT, on).apply()
}
