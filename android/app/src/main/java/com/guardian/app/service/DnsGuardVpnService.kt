package com.guardian.app.service

import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import com.guardian.app.Prefs
import com.guardian.app.notify.Notifier
import com.guardian.app.vpn.Blocklist
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import kotlin.concurrent.thread

/**
 * VPN 式即時攔截(DNS 過濾)。
 *
 * 在手機本機架一條本地 VPN,但「只」把 DNS 查詢導進來處理——其他所有流量
 * (開網頁、看影片…)完全不經過這裡,照常走原本的網路,速度不受影響。
 *
 * 流程:每個 DNS 查詢 → 取出要連的網域 → 若在封鎖清單內 → 直接回 NXDOMAIN
 * (等於這個網域「查無此站」,連都連不出去),並跳通知;否則轉給真正的 DNS
 * (1.1.1.1)解析,結果原封不動送回。
 *
 * 完全在本機完成,不蒐集、不上傳任何瀏覽內容。
 */
class DnsGuardVpnService : VpnService() {

    @Volatile private var running = false
    private var vpn: ParcelFileDescriptor? = null
    private var worker: Thread? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopVpn()
            stopSelf()
            return START_NOT_STICKY
        }
        if (!running) startVpn()
        return START_STICKY
    }

    private fun startVpn() {
        Notifier.ensureChannels(this)
        startForeground(NOTIF_ID, Notifier.vpnOngoing(this))
        Blocklist.ensureLoaded(this)
        // 清單太小就在背景抓一份公開釣魚清單(首次開啟時)
        if (Blocklist.count() < 50) {
            thread(start = true, name = "dns-guard-bootstrap") {
                runCatching { Blocklist.fetch(this, Prefs.isAdBlockOn(this)) }
            }
        }

        val b = Builder()
            .setSession("Antivirus Vaccine 釣魚攔截")
            .addAddress(VPN_ADDR, 32)
            .addDnsServer(VPN_DNS)       // 讓系統把 DNS 查詢送到我們的假 DNS
            .addRoute(VPN_DNS, 32)       // 只把「送往假 DNS」的封包導進隧道,其餘流量不碰
            .setMtu(MTU)
            .setBlocking(true)
        runCatching { b.addDisallowedApplication(packageName) } // 本 App 自己的流量(下載清單)不走隧道
        // 分流:使用者指定「略過 VPN」的 App 不走隧道
        for (p in Prefs.bypassApps(this)) runCatching { b.addDisallowedApplication(p) }

        vpn = try {
            b.establish()
        } catch (e: Exception) {
            stopSelf(); return
        }
        if (vpn == null) { stopSelf(); return }

        Prefs.setVpn(this, true)
        running = true
        worker = thread(start = true, name = "dns-guard") { loop() }
    }

    private fun loop() {
        val pfd = vpn ?: return
        val input = FileInputStream(pfd.fileDescriptor)
        val output = FileOutputStream(pfd.fileDescriptor)
        val upstream = DatagramSocket()
        protect(upstream)                 // 這條對外的 socket 必須繞過 VPN,否則會打結
        upstream.soTimeout = 5000
        val up = InetAddress.getByName(UPSTREAM)
        val packet = ByteArray(32767)
        try {
            while (running) {
                val len = try { input.read(packet) } catch (e: Exception) { break }
                if (len <= 0) continue
                try {
                    handlePacket(packet, len, output, upstream, up)
                } catch (e: Exception) {
                    // 單一封包處理失敗不影響整體
                }
            }
        } finally {
            runCatching { upstream.close() }
            runCatching { input.close() }
            runCatching { output.close() }
        }
    }

    private fun handlePacket(
        buf: ByteArray, len: Int, out: FileOutputStream,
        upstream: DatagramSocket, up: InetAddress
    ) {
        if (len < 28) return
        val version = (buf[0].toInt() and 0xF0) shr 4
        if (version != 4) return                       // 只處理 IPv4
        val ihl = (buf[0].toInt() and 0x0F) * 4
        if (ihl < 20 || ihl > len) return
        if ((buf[9].toInt() and 0xFF) != 17) return    // 只處理 UDP
        val u = ihl
        if (u + 8 > len) return
        val srcPort = ((buf[u].toInt() and 0xFF) shl 8) or (buf[u + 1].toInt() and 0xFF)
        val dstPort = ((buf[u + 2].toInt() and 0xFF) shl 8) or (buf[u + 3].toInt() and 0xFF)
        if (dstPort != 53) return                      // 只處理 DNS
        val dnsStart = u + 8
        if (dnsStart >= len) return
        val dns = buf.copyOfRange(dnsStart, len)

        val domain = parseDnsQName(dns)
        val blocked = domain != null && Blocklist.isBlocked(domain)

        val respDns: ByteArray = if (blocked) {
            Notifier.warnBlocked(this, domain!!)
            buildNxDomain(dns)
        } else {
            try {
                upstream.send(DatagramPacket(dns, dns.size, up, 53))
                val rb = ByteArray(4096)
                val rp = DatagramPacket(rb, rb.size)
                upstream.receive(rp)
                rb.copyOfRange(0, rp.length)
            } catch (e: Exception) {
                return   // 逾時就丟棄,交由系統重試
            }
        }

        val srcIp = buf.copyOfRange(16, 20)   // 原目的(假 DNS)→ 回覆的來源
        val dstIp = buf.copyOfRange(12, 16)   // 原來源(手機)→ 回覆的目的
        val reply = buildUdpIpPacket(srcIp, dstIp, dstPort, srcPort, respDns)
        synchronized(out) { out.write(reply); out.flush() }
    }

    /** 解析 DNS 查詢裡的網域名稱(QNAME)。 */
    private fun parseDnsQName(dns: ByteArray): String? {
        if (dns.size < 13) return null
        var pos = 12
        val sb = StringBuilder()
        while (pos < dns.size) {
            val l = dns[pos].toInt() and 0xFF
            if (l == 0) break
            if (l and 0xC0 != 0) return null          // 查詢不應出現壓縮指標
            pos++
            if (pos + l > dns.size) return null
            if (sb.isNotEmpty()) sb.append('.')
            for (i in 0 until l) sb.append((dns[pos + i].toInt() and 0xFF).toChar())
            pos += l
        }
        return if (sb.isEmpty()) null else sb.toString().lowercase()
    }

    /** 把查詢改成 NXDOMAIN 回應(查無此站)。 */
    private fun buildNxDomain(query: ByteArray): ByteArray {
        val r = query.copyOf()
        if (r.size < 12) return r
        r[2] = 0x81.toByte()   // QR=1, Opcode=0, RD=1
        r[3] = 0x83.toByte()   // RA=1, RCODE=3 (NXDOMAIN)
        r[6] = 0.toByte(); r[7] = 0.toByte()     // ANCOUNT = 0
        r[8] = 0.toByte(); r[9] = 0.toByte()     // NSCOUNT = 0
        r[10] = 0.toByte(); r[11] = 0.toByte()   // ARCOUNT = 0
        return r
    }

    /** 組一個 IPv4 + UDP 封包(含 checksum)。 */
    private fun buildUdpIpPacket(
        srcIp: ByteArray, dstIp: ByteArray,
        srcPort: Int, dstPort: Int, payload: ByteArray
    ): ByteArray {
        val udpLen = 8 + payload.size
        val total = 20 + udpLen
        val b = ByteArray(total)
        // IPv4 header
        b[0] = 0x45.toByte()
        b[2] = ((total shr 8) and 0xFF).toByte()
        b[3] = (total and 0xFF).toByte()
        b[8] = 64.toByte()   // TTL
        b[9] = 17.toByte()   // UDP
        System.arraycopy(srcIp, 0, b, 12, 4)
        System.arraycopy(dstIp, 0, b, 16, 4)
        val ipCk = checksum(b, 0, 20)
        b[10] = ((ipCk shr 8) and 0xFF).toByte()
        b[11] = (ipCk and 0xFF).toByte()
        // UDP header
        b[20] = ((srcPort shr 8) and 0xFF).toByte()
        b[21] = (srcPort and 0xFF).toByte()
        b[22] = ((dstPort shr 8) and 0xFF).toByte()
        b[23] = (dstPort and 0xFF).toByte()
        b[24] = ((udpLen shr 8) and 0xFF).toByte()
        b[25] = (udpLen and 0xFF).toByte()
        System.arraycopy(payload, 0, b, 28, payload.size)
        val udpCk = udpChecksum(srcIp, dstIp, b, 20, udpLen)
        b[26] = ((udpCk shr 8) and 0xFF).toByte()
        b[27] = (udpCk and 0xFF).toByte()
        return b
    }

    private fun checksum(data: ByteArray, offset: Int, length: Int): Int {
        var sum = 0L
        var i = offset
        var rem = length
        while (rem > 1) {
            sum += ((data[i].toInt() and 0xFF) shl 8) or (data[i + 1].toInt() and 0xFF)
            i += 2; rem -= 2
        }
        if (rem > 0) sum += (data[i].toInt() and 0xFF) shl 8
        while (sum shr 16 != 0L) sum = (sum and 0xFFFF) + (sum shr 16)
        return (sum.inv() and 0xFFFF).toInt()
    }

    private fun udpChecksum(srcIp: ByteArray, dstIp: ByteArray, pkt: ByteArray, off: Int, udpLen: Int): Int {
        var sum = 0L
        sum += ((srcIp[0].toInt() and 0xFF) shl 8) or (srcIp[1].toInt() and 0xFF)
        sum += ((srcIp[2].toInt() and 0xFF) shl 8) or (srcIp[3].toInt() and 0xFF)
        sum += ((dstIp[0].toInt() and 0xFF) shl 8) or (dstIp[1].toInt() and 0xFF)
        sum += ((dstIp[2].toInt() and 0xFF) shl 8) or (dstIp[3].toInt() and 0xFF)
        sum += 17L
        sum += udpLen.toLong()
        var i = off
        var rem = udpLen
        while (rem > 1) {
            sum += ((pkt[i].toInt() and 0xFF) shl 8) or (pkt[i + 1].toInt() and 0xFF)
            i += 2; rem -= 2
        }
        if (rem > 0) sum += (pkt[i].toInt() and 0xFF) shl 8
        while (sum shr 16 != 0L) sum = (sum and 0xFFFF) + (sum shr 16)
        var res = (sum.inv() and 0xFFFF).toInt()
        if (res == 0) res = 0xFFFF
        return res
    }

    private fun stopVpn() {
        running = false
        Prefs.setVpn(this, false)
        runCatching { vpn?.close() }
        vpn = null
        worker?.interrupt()
        worker = null
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE)
            else @Suppress("DEPRECATION") stopForeground(true)
        }
    }

    override fun onRevoke() {
        stopVpn()
        stopSelf()
        super.onRevoke()
    }

    override fun onDestroy() {
        stopVpn()
        super.onDestroy()
    }

    companion object {
        const val ACTION_START = "com.guardian.app.VPN_START"
        const val ACTION_STOP = "com.guardian.app.VPN_STOP"
        private const val VPN_ADDR = "10.111.0.2"
        private const val VPN_DNS = "10.111.0.1"
        private const val UPSTREAM = "1.1.1.1"
        private const val MTU = 1500
        private const val NOTIF_ID = 2002

        fun start(ctx: Context) {
            val i = Intent(ctx, DnsGuardVpnService::class.java).setAction(ACTION_START)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i)
            else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            ctx.startService(Intent(ctx, DnsGuardVpnService::class.java).setAction(ACTION_STOP))
        }

        /** VPN 是否已獲授權(授權後 prepare 回 null)。 */
        fun isPrepared(ctx: Context): Boolean = VpnService.prepare(ctx) == null
    }
}
