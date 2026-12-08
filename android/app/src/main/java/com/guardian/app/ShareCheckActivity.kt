package com.guardian.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.guardian.app.scam.ScamDetector
import com.guardian.app.ui.theme.*

/**
 * 分享給 App 檢查:在簡訊 / LINE / Gmail 等把可疑訊息「分享」到本 App,
 * 立刻用本機詐騙判讀顯示風險。合規做法,不需要讀取權限、不上傳任何內容。
 */
class ShareCheckActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val shared = when (intent?.action) {
            Intent.ACTION_SEND -> intent.getStringExtra(Intent.EXTRA_TEXT) ?: ""
            else -> ""
        }
        setContent {
            MaterialTheme {
                Surface(color = Bg, modifier = Modifier.fillMaxSize()) {
                    ShareResult(shared) { finish() }
                }
            }
        }
    }
}

@Composable
private fun ShareResult(text: String, onClose: () -> Unit) {
    val verdict = remember(text) { ScamDetector.check(text) }
    Column(
        Modifier.fillMaxSize().padding(18.dp).verticalScroll(rememberScrollState())
    ) {
        Text("詐騙檢查結果", color = Color(0xFFE8EEFC), fontWeight = FontWeight.Bold, fontSize = 20.sp)
        Spacer(Modifier.height(4.dp))
        Text("Antivirus Vaccine · 本機判讀,內容不上傳", color = TxtDim, fontSize = 12.5.sp)
        Spacer(Modifier.height(16.dp))

        val (bg, title, tint) = when (verdict.level) {
            ScamDetector.Level.HIGH -> Triple(Color(0xFF3A2430), "⛔ 高風險詐騙 — 強烈建議不要照做", Red)
            ScamDetector.Level.SUSPICIOUS -> Triple(Color(0xFF33301A), "⚠️ 可疑 — 有詐騙特徵,請提高警覺", Color(0xFFFFB454))
            ScamDetector.Level.CLEAN -> Triple(Color(0xFF14331F), "✓ 沒有發現明顯詐騙特徵", Color(0xFF6FE3A6))
        }
        Surface(color = bg, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                Text(title, color = tint, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Spacer(Modifier.height(8.dp))
                verdict.reasons.forEach { r ->
                    Text("• $r", color = TxtDim, fontSize = 13.sp, modifier = Modifier.padding(vertical = 2.dp))
                }
                if (verdict.level != ScamDetector.Level.CLEAN) {
                    Spacer(Modifier.height(8.dp))
                    Text("👉 拿不準就不要回、不要點,改打 165 反詐騙專線求證。",
                        color = tint, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                }
            }
        }

        if (text.isNotBlank()) {
            Spacer(Modifier.height(16.dp))
            Text("你分享的內容:", color = TxtDim, fontSize = 12.5.sp)
            Spacer(Modifier.height(4.dp))
            Surface(color = Card, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                Text(text, color = Color(0xFFE8EEFC), fontSize = 13.sp, modifier = Modifier.padding(12.dp))
            }
        }

        Spacer(Modifier.height(20.dp))
        Button(
            onClick = onClose,
            modifier = Modifier.align(Alignment.End),
            colors = ButtonDefaults.buttonColors(containerColor = Cyan, contentColor = Color(0xFF04131A))
        ) { Text("關閉", fontWeight = FontWeight.Bold) }
    }
}
