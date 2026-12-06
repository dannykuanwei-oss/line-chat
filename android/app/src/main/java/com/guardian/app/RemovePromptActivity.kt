package com.guardian.app

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity

/**
 * 透明的中繼 Activity:被即時防護叫起後,立刻彈出系統的「解除安裝」視窗,然後自己關閉。
 * 本身沒有畫面,使用者看到的就是系統移除確認框。
 *
 * 注意:仍需使用者在系統視窗按「確定」才會移除——Android 不允許 App 靜默移除別的 App。
 */
class RemovePromptActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pkg = intent?.getStringExtra(EXTRA_PKG)
        if (!pkg.isNullOrEmpty()) {
            try {
                startActivity(
                    Intent(Intent.ACTION_DELETE, Uri.parse("package:$pkg"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            } catch (e: Exception) {
            }
        }
        finish()
    }

    companion object {
        const val EXTRA_PKG = "pkg"
    }
}
