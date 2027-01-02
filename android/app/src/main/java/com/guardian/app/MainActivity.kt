package com.guardian.app

import android.Manifest
import android.app.Activity
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import android.widget.Toast
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.core.content.ContextCompat
import com.guardian.app.Prefs
import com.guardian.app.notify.Notifier
import com.guardian.app.service.DnsGuardVpnService
import com.guardian.app.service.RealtimeGuardService
import com.guardian.app.vpn.Blocklist
import com.guardian.app.vpn.WgManager
import com.guardian.app.scan.AppRisk
import com.guardian.app.scan.AppScanner
import com.guardian.app.scan.FileCategory
import com.guardian.app.scan.Family
import com.guardian.app.scan.FileReport
import com.guardian.app.scan.FileScanner
import com.guardian.app.scan.RansomScanResult
import com.guardian.app.scan.RansomwareDb
import com.guardian.app.scan.RiskLevel
import com.guardian.app.vault.Vault
import com.guardian.app.vault.VaultEntry
import com.guardian.app.scan.TestSamples
import com.guardian.app.scam.ScamDetector
import com.guardian.app.scam.ScamSms
import com.guardian.app.scam.SmsScanner
import com.guardian.app.billing.BillingManager
import com.guardian.app.billing.LicenseVerifier
import com.guardian.app.security.IpCheck
import com.guardian.app.security.PwnedCheck
import com.guardian.app.ui.theme.*
import com.guardian.app.url.UrlChecker
import com.guardian.app.url.UrlResult
import com.guardian.app.url.UrlVerdict
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Notifier.ensureChannels(this)
        if (Prefs.isRealtimeOn(this)) RealtimeGuardService.start(this)
        // VPN 先前開過、且仍在授權狀態就自動恢復(兩種 VPN 互斥,遠端優先)
        if (VpnService.prepare(this) == null) {
            if (Prefs.isRemoteVpnOn(this) && Prefs.wgConfig(this).isNotBlank()) {
                val conf = Prefs.wgConfig(this)
                Thread { WgManager.connect(this, conf, Prefs.bypassApps(this)) }.start()
            } else if (Prefs.isVpnOn(this)) {
                DnsGuardVpnService.start(this)
            }
        }

        val permLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            permLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }

        setContent {
            GuardianTheme {
                Surface(color = Bg, modifier = Modifier.fillMaxSize()) {
                    AppRoot()
                }
            }
        }
    }
}

// Premium(訂閱)狀態與「要求升級」動作,透過 CompositionLocal 傳到各畫面
val LocalPremium = staticCompositionLocalOf { false }
val LocalUpgrade = staticCompositionLocalOf<() -> Unit> { {} }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppRoot() {
    val ctx = LocalContext.current
    val billing = remember { BillingManager(ctx.applicationContext) }
    LaunchedEffect(Unit) { billing.connect() }
    val premiumReal by billing.isPremium.collectAsState()
    val price by billing.priceText.collectAsState()
    val status by billing.status.collectAsState()
    // 解鎖條件:有效授權碼(自家金流/序號)或 Google Play 訂閱(上架版)任一即可
    var licenseValid by remember { mutableStateOf(LicenseVerifier.verify(Prefs.license(ctx)).valid) }
    val premium = licenseValid || premiumReal
    var showUpgrade by remember { mutableStateOf(false) }
    LaunchedEffect(premium) { if (premium) showUpgrade = false }

    var tab by remember { mutableStateOf(0) }
    val tabs = listOf(
        "掃描" to Icons.Default.Security,
        "網址檢查" to Icons.Default.Link,
        "詐騙防護" to Icons.Default.Warning,
        "清除" to Icons.Default.Build,
        "自動清除" to Icons.Default.CleaningServices,
        "保險箱" to Icons.Default.Lock,
        "設定" to Icons.Default.Settings
    )

    Scaffold(
        containerColor = Bg,
        topBar = {
            Row(
                Modifier.fillMaxWidth().background(Card).padding(16.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Default.Shield, null, tint = Cyan, modifier = Modifier.size(28.dp))
                Spacer(Modifier.width(10.dp))
                Column {
                    Text("VirusShield", fontWeight = FontWeight.Bold, fontSize = 18.sp, color = Color(0xFFE8EEFC))
                    Text("手機資安即時防護", fontSize = 12.sp, color = TxtDim)
                }
            }
        },
        bottomBar = {
            NavigationBar(containerColor = Card) {
                tabs.forEachIndexed { i, (label, icon) ->
                    NavigationBarItem(
                        selected = tab == i,
                        onClick = { tab = i },
                        icon = { Icon(icon, null) },
                        label = { Text(label, fontSize = 11.sp) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = Cyan, selectedTextColor = Cyan, indicatorColor = Bg
                        )
                    )
                }
            }
        }
    ) { pad ->
        CompositionLocalProvider(
            LocalPremium provides premium,
            LocalUpgrade provides { showUpgrade = true }
        ) {
            Box(Modifier.padding(pad)) {
                when (tab) {
                    0 -> ScanScreen()
                    1 -> UrlScreen()
                    2 -> ScamScreen()
                    3 -> RemoveScreen()
                    4 -> AutoCleanScreen()
                    5 -> VaultScreen()
                    else -> SettingsScreen()
                }
            }
        }
    }

    if (showUpgrade) {
        UpgradeDialog(
            price = price,
            status = status,
            showGoogle = !BuildConfig.AUTO_SCAN,
            onActivate = { key ->
                val r = LicenseVerifier.verify(key)
                if (r.valid) { Prefs.setLicense(ctx, key.trim()); licenseValid = true }
                r
            },
            onSubscribe = { (ctx as? Activity)?.let { billing.launchSubscribe(it) } },
            onRestore = { billing.refresh() },
            onDismiss = { showUpgrade = false }
        )
    }
}

@Composable
fun UpgradeDialog(
    price: String?,
    status: String,
    showGoogle: Boolean,
    onActivate: (String) -> LicenseVerifier.Result,
    onSubscribe: () -> Unit,
    onRestore: () -> Unit,
    onDismiss: () -> Unit
) {
    var key by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("解鎖「清除病毒」功能") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("偵測與掃描永遠免費。要「刪除惡意檔 / 一鍵清除 / 移除可疑 App」這些清除動作,需開通 Premium。", fontSize = 13.sp)
                Spacer(Modifier.height(10.dp))
                listOf(
                    "🗑️ 刪除掃到的惡意檔",
                    "🧹 一鍵清除全部可疑檔",
                    "📱 一鍵帶你移除可疑 App"
                ).forEach { Text("• $it", color = TxtDim, fontSize = 13.sp, modifier = Modifier.padding(top = 2.dp)) }

                Spacer(Modifier.height(14.dp))
                if (showGoogle) {
                    Text("每月 ${price ?: "(價格以 Google Play 為準)"},自動續訂,可隨時在 Google Play →「訂閱」取消。按下方「訂閱(每月)」即用 Google Play 一鍵付費,付完自動解鎖。",
                        color = Cyan, fontSize = 12.5.sp)
                    if (status.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text(status, color = Amber, fontSize = 12.sp)
                    }
                    Spacer(Modifier.height(12.dp))
                    Text("或:已經有授權碼?", color = TxtDim, fontWeight = FontWeight.Bold, fontSize = 12.5.sp)
                } else {
                    Text("輸入授權碼開通", color = Cyan, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(
                    value = key, onValueChange = { key = it },
                    placeholder = { Text("貼上你的授權碼", fontSize = 13.sp) },
                    modifier = Modifier.fillMaxWidth(), singleLine = false, minLines = 2
                )
                if (msg.isNotBlank()) {
                    Spacer(Modifier.height(6.dp))
                    Text(msg, color = Amber, fontSize = 12.sp)
                }
                if (!showGoogle) {
                    Text("付款後會收到授權碼;開通後離線也能用,到期後再續約換新碼。",
                        color = Color(0xFF5C6F94), fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
                }
            }
        },
        confirmButton = {
            if (showGoogle) {
                TextButton(onClick = onSubscribe) {
                    Text("訂閱(每月)", color = Cyan, fontWeight = FontWeight.Bold)
                }
            } else {
                TextButton(onClick = {
                    val r = onActivate(key)
                    msg = if (r.valid) "開通成功!" else "✗ ${r.reason}"
                }) { Text("開通", color = Cyan, fontWeight = FontWeight.Bold) }
            }
        },
        dismissButton = {
            Row {
                if (showGoogle) TextButton(onClick = {
                    val r = onActivate(key)
                    msg = if (r.valid) "開通成功!" else "✗ ${r.reason}"
                }) { Text("用授權碼", color = TxtDim) }
                TextButton(onClick = onDismiss) { Text("稍後") }
            }
        }
    )
}

@Composable
fun ScanScreen() {
    var mode by remember { mutableStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Button(
                onClick = { mode = 0 }, modifier = Modifier.weight(1f),
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (mode == 0) Cyan else Card,
                    contentColor = if (mode == 0) Color(0xFF04131A) else TxtDim
                )
            ) { Text("App 掃描", fontWeight = FontWeight.Bold) }
            Button(
                onClick = { mode = 1 }, modifier = Modifier.weight(1f),
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (mode == 1) Cyan else Card,
                    contentColor = if (mode == 1) Color(0xFF04131A) else TxtDim
                )
            ) { Text("檔案掃描", fontWeight = FontWeight.Bold) }
        }
        Box(Modifier.weight(1f)) {
            if (mode == 0) AppScanContent() else FileScanContent()
        }
    }
}

@Composable
fun AppScanContent() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var scanning by remember { mutableStateOf(false) }
    var results by remember { mutableStateOf<List<AppRisk>>(emptyList()) }
    var done by remember { mutableStateOf(false) }

    fun runScan() {
        scanning = true; done = false
        scope.launch {
            val r = withContext(Dispatchers.IO) { AppScanner.scan(ctx, includeSystem = false) }
            results = r
            scanning = false; done = true
            val high = r.count { it.level == RiskLevel.HIGH }
            if (high > 0) Notifier.warnApp(ctx, "⚠️ 發現 $high 個高風險 App", "點開 VirusShield 查看詳情並移除。")
        }
    }

    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Button(
            onClick = { runScan() },
            enabled = !scanning,
            modifier = Modifier.fillMaxWidth().height(52.dp),
            shape = RoundedCornerShape(14.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
        ) {
            if (scanning) {
                CircularProgressIndicator(Modifier.size(20.dp), color = Color(0xFF04131A), strokeWidth = 2.dp)
                Spacer(Modifier.width(10.dp)); Text("掃描中…", fontWeight = FontWeight.Bold)
            } else {
                Icon(Icons.Default.Security, null); Spacer(Modifier.width(8.dp))
                Text("開始掃描已安裝 App", fontWeight = FontWeight.Bold)
            }
        }
        Spacer(Modifier.height(12.dp))

        if (done) {
            val high = results.count { it.level == RiskLevel.HIGH }
            val med = results.count { it.level == RiskLevel.MEDIUM }
            Text(
                "掃描 ${results.size} 個 App　•　高風險 $high　中風險 $med",
                color = TxtDim, fontSize = 13.sp
            )
            Spacer(Modifier.height(6.dp))
            Text(
                "說明:評分是依 App「宣告要求的權限 + 安裝來源」推估的提醒,權限多不代表就是惡意;" +
                    "從官方商店安裝的 App 會自動降級。請搭配你對這個 App 的認識一起判斷。",
                color = Color(0xFF5C6F94), fontSize = 11.5.sp
            )
            Spacer(Modifier.height(8.dp))
        }

        LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            items(results) { app -> AppCard(app, ctx) }
        }
    }
}

@Composable
fun AppCard(app: AppRisk, ctx: Context) {
    val (color, label) = when (app.level) {
        RiskLevel.HIGH -> Red to "高風險"
        RiskLevel.MEDIUM -> Amber to "權限較多"
        RiskLevel.LOW -> Green to "權限正常"
        RiskLevel.TRUSTED -> Green to (if (app.isSystem) "系統" else "官方商店")
    }
    var expanded by remember { mutableStateOf(app.level == RiskLevel.HIGH) }

    Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.clickable { expanded = !expanded }.padding(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(app.label, color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(app.packageName, color = TxtDim, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Surface(color = color.copy(alpha = 0.18f), shape = RoundedCornerShape(8.dp)) {
                    Text(label, color = color, fontSize = 11.sp, fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp))
                }
            }
            if (expanded) {
                Spacer(Modifier.height(10.dp))
                app.reasons.forEach { r ->
                    Text(r, color = TxtDim, fontSize = 12.sp, modifier = Modifier.padding(vertical = 2.dp))
                }
                if (app.level == RiskLevel.HIGH || app.level == RiskLevel.MEDIUM) {
                    Spacer(Modifier.height(10.dp))
                    val premium = LocalPremium.current
                    val upgrade = LocalUpgrade.current
                    OutlinedButton(
                        onClick = { if (premium) uninstallApp(ctx, app.packageName) else upgrade() },
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Red)
                    ) {
                        Icon(if (premium) Icons.Default.Delete else Icons.Default.Lock, null, Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp)); Text(if (premium) "移除這個 App" else "移除這個 App(需升級)")
                    }
                }
            }
        }
    }
}

@Composable
fun UrlScreen() {
    var input by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<UrlResult?>(null) }

    Column(Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())) {
        Text("釣魚連結檢查", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 20.sp)
        Text("貼上可疑簡訊/Email 裡的網址,立即判讀風險", color = TxtDim, fontSize = 13.sp)
        Spacer(Modifier.height(14.dp))
        OutlinedTextField(
            value = input, onValueChange = { input = it },
            placeholder = { Text("https://…", color = TxtDim) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            modifier = Modifier.fillMaxWidth(),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = Cyan, unfocusedBorderColor = Color(0xFF1E2D4A),
                focusedTextColor = Color(0xFFE8EEFC), unfocusedTextColor = Color(0xFFE8EEFC)
            )
        )
        Spacer(Modifier.height(10.dp))
        Button(
            onClick = { if (input.isNotBlank()) result = UrlChecker.check(input) },
            modifier = Modifier.fillMaxWidth(),
            colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
        ) { Text("檢查", fontWeight = FontWeight.Bold) }

        Spacer(Modifier.height(16.dp))
        result?.let { r ->
            val (c, title) = when (r.verdict) {
                UrlVerdict.DANGEROUS -> Red to "⛔ 高風險 — 極可能是釣魚網站"
                UrlVerdict.SUSPICIOUS -> Amber to "⚠️ 可疑 — 請提高警覺"
                UrlVerdict.SAFE -> Green to "✅ 未發現明顯風險"
            }
            Surface(color = c.copy(alpha = 0.12f), shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp)) {
                    Text(title, color = c, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    Text("主機:${r.host}　•　風險指數 ${r.score}", color = TxtDim, fontSize = 12.sp,
                        modifier = Modifier.padding(vertical = 6.dp))
                    r.reasons.forEach { Text("› $it", color = TxtDim, fontSize = 13.sp, modifier = Modifier.padding(vertical = 1.dp)) }
                    if (r.verdict != UrlVerdict.SAFE) {
                        Spacer(Modifier.height(8.dp))
                        Text("👉 不要輸入帳號密碼。改用官方 App 或自己手打官網登入。", color = Color(0xFFE8EEFC), fontSize = 12.sp)
                    }
                }
            }
        }
    }
}

@Composable
fun FileScanContent() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var scanning by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<RansomScanResult?>(null) }
    var isTest by remember { mutableStateOf(false) }
    val deleted = remember { mutableStateListOf<String>() }
    var confirmDelete by remember { mutableStateOf<FileReport?>(null) }
    var confirmDeleteAll by remember { mutableStateOf<List<FileReport>?>(null) }
    val premium = LocalPremium.current
    val upgrade = LocalUpgrade.current

    fun runTestScan() {
        scanning = true; result = null; isTest = true; deleted.clear()
        scope.launch {
            val r = withContext(Dispatchers.IO) {
                val dir = TestSamples.create(ctx)
                FileScanner.scanFolder(dir)
            }
            result = r; scanning = false
        }
    }

    fun runScan(all: Boolean, uri: Uri?) {
        scanning = true; result = null; isTest = false; deleted.clear()
        scope.launch {
            val r = withContext(Dispatchers.IO) {
                if (all) FileScanner.scanAllStorage(ctx)
                else FileScanner.scanTree(ctx, uri!!)
            }
            result = r; scanning = false
            val bad = r.suspicious + r.encrypted + r.notes
            if (bad > 0) {
                Notifier.warnApp(ctx, "偵測到 $bad 個可疑項目",
                    "可疑/加密檔案 $bad 個,請開啟 VirusShield 查看詳情。")
            }
        }
    }

    val picker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocumentTree()
    ) { uri ->
        if (uri != null) {
            try {
                ctx.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } catch (_: Exception) {}
            runScan(false, uri)
        }
    }
    val readPerm = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted -> if (granted) runScan(true, null) }

    fun startFullScan() {
        if (FileScanner.hasStorageAccess(ctx)) { runScan(true, null); return }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                ctx.startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                    Uri.parse("package:${ctx.packageName}")))
            } catch (e: Exception) {
                ctx.startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
            }
        } else {
            readPerm.launch(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
    }

    Column(Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.Radar, null, tint = Cyan, modifier = Modifier.size(30.dp))
            Spacer(Modifier.width(8.dp))
            Text("全面掃描", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 20.sp)
        }
        Text(
            "掃描整支手機的檔案,揪出可疑 APK、偽裝檔(雙重副檔名)、可執行檔/腳本、被加密的檔案與勒索信。" +
                "搭配「掃描 App」分頁一起用,就能把奇怪的 App 和奇怪的檔案全部查一遍。",
            color = TxtDim, fontSize = 13.sp, modifier = Modifier.padding(vertical = 10.dp)
        )

        Button(
            onClick = { startFullScan() },
            enabled = !scanning,
            modifier = Modifier.fillMaxWidth().height(54.dp),
            shape = RoundedCornerShape(14.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
        ) {
            if (scanning) {
                CircularProgressIndicator(Modifier.size(20.dp), color = Color(0xFF04131A), strokeWidth = 2.dp)
                Spacer(Modifier.width(10.dp)); Text("掃描中…", fontWeight = FontWeight.Bold)
            } else {
                Icon(Icons.Default.Radar, null); Spacer(Modifier.width(6.dp))
                Text("掃描整支手機", fontWeight = FontWeight.Bold)
            }
        }
        Spacer(Modifier.height(8.dp))
        OutlinedButton(
            onClick = { picker.launch(null) },
            enabled = !scanning,
            modifier = Modifier.fillMaxWidth(),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = Cyan)
        ) { Text("改為只掃一個資料夾") }

        Spacer(Modifier.height(8.dp))
        OutlinedButton(
            onClick = { runTestScan() },
            enabled = !scanning,
            modifier = Modifier.fillMaxWidth(),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = Amber)
        ) { Text("🧪 產生測試樣本並掃描(驗證防毒)") }

        if (isTest && result != null) {
            Spacer(Modifier.height(10.dp))
            Surface(color = Amber.copy(alpha = 0.12f), shape = RoundedCornerShape(12.dp)) {
                Text(
                    "這是「測試樣本」的掃描結果,用來驗證防毒能正確辨識各種威脅特徵。" +
                        "這些檔案全部是無害的假樣本(沒有惡意程式碼、不會執行)——下面每種威脅都應該被標出來。",
                    color = Amber, fontSize = 12.sp, modifier = Modifier.padding(12.dp)
                )
            }
        }

        Spacer(Modifier.height(10.dp))
        Surface(color = Card, shape = RoundedCornerShape(12.dp)) {
            Text(
                "「掃描整支手機」需要你授予『所有檔案存取權』。本 App 只讀取檔案做比對,不上傳任何內容," +
                    "也不會刪除被加密的檔案(未來可能釋出解藥時還能救)。讀不到其他 App 的私有沙盒資料(系統保護)。",
                color = Amber, fontSize = 12.sp, modifier = Modifier.padding(12.dp)
            )
        }

        result?.let { r ->
            Spacer(Modifier.height(16.dp))
            // 摘要
            Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp)) {
                    Text("📋 掃描結果(共 ${r.scanned} 個檔案)", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    Spacer(Modifier.height(8.dp))
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        StatCol("${r.healthy}", "健康", Green)
                        StatCol("${r.suspicious}", "可疑", Amber)
                        StatCol("${r.encrypted}", "疑似加密", Amber)
                        StatCol("${r.notes}", "勒索信", Red)
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "說明:影片、壓縮檔、照片這類「已壓縮」的檔案亂度本來就很高,已不會被誤判為加密。" +
                            "標為「疑似加密」通常是副檔名與內容不符或亂碼,未必是病毒——你認得的檔案可忽略。",
                        color = Color(0xFF5C6F94), fontSize = 11.sp
                    )
                }
            }

            // 家族 + 解藥(只有偵測到加密/勒索信時才顯示)
            if (r.encrypted > 0 || r.notes > 0) {
                Spacer(Modifier.height(12.dp))
                val fc = if (r.family.decryptorAvailable) Green else Amber
                Surface(color = fc.copy(alpha = 0.12f), shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp)) {
                        Text("🧬 勒索病毒家族:${r.family.name}", color = fc, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            if (r.family.decryptorAvailable) "✅ 有已知弱點 / 免費解密工具" else "❌ 無已知免費解法",
                            color = fc, fontSize = 13.sp, fontWeight = FontWeight.Bold
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(r.family.note, color = TxtDim, fontSize = 13.sp)
                        Spacer(Modifier.height(10.dp))
                        Button(
                            onClick = {
                                try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(r.family.url))) }
                                catch (_: Exception) {}
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = fc, contentColor = Color(0xFF04131A))
                        ) {
                            Text(
                                if (r.family.decryptorAvailable) "🔑 開啟免費解藥工具" else "🔑 上傳樣本比對解藥",
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
                GuidanceCard()
            }

            Spacer(Modifier.height(12.dp))
            val flagged = r.reports.filter {
                it.category == FileCategory.SUSPICIOUS ||
                    it.category == FileCategory.ENCRYPTED ||
                    it.category == FileCategory.RANSOM_NOTE
            }
            Text("可疑項目明細 (${flagged.size})", color = Color(0xFF5C6F94), fontWeight = FontWeight.Bold, fontSize = 13.sp)
            Spacer(Modifier.height(6.dp))
            if (flagged.isEmpty()) {
                Text("沒有發現可疑檔案,看起來乾淨。", color = Green, fontSize = 13.sp)
            }
            // 一鍵清除全部可疑檔(只清可疑惡意安裝檔/執行檔,加密檔與勒索信保留)
            val deletable = flagged.filter {
                it.category == FileCategory.SUSPICIOUS && (it.path != null || it.uri != null) &&
                    !deleted.contains(it.path ?: it.uri ?: it.name)
            }
            if (deletable.isNotEmpty()) {
                Button(
                    onClick = { if (premium) confirmDeleteAll = deletable else upgrade() },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Red, contentColor = Color(0xFF2A0A14))
                ) {
                    Icon(if (premium) Icons.Default.Delete else Icons.Default.Lock, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(
                        if (premium) "🧹 一鍵清除全部可疑檔 (${deletable.size})" else "🧹 一鍵清除全部可疑檔(需升級)",
                        fontWeight = FontWeight.Bold
                    )
                }
                Spacer(Modifier.height(8.dp))
            }
            flagged.take(200).forEach { f ->
                val (c, icon) = when (f.category) {
                    FileCategory.HEALTHY -> Green to "✅"
                    FileCategory.SUSPICIOUS -> Amber to "⚠️"
                    FileCategory.ENCRYPTED -> Amber to "🔒"
                    FileCategory.RANSOM_NOTE -> Red to "✉️"
                    FileCategory.UNKNOWN -> TxtDim to "❔"
                }
                val id = f.path ?: f.uri ?: f.name
                val isDeleted = deleted.contains(id)
                // 只有「可疑的惡意安裝檔/執行檔」才給刪(加密檔與勒索信刻意保留,留待解藥)
                val canDelete = f.category == FileCategory.SUSPICIOUS && (f.path != null || f.uri != null)
                Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("$icon ", fontSize = 13.sp)
                    Column(Modifier.weight(1f)) {
                        Text(f.name, color = if (isDeleted) TxtDim else c, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(if (isDeleted) "已刪除 ✓" else f.detail, color = if (isDeleted) Green else TxtDim, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    if (canDelete && !isDeleted) {
                        Spacer(Modifier.width(6.dp))
                        TextButton(onClick = { if (premium) confirmDelete = f else upgrade() }) {
                            Text(if (premium) "🗑️ 刪除" else "🗑️ 刪除🔒", color = Red, fontSize = 13.sp)
                        }
                    }
                }
            }
        }
    }

    confirmDelete?.let { f ->
        val id = f.path ?: f.uri ?: f.name
        AlertDialog(
            onDismissRequest = { confirmDelete = null },
            title = { Text("刪除這個檔案?") },
            text = {
                Column {
                    Text(f.name, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(6.dp))
                    Text("這個檔案被判為可疑的安裝檔/執行檔。刪除後無法復原。若你確定不認得它、也沒要安裝,就可以刪掉。", fontSize = 13.sp)
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    val ok = FileScanner.deleteReport(ctx, f)
                    if (ok) {
                        deleted.add(id)
                        Toast.makeText(ctx, "已刪除:${f.name}", Toast.LENGTH_SHORT).show()
                    } else {
                        Toast.makeText(ctx, "刪不掉這個檔(可能在受保護位置)。可到檔案管理員手動刪除。", Toast.LENGTH_LONG).show()
                    }
                    confirmDelete = null
                }) { Text("刪除", color = Red) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = null }) { Text("取消") }
            }
        )
    }

    confirmDeleteAll?.let { list ->
        AlertDialog(
            onDismissRequest = { confirmDeleteAll = null },
            title = { Text("一鍵清除 ${list.size} 個可疑檔?") },
            text = {
                Text("會刪除全部被判為「可疑安裝檔/執行檔」的檔案(共 ${list.size} 個),刪除後無法復原。" +
                    "被加密的檔與勒索信不會被刪(留待日後解藥)。確定要全部清掉嗎?", fontSize = 13.sp)
            },
            confirmButton = {
                TextButton(onClick = {
                    var ok = 0
                    for (f in list) {
                        if (FileScanner.deleteReport(ctx, f)) {
                            deleted.add(f.path ?: f.uri ?: f.name); ok++
                        }
                    }
                    Toast.makeText(ctx, "已清除 $ok／${list.size} 個可疑檔", Toast.LENGTH_LONG).show()
                    confirmDeleteAll = null
                }) { Text("全部清除", color = Red) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDeleteAll = null }) { Text("取消") }
            }
        )
    }
}

@Composable
fun StatCol(num: String, label: String, color: Color) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(num, color = color, fontWeight = FontWeight.Bold, fontSize = 26.sp)
        Text(label, color = TxtDim, fontSize = 11.sp)
    }
}

/**
 * 叫出系統「解除安裝」視窗。不同手機/Android 版本處理的 Intent 不一樣,
 * 所以依序嘗試三種做法,最後退路是直接開這個 App 的「應用程式資訊」頁,
 * 讓使用者自己按解除安裝,保證一定有反應。
 */
fun uninstallApp(ctx: android.content.Context, pkg: String) {
    val attempts = listOf(
        Intent(Intent.ACTION_UNINSTALL_PACKAGE, Uri.parse("package:$pkg"))
            .putExtra(Intent.EXTRA_RETURN_RESULT, false)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        Intent(Intent.ACTION_DELETE, Uri.parse("package:$pkg"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    )
    for ((idx, i) in attempts.withIndex()) {
        try {
            ctx.startActivity(i)
            if (idx == 2) {
                Toast.makeText(ctx, "已開啟「應用程式資訊」頁,請在這裡按『解除安裝』移除。", Toast.LENGTH_LONG).show()
            }
            return
        } catch (_: Exception) {
            // 換下一種做法
        }
    }
    Toast.makeText(ctx, "這支手機擋住了直接解除安裝。請到『設定 → 應用程式』手動移除。", Toast.LENGTH_LONG).show()
}

@Composable
fun GuidanceCard() {
    Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
            Text("接下來請這樣做", color = Green, fontWeight = FontWeight.Bold)
            listOf(
                "1. 立刻關閉 Wi-Fi 與行動網路,阻止擴散",
                "2. 拍照留存勒索訊息與對方錢包位址(報案用)",
                "3. 用乾淨備份重設手機後再還原資料",
                "4. 到 No More Ransom 或撥 165 查詢免費解密與通報"
            ).forEach { Text(it, color = TxtDim, fontSize = 13.sp, modifier = Modifier.padding(vertical = 2.dp)) }
            Spacer(Modifier.height(8.dp))
            Text("⛔ 絕對不要付贖金,也別相信「一鍵破解」工具。", color = Red, fontSize = 13.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
fun AutoCleanScreen() {
    val ctx = LocalContext.current
    val premium = LocalPremium.current
    val upgrade = LocalUpgrade.current
    val scope = rememberCoroutineScope()

    // 一鍵處置狀態
    var busy by remember { mutableStateOf(false) }
    var resultMsg by remember { mutableStateOf("") }
    // 待移除的高風險 App,逐一跳系統移除視窗(Android 規定每支都要使用者確認)
    var pendingPkgs by remember { mutableStateOf<List<String>>(emptyList()) }
    var pkgIndex by remember { mutableStateOf(0) }
    val nextStep = remember { mutableStateOf<(Int) -> Unit>({}) }
    val uninstallLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { nextStep.value(pkgIndex + 1) }
    SideEffect {
        nextStep.value = { idx ->
            if (idx < pendingPkgs.size) {
                pkgIndex = idx
                try {
                    uninstallLauncher.launch(
                        Intent(Intent.ACTION_UNINSTALL_PACKAGE, Uri.parse("package:${pendingPkgs[idx]}"))
                            .putExtra(Intent.EXTRA_RETURN_RESULT, true)
                    )
                } catch (_: Exception) { uninstallApp(ctx, pendingPkgs[idx]) }
            } else if (pendingPkgs.isNotEmpty()) {
                Toast.makeText(ctx, "App 移除流程結束", Toast.LENGTH_SHORT).show()
            }
        }
    }

    fun oneClickHandle() {
        if (!premium) { upgrade(); return }
        if (!FileScanner.hasStorageAccess(ctx)) {
            Toast.makeText(ctx, "請先到「掃描 → 檔案掃描」授予『所有檔案存取權』,再回來按一鍵處置。", Toast.LENGTH_LONG).show()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    ctx.startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                        Uri.parse("package:${ctx.packageName}")))
                } catch (_: Exception) {}
            }
            return
        }
        busy = true; resultMsg = ""
        scope.launch {
            // 1) 全機掃描 → 自動刪光可疑惡意檔
            val (deletedCount, totalBad, highApps) = withContext(Dispatchers.IO) {
                val scan = FileScanner.scanAllStorage(ctx)
                val deletable = scan.reports.filter {
                    it.category == FileCategory.SUSPICIOUS && (it.path != null || it.uri != null)
                }
                var ok = 0
                for (f in deletable) if (FileScanner.deleteReport(ctx, f)) ok++
                val apps = AppScanner.scan(ctx, includeSystem = false)
                    .filter { it.level == RiskLevel.HIGH }
                    .map { it.packageName }
                Triple(ok, deletable.size, apps)
            }
            busy = false
            resultMsg = "已自動清除 $deletedCount／$totalBad 個可疑惡意檔。" +
                if (highApps.isNotEmpty())
                    "另發現 ${highApps.size} 個高風險 App — 接著會一支一支跳出系統移除視窗,請逐一按「確定/解除安裝」(Android 規定每支都要你確認)。"
                else "沒有發現高風險 App。"
            if (highApps.isNotEmpty()) {
                pendingPkgs = highApps; pkgIndex = 0
                nextStep.value(0)
            }
        }
    }

    Column(Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.CleaningServices, null, tint = Cyan, modifier = Modifier.size(28.dp))
            Spacer(Modifier.width(8.dp))
            Text("自動清除", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 20.sp)
        }
        Text(
            "一鍵全自動:掃描全機 → 自動刪掉惡意檔 → 高風險 App 逐一跳出移除視窗讓你按確定。" +
                "已加密的檔不會刪(留待解藥)。",
            color = TxtDim, fontSize = 13.sp, modifier = Modifier.padding(vertical = 10.dp)
        )
        Button(
            onClick = { oneClickHandle() },
            enabled = !busy,
            modifier = Modifier.fillMaxWidth().height(54.dp),
            shape = RoundedCornerShape(14.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Red, contentColor = Color(0xFF2A0A14))
        ) {
            if (busy) {
                CircularProgressIndicator(Modifier.size(20.dp), color = Color(0xFF2A0A14), strokeWidth = 2.dp)
                Spacer(Modifier.width(10.dp)); Text("處置中…", fontWeight = FontWeight.Bold)
            } else {
                Icon(if (premium) Icons.Default.CleaningServices else Icons.Default.Lock, null, Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text(if (premium) "🧹 一鍵處置中毒(自動掃描並清除)" else "🧹 一鍵處置中毒(需升級)", fontWeight = FontWeight.Bold)
            }
        }
        if (!premium) {
            Text("此為升級解鎖功能,升級後即可全自動處置。", color = Color(0xFFFFB454), fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
        }
        if (resultMsg.isNotBlank()) {
            Spacer(Modifier.height(10.dp))
            Surface(color = Green.copy(alpha = 0.12f), shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                Text(resultMsg, color = Green, fontSize = 12.5.sp, modifier = Modifier.padding(12.dp))
            }
        }
        Spacer(Modifier.height(14.dp))
        Surface(color = Card, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
            Text("💡 若手機已被鎖住、無法正常操作,請改到「清除」分頁照步驟手動處理(斷網、進安全模式…)。",
                color = TxtDim, fontSize = 12.sp, modifier = Modifier.padding(12.dp))
        }
    }
}

@Composable
private fun VaultPwField(label: String, value: String, onChange: (String) -> Unit, reveal: Boolean, onToggle: () -> Unit) {
    OutlinedTextField(
        value = value, onValueChange = onChange, label = { Text(label) }, singleLine = true,
        visualTransformation = if (reveal) androidx.compose.ui.text.input.VisualTransformation.None else PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        trailingIcon = { TextButton(onClick = onToggle) { Text(if (reveal) "隱藏" else "顯示", fontSize = 12.sp, color = Cyan) } },
        modifier = Modifier.fillMaxWidth(),
        textStyle = androidx.compose.ui.text.TextStyle(color = Color(0xFFE8EEFC)),
        colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Cyan, unfocusedBorderColor = Color(0xFF2A3A57), cursorColor = Cyan)
    )
}

@Composable
private fun VaultTextField(label: String, value: String, onChange: (String) -> Unit) {
    OutlinedTextField(
        value = value, onValueChange = onChange, label = { Text(label) }, singleLine = true,
        modifier = Modifier.fillMaxWidth(),
        textStyle = androidx.compose.ui.text.TextStyle(color = Color(0xFFE8EEFC)),
        colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Cyan, unfocusedBorderColor = Color(0xFF2A3A57), cursorColor = Cyan)
    )
}

@Composable
fun VaultScreen() {
    val ctx = LocalContext.current
    var initialized by remember { mutableStateOf(Vault.isInitialized(ctx)) }
    var unlocked by remember { mutableStateOf(false) }
    var master by remember { mutableStateOf("") }
    var entries by remember { mutableStateOf<List<VaultEntry>>(emptyList()) }
    var pw1 by remember { mutableStateOf("") }
    var pw2 by remember { mutableStateOf("") }
    var err by remember { mutableStateOf("") }
    var revealMaster by remember { mutableStateOf(false) }

    fun clip(text: String, label: String) {
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
        cm.setPrimaryClip(android.content.ClipData.newPlainText("VirusShield", text))
        Toast.makeText(ctx, "${label}已複製", Toast.LENGTH_SHORT).show()
    }

    Column(Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.Lock, null, tint = Cyan, modifier = Modifier.size(28.dp))
            Spacer(Modifier.width(8.dp))
            Text("密碼保險箱", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 20.sp)
        }
        Spacer(Modifier.height(10.dp))

        when {
            !initialized -> {
                Text("建立你的保險箱:設一個「主密碼」,之後用它把所有帳號密碼加密鎖住。" +
                    "⚠️ 主密碼不會存在任何地方,忘記就打不開了,請記牢!", color = TxtDim, fontSize = 13.sp)
                Spacer(Modifier.height(12.dp))
                VaultPwField("設定主密碼", pw1, { pw1 = it; err = "" }, revealMaster) { revealMaster = !revealMaster }
                Spacer(Modifier.height(8.dp))
                VaultPwField("再輸入一次", pw2, { pw2 = it; err = "" }, revealMaster) { revealMaster = !revealMaster }
                if (err.isNotBlank()) { Spacer(Modifier.height(6.dp)); Text(err, color = Red, fontSize = 13.sp) }
                Spacer(Modifier.height(12.dp))
                Button(onClick = {
                    when {
                        pw1.length < 6 -> err = "主密碼至少要 6 個字"
                        pw1 != pw2 -> err = "兩次輸入不一樣"
                        else -> { Vault.create(ctx, pw1); master = pw1; entries = emptyList(); initialized = true; unlocked = true; pw1 = ""; pw2 = "" }
                    }
                }, modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))) {
                    Text("建立保險箱", fontWeight = FontWeight.Bold)
                }
            }
            !unlocked -> {
                Text("輸入主密碼解鎖保險箱。", color = TxtDim, fontSize = 13.sp)
                Spacer(Modifier.height(12.dp))
                VaultPwField("主密碼", pw1, { pw1 = it; err = "" }, revealMaster) { revealMaster = !revealMaster }
                if (err.isNotBlank()) { Spacer(Modifier.height(6.dp)); Text(err, color = Red, fontSize = 13.sp) }
                Spacer(Modifier.height(12.dp))
                Button(onClick = {
                    val r = Vault.unlock(ctx, pw1)
                    if (r == null) err = "主密碼錯誤" else { entries = r; master = pw1; unlocked = true; pw1 = ""; err = "" }
                }, modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))) {
                    Text("解鎖", fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.height(10.dp))
                var confirmReset by remember { mutableStateOf(false) }
                TextButton(onClick = { confirmReset = true }) { Text("忘記主密碼?", color = TxtDim, fontSize = 13.sp) }
                if (confirmReset) {
                    AlertDialog(
                        onDismissRequest = { confirmReset = false },
                        title = { Text("重設保險箱") },
                        text = { Text("主密碼無法復原。重設會「刪除保險箱裡所有已存的密碼」,重新開始。確定嗎?") },
                        confirmButton = { TextButton(onClick = { Vault.destroy(ctx); initialized = false; confirmReset = false; err = "" }) { Text("刪除並重設", color = Red) } },
                        dismissButton = { TextButton(onClick = { confirmReset = false }) { Text("取消") } }
                    )
                }
            }
            else -> {
                var showDlg by remember { mutableStateOf(false) }
                var editIdx by remember { mutableStateOf(-1) }
                var fTitle by remember { mutableStateOf("") }
                var fUser by remember { mutableStateOf("") }
                var fPass by remember { mutableStateOf("") }
                var fNote by remember { mutableStateOf("") }
                var revealRows by remember { mutableStateOf(setOf<Int>()) }
                fun persist(list: List<VaultEntry>) { entries = list; Vault.save(ctx, master, list) }

                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { editIdx = -1; fTitle = ""; fUser = ""; fPass = ""; fNote = ""; showDlg = true },
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))) {
                        Icon(Icons.Default.Add, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("新增", fontWeight = FontWeight.Bold)
                    }
                    OutlinedButton(onClick = { unlocked = false; master = ""; entries = emptyList(); revealRows = emptySet() },
                        modifier = Modifier.weight(1f)) {
                        Icon(Icons.Default.Lock, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("鎖定")
                    }
                }
                Spacer(Modifier.height(6.dp))
                Text("共 ${entries.size} 筆,全部用主密碼加密存在本機,不上傳。", color = TxtDim, fontSize = 12.sp)
                Spacer(Modifier.height(10.dp))
                if (entries.isEmpty()) {
                    Text("還沒有存任何密碼。按「新增」加入第一筆。", color = TxtDim, fontSize = 13.sp)
                }
                entries.forEachIndexed { i, e ->
                    Surface(color = Card, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp)) {
                        Column(Modifier.padding(14.dp)) {
                            Text(if (e.title.isBlank()) "(未命名)" else e.title, color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 16.sp)
                            if (e.username.isNotBlank()) {
                                Spacer(Modifier.height(4.dp))
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("帳號:${e.username}", color = TxtDim, fontSize = 13.sp, modifier = Modifier.weight(1f))
                                    TextButton(onClick = { clip(e.username, "帳號") }) { Text("複製", fontSize = 12.sp, color = Cyan) }
                                }
                            }
                            Spacer(Modifier.height(4.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                val shown = if (revealRows.contains(i)) e.password else "•".repeat(minOf(e.password.length, 12).coerceAtLeast(4))
                                Text("密碼:$shown", color = TxtDim, fontSize = 13.sp, modifier = Modifier.weight(1f))
                                TextButton(onClick = { revealRows = if (revealRows.contains(i)) revealRows - i else revealRows + i }) {
                                    Text(if (revealRows.contains(i)) "隱藏" else "顯示", fontSize = 12.sp, color = Cyan)
                                }
                                TextButton(onClick = { clip(e.password, "密碼") }) { Text("複製", fontSize = 12.sp, color = Cyan) }
                            }
                            if (e.note.isNotBlank()) { Spacer(Modifier.height(4.dp)); Text(e.note, color = Color(0xFF5C6F94), fontSize = 12.sp) }
                            Spacer(Modifier.height(4.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                TextButton(onClick = { editIdx = i; fTitle = e.title; fUser = e.username; fPass = e.password; fNote = e.note; showDlg = true }) {
                                    Text("編輯", fontSize = 12.sp, color = Cyan)
                                }
                                TextButton(onClick = { persist(entries.filterIndexed { idx, _ -> idx != i }) }) { Text("刪除", fontSize = 12.sp, color = Red) }
                            }
                        }
                    }
                }

                if (showDlg) {
                    AlertDialog(
                        onDismissRequest = { showDlg = false },
                        title = { Text(if (editIdx < 0) "新增密碼" else "編輯密碼") },
                        text = {
                            Column {
                                VaultTextField("名稱(例:Gmail)", fTitle) { fTitle = it }
                                Spacer(Modifier.height(8.dp))
                                VaultTextField("帳號", fUser) { fUser = it }
                                Spacer(Modifier.height(8.dp))
                                VaultTextField("密碼", fPass) { fPass = it }
                                Spacer(Modifier.height(8.dp))
                                VaultTextField("備註(選填)", fNote) { fNote = it }
                            }
                        },
                        confirmButton = {
                            TextButton(onClick = {
                                val ne = VaultEntry(fTitle.trim(), fUser.trim(), fPass, fNote.trim())
                                val list = if (editIdx < 0) entries + ne else entries.mapIndexed { idx, old -> if (idx == editIdx) ne else old }
                                persist(list); showDlg = false
                            }) { Text("儲存") }
                        },
                        dismissButton = { TextButton(onClick = { showDlg = false }) { Text("取消") } }
                    )
                }
            }
        }
    }
}

@Composable
fun RemoveScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    fun open(action: String) {
        try { ctx.startActivity(Intent(action)) }
        catch (e: Exception) { try { ctx.startActivity(Intent(Settings.ACTION_SETTINGS)) } catch (_: Exception) {} }
    }
    fun web(url: String) {
        try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {}
    }

    // 🔑 解藥查詢狀態
    var decBusy by remember { mutableStateOf(false) }
    var decFamily by remember { mutableStateOf<Family?>(null) }
    var decMsg by remember { mutableStateOf("") }
    var manualText by remember { mutableStateOf("") }

    fun autoDetect() {
        if (!FileScanner.hasStorageAccess(ctx)) {
            Toast.makeText(ctx, "請先到「掃描 → 檔案掃描」授予『所有檔案存取權』,再回來自動偵測。", Toast.LENGTH_LONG).show()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    ctx.startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                        Uri.parse("package:${ctx.packageName}")))
                } catch (_: Exception) {}
            }
            return
        }
        decBusy = true; decFamily = null; decMsg = ""
        scope.launch {
            val fam = withContext(Dispatchers.IO) {
                val scan = FileScanner.scanAllStorage(ctx)
                if (scan.encrypted > 0 || scan.notes > 0) scan.family else null
            }
            decBusy = false
            if (fam != null) decFamily = fam
            else decMsg = "✅ 沒有偵測到被加密的檔案或勒索信,你的手機看起來沒被勒索病毒加密。"
        }
    }

    fun manualLookup() {
        decMsg = ""
        decFamily = RansomwareDb.lookup(manualText) ?: RansomwareDb.unknown()
    }

    Column(Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.Build, null, tint = Cyan, modifier = Modifier.size(28.dp))
            Spacer(Modifier.width(8.dp))
            Text("清除勒索病毒", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 20.sp)
        }

        // 🔑 解藥查詢(救回被加密的檔案)
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) {
            Column(Modifier.padding(16.dp)) {
                Text("🔑 解藥查詢(救回被加密的檔案)", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Spacer(Modifier.height(4.dp))
                Text(
                    "清掉病毒 ≠ 救回檔案。被加密的檔要靠「解藥」。這裡幫你辨識是哪一隻勒索病毒、有沒有免費解藥。" +
                        "⚠️ 沒有任何工具能破解所有勒索病毒,聲稱「一鍵破解」的多半是詐騙。",
                    color = TxtDim, fontSize = 12.5.sp
                )
                Spacer(Modifier.height(10.dp))
                Button(
                    onClick = { autoDetect() }, enabled = !decBusy, modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                ) {
                    if (decBusy) {
                        CircularProgressIndicator(Modifier.size(18.dp), color = Color(0xFF04131A), strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp)); Text("偵測中…", fontWeight = FontWeight.Bold)
                    } else Text("🔍 自動偵測勒索病毒種類", fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = manualText,
                    onValueChange = { manualText = it },
                    label = { Text("或輸入加密副檔名 / 勒索信檔名") },
                    placeholder = { Text(".locky、photo.jpg.wncry、_readme.txt") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    textStyle = androidx.compose.ui.text.TextStyle(color = Color(0xFFE8EEFC)),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Cyan, unfocusedBorderColor = Color(0xFF2A3A57), cursorColor = Cyan
                    )
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { manualLookup() }, enabled = manualText.isNotBlank(), modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                    ) { Text("查詢", fontWeight = FontWeight.Bold) }
                    OutlinedButton(onClick = { web(RansomwareDb.NO_MORE_RANSOM) }, modifier = Modifier.weight(1f)) {
                        Text("免費解藥資料庫", fontSize = 12.sp)
                    }
                }
                if (decMsg.isNotBlank()) {
                    Spacer(Modifier.height(10.dp))
                    Text(decMsg, color = Green, fontSize = 13.sp)
                }
                decFamily?.let { f ->
                    val fc = if (f.decryptorAvailable) Green else Amber
                    Spacer(Modifier.height(12.dp))
                    Surface(color = fc.copy(alpha = 0.12f), shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(14.dp)) {
                            Text("🧬 家族:${f.name}", color = fc, fontWeight = FontWeight.Bold)
                            Spacer(Modifier.height(4.dp))
                            Text(
                                if (f.decryptorAvailable) "✅ 有免費解藥 / 已知弱點" else "❌ 無已知免費解法",
                                color = fc, fontWeight = FontWeight.Bold, fontSize = 13.sp
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(f.note, color = TxtDim, fontSize = 13.sp)
                            Spacer(Modifier.height(10.dp))
                            Button(
                                onClick = { web(f.url) },
                                colors = ButtonDefaults.buttonColors(containerColor = fc, contentColor = Color(0xFF04131A))
                            ) {
                                Text(if (f.decryptorAvailable) "🔑 開啟免費解藥工具" else "🔑 上傳樣本比對", fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            }
        }

        Text(
            "手機被鎖、跳出勒索畫面時,照這些步驟把病毒清掉、把手機搶回來。" +
                "注意:清病毒 ≠ 解密檔案——清掉後「鎖螢幕型」就解決;「加密型」的檔案要用上面的「解藥查詢」或從備份救援。" +
                "想全自動清病毒,請用「自動清除」分頁。",
            color = TxtDim, fontSize = 13.sp, modifier = Modifier.padding(vertical = 10.dp)
        )
        StepCard("1", "立刻斷網", "關閉 Wi-Fi 與行動網路,阻止病毒擴散與回傳資料。", null, null, ::open)
        StepCard("2", "進入安全模式", "長按電源鍵 → 長按「關機」→ 選「重新啟動進入安全模式」。安全模式會暫停所有第三方 App,勒索畫面通常就會消失。", null, null, ::open)
        StepCard("3", "解除裝置管理員", "惡意 App 常取得此權限來阻止被移除,要先取消它的勾選。", Settings.ACTION_SECURITY_SETTINGS, "開啟安全性設定", ::open)
        StepCard("4", "關閉可疑的無障礙服務", "勒索/詐騙 App 常濫用無障礙權限。把不認識的服務關掉。", Settings.ACTION_ACCESSIBILITY_SETTINGS, "開啟無障礙設定", ::open)
        StepCard("5", "移除可疑 App", "找最近安裝、來路不明的 App,直接解除安裝。", Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS, "開啟應用程式清單", ::open)
        StepCard("6", "最後手段:恢復原廠", "若以上都移不掉,恢復原廠會清掉整支手機(含病毒),再從乾淨備份還原。", Settings.ACTION_SETTINGS, "開啟設定", ::open)
        Spacer(Modifier.height(4.dp))
        Surface(color = Card, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
            Text("⛔ 全程不要付贖金——付了多半拿不回,還會被標記再次下手。也別相信任何「一鍵解鎖/破解」工具。",
                color = Red, fontSize = 12.sp, modifier = Modifier.padding(12.dp))
        }
    }
}

@Composable
fun ScamScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()

    // --- 簡訊詐騙掃描 ---
    var smsBusy by remember { mutableStateOf(false) }
    var smsDone by remember { mutableStateOf(false) }
    var smsResults by remember { mutableStateOf<List<ScamSms>>(emptyList()) }
    var smsHasPerm by remember { mutableStateOf(SmsScanner.hasPermission(ctx)) }

    fun doSmsScan() {
        smsBusy = true; smsDone = false
        scope.launch {
            val r = withContext(Dispatchers.IO) { SmsScanner.scanInbox(ctx) }
            smsResults = r; smsBusy = false; smsDone = true
        }
    }

    val smsPermLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        smsHasPerm = granted
        if (granted) doSmsScan()
    }

    // --- 通話掃描(來電過濾角色)---
    var hasCallRole by remember {
        mutableStateOf(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ctx.getSystemService(RoleManager::class.java)
                    ?.isRoleHeld(RoleManager.ROLE_CALL_SCREENING) == true
            } else false
        )
    }
    val roleLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            hasCallRole = ctx.getSystemService(RoleManager::class.java)
                ?.isRoleHeld(RoleManager.ROLE_CALL_SCREENING) == true
        }
    }
    fun requestCallRole() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val rm = ctx.getSystemService(RoleManager::class.java) ?: return
            if (rm.isRoleAvailable(RoleManager.ROLE_CALL_SCREENING)) {
                roleLauncher.launch(rm.createRequestRoleIntent(RoleManager.ROLE_CALL_SCREENING))
            }
        }
    }

    fun openSettings(action: String) {
        try { ctx.startActivity(Intent(action)) }
        catch (_: Exception) { try { ctx.startActivity(Intent(Settings.ACTION_SETTINGS)) } catch (_: Exception) {} }
    }

    Column(Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.Warning, null, tint = Color(0xFFFFB454), modifier = Modifier.size(28.dp))
            Spacer(Modifier.width(8.dp))
            Text("詐騙防護", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 20.sp)
        }
        Text(
            "把可疑的簡訊、LINE、Gmail 訊息貼上或分享給 VirusShield,立刻判斷是不是詐騙。" +
                "判讀全在手機本機完成,不會上傳。",
            color = TxtDim, fontSize = 13.sp, modifier = Modifier.padding(vertical = 10.dp)
        )

        // 0) 貼上 / 分享訊息檢查(兩個版本都有)
        var pasteText by remember { mutableStateOf("") }
        var pasteVerdict by remember { mutableStateOf<ScamDetector.Verdict?>(null) }
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
            Column(Modifier.padding(16.dp)) {
                Text("貼上 / 分享訊息檢查", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Spacer(Modifier.height(6.dp))
                Text(
                    "在簡訊 / LINE / Gmail 把可疑訊息「分享」給本 App,或直接貼到下面,按檢查。",
                    color = TxtDim, fontSize = 13.sp
                )
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = pasteText,
                    onValueChange = { pasteText = it; pasteVerdict = null },
                    label = { Text("貼上要檢查的訊息") },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 90.dp),
                    textStyle = androidx.compose.ui.text.TextStyle(color = Color(0xFFE8EEFC)),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Cyan, unfocusedBorderColor = Color(0xFF2A3A57), cursorColor = Cyan
                    )
                )
                Spacer(Modifier.height(10.dp))
                Button(
                    enabled = pasteText.isNotBlank(),
                    onClick = { pasteVerdict = ScamDetector.check(pasteText) },
                    colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                ) { Text("檢查", fontWeight = FontWeight.Bold) }
                pasteVerdict?.let { v ->
                    Spacer(Modifier.height(12.dp))
                    val (bg, title, tint) = when (v.level) {
                        ScamDetector.Level.HIGH -> Triple(Color(0xFF3A2430), "⛔ 高風險詐騙", Red)
                        ScamDetector.Level.SUSPICIOUS -> Triple(Color(0xFF33301A), "⚠️ 可疑", Color(0xFFFFB454))
                        ScamDetector.Level.CLEAN -> Triple(Color(0xFF14331F), "✓ 沒有明顯詐騙特徵", Color(0xFF6FE3A6))
                    }
                    Surface(color = bg, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(12.dp)) {
                            Text(title, color = tint, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            Spacer(Modifier.height(4.dp))
                            v.reasons.forEach { Text("• $it", color = TxtDim, fontSize = 12.5.sp) }
                        }
                    }
                }
            }
        }

        // ①② 全自動偵測:只有 full 版(GitHub)才有;Google Play 合規版不含
        if (BuildConfig.AUTO_SCAN) {
        // 1) 即時畫面偵測(無障礙)
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
            Column(Modifier.padding(16.dp)) {
                Text("① 即時詐騙偵測(全手機)", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Spacer(Modifier.height(6.dp))
                Text(
                    "開啟後,VirusShield 會在背景讀取你正在看的畫面文字(Gmail、LINE、簡訊、瀏覽器等)," +
                        "一偵測到像詐騙的內容——假中獎、假客服、要你點連結或給驗證碼——就當下跳通知警告你。",
                    color = TxtDim, fontSize = 13.sp
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    "註:文字只在手機本機比對,不會上傳。需要你到「無障礙」手動開啟「VirusShield」。",
                    color = Color(0xFF5C6F94), fontSize = 11.5.sp
                )
                Spacer(Modifier.height(10.dp))
                OutlinedButton(
                    onClick = { openSettings(Settings.ACTION_ACCESSIBILITY_SETTINGS) },
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Cyan)
                ) { Text("開啟無障礙設定") }
            }
        }

        // 2) 簡訊詐騙掃描
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
            Column(Modifier.padding(16.dp)) {
                Text("② 簡訊詐騙掃描", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Spacer(Modifier.height(6.dp))
                Text("掃描收件匣裡的簡訊,找出可疑的詐騙訊息。", color = TxtDim, fontSize = 13.sp)
                Spacer(Modifier.height(10.dp))
                Button(
                    enabled = !smsBusy,
                    onClick = {
                        if (SmsScanner.hasPermission(ctx)) { smsHasPerm = true; doSmsScan() }
                        else smsPermLauncher.launch(Manifest.permission.READ_SMS)
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                ) { Text(if (smsBusy) "掃描中…" else "開始掃描簡訊", fontWeight = FontWeight.Bold) }

                if (smsDone) {
                    Spacer(Modifier.height(12.dp))
                    if (smsResults.isEmpty()) {
                        Text("✓ 沒有在簡訊中發現可疑詐騙內容。", color = Color(0xFF53D08A), fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    } else {
                        Text("找到 ${smsResults.size} 則可疑訊息:", color = Color(0xFFFFB454), fontSize = 13.sp, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(8.dp))
                        smsResults.forEach { s ->
                            val high = s.verdict.level == ScamDetector.Level.HIGH
                            val bg = if (high) Color(0xFF3A2430) else Color(0xFF33301A)
                            Surface(color = bg, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
                                Column(Modifier.padding(12.dp)) {
                                    Text(
                                        (if (high) "⚠️ 高風險詐騙  " else "⚠️ 可疑  ") + s.address,
                                        color = if (high) Red else Color(0xFFFFB454),
                                        fontWeight = FontWeight.Bold, fontSize = 13.sp
                                    )
                                    Spacer(Modifier.height(4.dp))
                                    Text(s.snippet, color = TxtDim, fontSize = 12.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                                    if (s.verdict.reasons.isNotEmpty()) {
                                        Spacer(Modifier.height(4.dp))
                                        Text("原因:" + s.verdict.reasons.joinToString("、"),
                                            color = Color(0xFF9FB0CC), fontSize = 11.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        } // end if (BuildConfig.AUTO_SCAN)

        // 3) 通話掃描
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
            Column(Modifier.padding(16.dp)) {
                Text("③ 通話掃描(來電過濾)", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Spacer(Modifier.height(6.dp))
                Text(
                    "把 VirusShield 設為「來電過濾」App 後,接到可疑號碼(隱藏號碼、不明國際來電等)會跳通知提醒你小心詐騙。",
                    color = TxtDim, fontSize = 13.sp
                )
                Spacer(Modifier.height(10.dp))
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                    Text("此功能需要 Android 10 以上。", color = Color(0xFF5C6F94), fontSize = 12.sp)
                } else if (hasCallRole) {
                    Text("✓ 已設為來電過濾 App,來電會自動掃描。", color = Color(0xFF53D08A), fontSize = 13.sp, fontWeight = FontWeight.Bold)
                } else {
                    Button(
                        onClick = { requestCallRole() },
                        colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                    ) { Text("設為來電過濾 App", fontWeight = FontWeight.Bold) }
                }
            }
        }

        Surface(color = Card, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
            Text(
                "⛔ 任何人要你「給驗證碼、匯款、點陌生連結、下載遠端操控 App」幾乎都是詐騙。先掛電話、不要點,打 165 反詐騙專線求證。",
                color = Red, fontSize = 12.sp, modifier = Modifier.padding(12.dp)
            )
        }
    }
}

@Composable
fun StepCard(num: String, title: String, desc: String, action: String?, btn: String?, open: (String) -> Unit) {
    Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp)) {
        Row(Modifier.padding(14.dp)) {
            Box(
                Modifier.size(28.dp).background(Cyan.copy(alpha = 0.18f), RoundedCornerShape(50)),
                contentAlignment = Alignment.Center
            ) { Text(num, color = Cyan, fontWeight = FontWeight.Bold, fontSize = 14.sp) }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(title, color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Spacer(Modifier.height(3.dp))
                Text(desc, color = TxtDim, fontSize = 13.sp)
                if (action != null && btn != null) {
                    Spacer(Modifier.height(10.dp))
                    OutlinedButton(
                        onClick = { open(action) },
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Cyan)
                    ) { Text(btn) }
                }
            }
        }
    }
}

@Composable
fun BypassDialog(onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    var apps by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    val selected = remember { mutableStateListOf<String>().apply { addAll(Prefs.bypassApps(ctx)) } }

    LaunchedEffect(Unit) {
        val list = withContext(Dispatchers.IO) {
            val pm = ctx.packageManager
            val main = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            pm.queryIntentActivities(main, 0)
                .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
                .distinctBy { it.first }
                .filter { it.first != ctx.packageName }
                .sortedBy { it.second.lowercase() }
        }
        apps = list
        loading = false
    }

    Dialog(onDismissRequest = onDismiss) {
        Surface(
            color = Card, shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth().fillMaxHeight(0.85f)
        ) {
            Column(Modifier.padding(16.dp)) {
                Text("選擇要「略過 VPN」的 App", color = Color(0xFFE8EEFC),
                    fontWeight = FontWeight.Bold, fontSize = 17.sp)
                Spacer(Modifier.height(4.dp))
                Text("打勾的 App 不會走 VPN,改用原本的網路。", color = TxtDim, fontSize = 12.sp)
                Spacer(Modifier.height(10.dp))
                if (loading) {
                    Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = Cyan)
                    }
                } else {
                    LazyColumn(Modifier.weight(1f)) {
                        items(apps) { app ->
                            val pkg = app.first
                            val label = app.second
                            val checked = selected.contains(pkg)
                            Row(
                                Modifier.fillMaxWidth()
                                    .clickable { if (checked) selected.remove(pkg) else selected.add(pkg) }
                                    .padding(vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Checkbox(
                                    checked = checked,
                                    onCheckedChange = { c ->
                                        if (c) { if (!selected.contains(pkg)) selected.add(pkg) }
                                        else selected.remove(pkg)
                                    },
                                    colors = CheckboxDefaults.colors(checkedColor = Cyan)
                                )
                                Spacer(Modifier.width(6.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(label, color = Color(0xFFE8EEFC), fontSize = 14.sp,
                                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(pkg, color = Color(0xFF5C6F94), fontSize = 10.5.sp,
                                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(10.dp))
                Button(
                    onClick = { Prefs.setBypassApps(ctx, selected.toHashSet()); onDismiss() },
                    modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                ) { Text("完成(儲存)", fontWeight = FontWeight.Bold) }
            }
        }
    }
}

@Composable
fun PwnedScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var pwd by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<PwnedCheck.Result?>(null) }

    Column(Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())) {
        Text("密碼外洩檢查", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 20.sp)
        Spacer(Modifier.height(6.dp))
        Text(
            "查你的密碼有沒有出現在已知的資料外洩事件裡。只會送出密碼雜湊的前 5 碼(k-匿名)," +
                "完整密碼絕不離開手機。",
            color = TxtDim, fontSize = 13.sp
        )
        Spacer(Modifier.height(14.dp))
        OutlinedTextField(
            value = pwd,
            onValueChange = { pwd = it; result = null },
            label = { Text("輸入要檢查的密碼") },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            modifier = Modifier.fillMaxWidth(),
            textStyle = androidx.compose.ui.text.TextStyle(color = Color(0xFFE8EEFC)),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = Cyan, unfocusedBorderColor = Color(0xFF2A3A57), cursorColor = Cyan
            )
        )
        Spacer(Modifier.height(12.dp))
        Button(
            enabled = !busy && pwd.isNotEmpty(),
            onClick = {
                busy = true; result = null
                scope.launch {
                    val r = withContext(Dispatchers.IO) { PwnedCheck.check(pwd) }
                    busy = false; result = r
                }
            },
            colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
        ) { Text(if (busy) "檢查中…" else "檢查", fontWeight = FontWeight.Bold) }

        result?.let { r ->
            Spacer(Modifier.height(16.dp))
            val (bg, title, body) = when {
                r.error != null -> Triple(Card, "無法檢查", r.error ?: "查詢失敗")
                r.leaked -> Triple(
                    Color(0xFF3A2430), "⚠️ 這個密碼已外洩",
                    "在已知外洩資料中出現 ${r.count} 次。強烈建議:凡是用過這組密碼的帳號都立刻改掉,並改用沒用過的新密碼。"
                )
                else -> Triple(
                    Color(0xFF14331F), "✓ 沒有在已知外洩中發現",
                    "這組密碼目前沒被收錄在外洩資料庫,但這不代表 100% 安全。仍建議每個網站用不同密碼。"
                )
            }
            Surface(color = bg, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp)) {
                    Text(title, color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    Spacer(Modifier.height(6.dp))
                    Text(body, color = TxtDim, fontSize = 13.sp)
                }
            }
        }
        Spacer(Modifier.height(16.dp))
        Text(
            "資料來源:Have I Been Pwned(Pwned Passwords)。本功能不需登入、不需你的 Email。",
            color = Color(0xFF5C6F94), fontSize = 12.sp
        )
    }
}

@Composable
fun SettingsScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()

    var vpnOn by remember { mutableStateOf(Prefs.isVpnOn(ctx)) }
    var remoteOn by remember { mutableStateOf(Prefs.isRemoteVpnOn(ctx)) }
    var wgConf by remember { mutableStateOf(Prefs.wgConfig(ctx)) }
    var wgBusy by remember { mutableStateOf(false) }
    var wgMsg by remember { mutableStateOf(if (remoteOn) "先前已設定" else "") }

    val vpnConsent = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            DnsGuardVpnService.start(ctx)
            vpnOn = true
        } else {
            vpnOn = false
        }
    }

    // 連上遠端 WireGuard VPN(背景執行,連線前先停掉釣魚攔截 VPN——兩者互斥)
    val connectWg: () -> Unit = connect@{
        if (wgConf.isBlank()) { wgMsg = "請先貼上 WireGuard 設定檔內容"; return@connect }
        wgBusy = true
        wgMsg = "連線中…"
        DnsGuardVpnService.stop(ctx)
        vpnOn = false
        Prefs.setWgConfig(ctx, wgConf)
        scope.launch {
            val err = withContext(Dispatchers.IO) { WgManager.connect(ctx, wgConf, Prefs.bypassApps(ctx)) }
            wgBusy = false
            if (err == null) {
                remoteOn = true; Prefs.setRemoteVpn(ctx, true); wgMsg = "已連線 ✓"
            } else {
                remoteOn = false; Prefs.setRemoteVpn(ctx, false); wgMsg = "連線失敗:$err"
            }
        }
    }
    val wgConsent = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) connectWg()
        else wgMsg = "未授權 VPN,無法連線"
    }

    val premium = LocalPremium.current
    val upgrade = LocalUpgrade.current

    Column(Modifier.fillMaxSize().padding(16.dp).verticalScroll(rememberScrollState())) {
        Text("即時防護設定", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 20.sp)
        Spacer(Modifier.height(14.dp))

        // Premium 會員狀態
        Surface(
            color = if (premium) Green.copy(alpha = 0.12f) else Cyan.copy(alpha = 0.12f),
            shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
        ) {
            Column(Modifier.padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (premium) Icons.Default.Verified else Icons.Default.WorkspacePremium,
                        null, tint = if (premium) Green else Cyan, modifier = Modifier.size(24.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(if (premium) "Premium 會員(已解鎖清除功能)" else "升級 Premium",
                        color = if (premium) Green else Cyan, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                }
                Spacer(Modifier.height(6.dp))
                Text(
                    if (premium) "你已可使用刪除惡意檔、一鍵清除、移除可疑 App 等清除功能。訂閱管理請到 Google Play →「訂閱」。"
                    else "偵測與掃描免費。訂閱後解鎖「刪除惡意檔 / 一鍵清除 / 移除可疑 App」等清除功能,每月自動續訂、可隨時取消。",
                    color = TxtDim, fontSize = 12.5.sp
                )
                if (!premium) {
                    Spacer(Modifier.height(10.dp))
                    Button(
                        onClick = upgrade,
                        colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                    ) { Text("查看訂閱方案", fontWeight = FontWeight.Bold) }
                }
            }
        }
        Spacer(Modifier.height(14.dp))

        var rtOn by remember { mutableStateOf(Prefs.isRealtimeOn(ctx)) }
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("🛡️ 即時防護(最強)", color = Cyan, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(4.dp))
                        Text("新 App 一安裝就立刻檢查權限,發現危險組合(裝置管理員+覆蓋+無障礙):高風險會「自動彈出移除視窗」,中風險跳通知——在它鎖住你之前先攔下。",
                            color = TxtDim, fontSize = 13.sp)
                    }
                    Spacer(Modifier.width(10.dp))
                    Switch(
                        checked = rtOn,
                        onCheckedChange = { on ->
                            rtOn = on
                            Prefs.setRealtime(ctx, on)
                            if (on) RealtimeGuardService.start(ctx) else RealtimeGuardService.stop(ctx)
                        },
                        colors = SwitchDefaults.colors(checkedThumbColor = Color(0xFF04131A), checkedTrackColor = Cyan)
                    )
                }
                Spacer(Modifier.height(8.dp))
                Text("註:高風險 App 會自動彈出系統移除視窗,但仍需你按「確定」才會真的移除——Android 不允許任何第三方 App 靜默移除別的 App。這已是第三方 App 的最強防護。",
                    color = Color(0xFF5C6F94), fontSize = 11.5.sp)
            }
        }
        if (BuildConfig.AUTO_SCAN) {
        Spacer(Modifier.height(12.dp))

        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                Text("🔗 釣魚網址即時防護", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text(
                    "開啟後,當你在瀏覽器打開疑似釣魚的網站時會立即跳通知警告。" +
                        "需要你到「設定 → 無障礙」手動授權本服務。本服務只讀網址做比對,不上傳任何內容。",
                    color = TxtDim, fontSize = 13.sp
                )
                Spacer(Modifier.height(12.dp))
                Button(
                    onClick = { ctx.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) },
                    colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                ) { Text("前往開啟無障礙防護", fontWeight = FontWeight.Bold) }
            }
        }
        } // end if (BuildConfig.AUTO_SCAN)

        Spacer(Modifier.height(12.dp))
        var updating by remember { mutableStateOf(false) }
        var adOn by remember { mutableStateOf(Prefs.isAdBlockOn(ctx)) }
        var listCount by remember { mutableStateOf(Blocklist.count()) }
        LaunchedEffect(Unit) {
            listCount = withContext(Dispatchers.IO) { Blocklist.countOrLoad(ctx) }
        }
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("🛡️ VPN 式即時攔截(真正擋掉)", color = Cyan, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            "在手機本機架一條本地 VPN,只過濾 DNS 查詢:要連的若是封鎖清單裡的" +
                                "釣魚/惡意網域,直接讓它「連不出去」。其他流量完全不經過、不受影響,也不上傳任何內容。",
                            color = TxtDim, fontSize = 13.sp
                        )
                    }
                    Spacer(Modifier.width(10.dp))
                    Switch(
                        checked = vpnOn,
                        onCheckedChange = { on ->
                            if (on) {
                                // 兩種 VPN 互斥:先中斷遠端 VPN
                                if (remoteOn) {
                                    remoteOn = false; Prefs.setRemoteVpn(ctx, false); wgMsg = ""
                                    scope.launch { withContext(Dispatchers.IO) { WgManager.disconnect(ctx) } }
                                }
                                val prep = VpnService.prepare(ctx)
                                if (prep != null) {
                                    vpnConsent.launch(prep)   // 跳系統授權視窗
                                } else {
                                    DnsGuardVpnService.start(ctx); vpnOn = true
                                }
                            } else {
                                DnsGuardVpnService.stop(ctx); vpnOn = false
                            }
                        },
                        colors = SwitchDefaults.colors(checkedThumbColor = Color(0xFF04131A), checkedTrackColor = Cyan)
                    )
                }
                Spacer(Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("也封鎖廣告 / 追蹤器", color = Color(0xFFE8EEFC), fontSize = 13.5.sp)
                        Text("開啟後更新清單會一併下載廣告/追蹤器網域", color = Color(0xFF5C6F94), fontSize = 11.sp)
                    }
                    Switch(
                        checked = adOn,
                        onCheckedChange = { adOn = it; Prefs.setAdBlock(ctx, it) },
                        colors = SwitchDefaults.colors(checkedThumbColor = Color(0xFF04131A), checkedTrackColor = Cyan)
                    )
                }
                Spacer(Modifier.height(10.dp))
                Text("目前封鎖清單:$listCount 個網域", color = Color(0xFF8FA6CF), fontSize = 12.5.sp)
                Spacer(Modifier.height(8.dp))
                OutlinedButton(
                    enabled = !updating,
                    onClick = {
                        updating = true
                        scope.launch {
                            val n = withContext(Dispatchers.IO) { Blocklist.fetch(ctx, adOn) }
                            updating = false
                            if (n >= 0) listCount = n
                        }
                    },
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Cyan)
                ) { Text(if (updating) "更新中…" else if (adOn) "更新封鎖清單(釣魚 + 廣告)" else "更新封鎖清單(下載最新釣魚網域)") }
                Spacer(Modifier.height(8.dp))
                Text(
                    "註:只擋明確在清單中的網域,不會誤擋正常網站。若用 Chrome,請關掉「安全 DNS / Secure DNS」" +
                        "本攔截才能完整生效(App 自行加密 DNS 會繞過系統 DNS)。",
                    color = Color(0xFF5C6F94), fontSize = 11.5.sp
                )
            }
        }

        Spacer(Modifier.height(12.dp))
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                Text("🌐 遠端 VPN(隱藏 IP / 換國家)", color = Cyan, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text(
                    "貼上你的 WireGuard 設定檔內容,連到外部 VPN 伺服器,把所有流量加密轉出去、" +
                        "隱藏真實 IP。伺服器需自備(向 VPN 服務商申請,或自架);本 App 不內建伺服器。",
                    color = TxtDim, fontSize = 13.sp
                )
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = wgConf,
                    onValueChange = { wgConf = it },
                    label = { Text("WireGuard 設定檔([Interface]...[Peer]...)", fontSize = 12.sp) },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 120.dp),
                    textStyle = androidx.compose.ui.text.TextStyle(color = Color(0xFFE8EEFC), fontSize = 12.sp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Cyan, unfocusedBorderColor = Color(0xFF2A3A57),
                        cursorColor = Cyan
                    )
                )
                Spacer(Modifier.height(10.dp))
                Row {
                    Button(
                        enabled = !wgBusy,
                        onClick = {
                            if (remoteOn) {
                                // 中斷
                                remoteOn = false; Prefs.setRemoteVpn(ctx, false); wgMsg = "已中斷"
                                scope.launch { withContext(Dispatchers.IO) { WgManager.disconnect(ctx) } }
                            } else {
                                val prep = VpnService.prepare(ctx)
                                if (prep != null) wgConsent.launch(prep) else connectWg()
                            }
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (remoteOn) Color(0xFF3A2430) else Cyan,
                            contentColor = if (remoteOn) Color(0xFFFF8BA7) else Color(0xFF04131A)
                        )
                    ) { Text(if (wgBusy) "處理中…" else if (remoteOn) "中斷連線" else "連線", fontWeight = FontWeight.Bold) }
                }
                if (wgMsg.isNotEmpty()) {
                    Spacer(Modifier.height(8.dp))
                    Text("狀態:$wgMsg", color = Color(0xFF8FA6CF), fontSize = 12.5.sp)
                }
                Spacer(Modifier.height(8.dp))
                Text(
                    "註:同一時間只能開一個 VPN,連遠端 VPN 時釣魚攔截會自動讓位(可在設定檔的 DNS 欄填過濾型 DNS 來補)。" +
                        "設定檔含你的私鑰,只存在本機、不上傳。沒有設定檔?可向 Mullvad、ProtonVPN 等服務商下載 WireGuard 設定檔。",
                    color = Color(0xFF5C6F94), fontSize = 11.5.sp
                )
            }
        }

        Spacer(Modifier.height(12.dp))
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                Text("🔒 Kill Switch(斷線保護)", color = Cyan, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text(
                    "防止 VPN 萬一斷線時,流量偷偷走沒加密的網路而漏出真實 IP。" +
                        "Android 最可靠的斷線保護在系統設定裡:把本 App 設為「永遠開啟的 VPN」並勾選「沒有 VPN 就封鎖連線」。",
                    color = TxtDim, fontSize = 13.sp
                )
                Spacer(Modifier.height(12.dp))
                Button(
                    onClick = {
                        val i = runCatching { Intent(Settings.ACTION_VPN_SETTINGS) }
                            .getOrElse { Intent("android.settings.VPN_SETTINGS") }
                        runCatching { ctx.startActivity(i) }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                ) { Text("前往 VPN 設定開啟斷線保護", fontWeight = FontWeight.Bold) }
                Spacer(Modifier.height(8.dp))
                Text(
                    "步驟:進去後點本 App(或齒輪)→ 開「永遠開啟的 VPN」→ 開「沒有 VPN 就封鎖連線」。" +
                        "(遠端 WireGuard VPN 本身就是「連不上就不放行」的設計,再加這個最保險。)",
                    color = Color(0xFF5C6F94), fontSize = 11.5.sp
                )
            }
        }

        Spacer(Modifier.height(12.dp))
        var ipBusy by remember { mutableStateOf(false) }
        var ipInfo by remember { mutableStateOf<IpCheck.IpInfo?>(null) }
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                Text("🛰️ IP 洩漏檢測", color = Cyan, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text(
                    "查你「現在對外顯示」的 IP 與國家。開 VPN 前後各查一次比對:開了 VPN 之後若" +
                        "國家沒變、或還查得到 IPv6,就是有漏。",
                    color = TxtDim, fontSize = 13.sp
                )
                Spacer(Modifier.height(12.dp))
                Button(
                    enabled = !ipBusy,
                    onClick = {
                        ipBusy = true; ipInfo = null
                        scope.launch {
                            val r = withContext(Dispatchers.IO) { IpCheck.check() }
                            ipBusy = false; ipInfo = r
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
                ) { Text(if (ipBusy) "檢查中…" else "檢查我目前的對外 IP", fontWeight = FontWeight.Bold) }

                ipInfo?.let { info ->
                    Spacer(Modifier.height(12.dp))
                    if (info.error != null) {
                        Text("檢查失敗:${info.error}", color = Color(0xFFFF8BA7), fontSize = 13.sp)
                    } else {
                        Text("對外 IPv4:${info.ipv4 ?: "(查不到)"}", color = Color(0xFFE8EEFC), fontSize = 13.5.sp)
                        Spacer(Modifier.height(4.dp))
                        if (info.ipv6 != null) {
                            Text("對外 IPv6:${info.ipv6}", color = Color(0xFFFFB84D), fontSize = 13.5.sp)
                            Text("⚠️ 偵測到對外 IPv6。開 VPN 時這可能漏你的真實位置——" +
                                "請在 WireGuard 設定檔的 AllowedIPs 加入 ::/0,或在手機關閉 IPv6。",
                                color = Color(0xFFFFB84D), fontSize = 11.5.sp)
                        } else {
                            Text("對外 IPv6:無(較安全)", color = Color(0xFF6FE3A6), fontSize = 13.5.sp)
                        }
                        Spacer(Modifier.height(4.dp))
                        Text("國家:${info.country ?: "(未知)"}", color = Color(0xFFE8EEFC), fontSize = 13.5.sp)
                        if (info.org != null) {
                            Spacer(Modifier.height(4.dp))
                            Text("網路供應商:${info.org}", color = Color(0xFF8FA6CF), fontSize = 12.5.sp)
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                Text(
                    "註:這查的是你自己的對外 IP,不會送出任何個人資料。WebRTC 洩漏屬於瀏覽器層," +
                        "App 無法完全阻擋,若很在意可在瀏覽器停用 WebRTC。",
                    color = Color(0xFF5C6F94), fontSize = 11.5.sp
                )
            }
        }

        Spacer(Modifier.height(12.dp))
        var showBypass by remember { mutableStateOf(false) }
        var bypassCount by remember { mutableStateOf(Prefs.bypassApps(ctx).size) }
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                Text("🔀 分流 Bypasser", color = Cyan, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text(
                    "選擇哪些 App「不走 VPN」(用原本的網路)。例如銀行 App 可略過,避免換國家被風控。" +
                        "兩種 VPN(釣魚攔截 / 遠端 VPN)都會套用。",
                    color = TxtDim, fontSize = 13.sp
                )
                Spacer(Modifier.height(10.dp))
                Text("目前略過:$bypassCount 個 App", color = Color(0xFF8FA6CF), fontSize = 12.5.sp)
                Spacer(Modifier.height(8.dp))
                OutlinedButton(
                    onClick = { showBypass = true },
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Cyan)
                ) { Text("選擇要略過 VPN 的 App") }
                Spacer(Modifier.height(8.dp))
                Text("改動後下次連 VPN 生效;若 VPN 正開著,請關掉再開一次。",
                    color = Color(0xFF5C6F94), fontSize = 11.5.sp)
            }
        }
        if (showBypass) {
            BypassDialog(onDismiss = {
                showBypass = false
                bypassCount = Prefs.bypassApps(ctx).size
            })
        }

        Spacer(Modifier.height(12.dp))
        Surface(color = Card, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                Text("🔔 通知權限", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                Text("Android 13 以上需要通知權限,警告才跳得出來。", color = TxtDim, fontSize = 13.sp)
                Spacer(Modifier.height(12.dp))
                OutlinedButton(
                    onClick = {
                        val i = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:${ctx.packageName}"))
                        ctx.startActivity(i)
                    },
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Cyan)
                ) { Text("開啟本 App 的設定") }
            }
        }

        Spacer(Modifier.height(16.dp))
        Text(
            "ℹ️ 本 App 所有掃描與判讀都在手機本機完成,不會蒐集或上傳你的資料。",
            color = Color(0xFF5C6F94), fontSize = 12.sp
        )
    }
}
