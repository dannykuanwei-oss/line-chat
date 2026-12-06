package com.guardian.app.vpn

import android.content.Context
import com.wireguard.android.backend.Backend
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.Config
import java.io.BufferedReader
import java.io.StringReader

/**
 * 遠端 VPN(WireGuard)管理。
 *
 * 讓 App 匯入使用者自己的 WireGuard 設定檔(.conf)連到外部 VPN 伺服器,
 * 把所有流量加密轉出去、隱藏真實 IP / 換出口國家。
 *
 * 伺服器要由使用者自備(向 VPN 服務商申請,或自架);本 App 不內建伺服器。
 * 連線、金鑰協商全由官方 WireGuard 函式庫在本機完成。
 */
object WgManager {

    const val TUNNEL_NAME = "guardian"

    private var backend: Backend? = null

    @Volatile
    var connected = false
        private set

    private val tunnel = object : Tunnel {
        override fun getName(): String = TUNNEL_NAME
        override fun onStateChange(newState: Tunnel.State) {
            connected = (newState == Tunnel.State.UP)
        }
    }

    private fun backend(ctx: Context): Backend =
        backend ?: GoBackend(ctx.applicationContext).also { backend = it }

    /** 連線。需在背景執行緒呼叫。成功回傳 null,失敗回傳錯誤訊息。 */
    fun connect(ctx: Context, confText: String, bypass: Set<String> = emptySet()): String? = try {
        val text = injectExcluded(confText, bypass)
        val config = Config.parse(BufferedReader(StringReader(text)))
        backend(ctx).setState(tunnel, Tunnel.State.UP, config)
        connected = true
        null
    } catch (e: Exception) {
        connected = false
        e.message ?: e.toString()
    }

    /** 把「略過 VPN」的 App 清單以 ExcludedApplications 插進設定檔的 [Interface] 區段。 */
    private fun injectExcluded(conf: String, bypass: Set<String>): String {
        if (bypass.isEmpty()) return conf
        if (conf.contains("ExcludedApplications", true) || conf.contains("IncludedApplications", true)) return conf
        val lines = conf.lines().toMutableList()
        val idx = lines.indexOfFirst { it.trim().equals("[Interface]", true) }
        if (idx < 0) return conf
        lines.add(idx + 1, "ExcludedApplications = " + bypass.joinToString(", "))
        return lines.joinToString("\n")
    }

    /** 中斷。需在背景執行緒呼叫。 */
    fun disconnect(ctx: Context): String? = try {
        backend(ctx).setState(tunnel, Tunnel.State.DOWN, null)
        connected = false
        null
    } catch (e: Exception) {
        e.message ?: e.toString()
    }

    /** 查詢目前狀態(背景執行緒)。 */
    fun refreshState(ctx: Context): Boolean = try {
        connected = backend(ctx).getState(tunnel) == Tunnel.State.UP
        connected
    } catch (e: Exception) {
        connected
    }
}
