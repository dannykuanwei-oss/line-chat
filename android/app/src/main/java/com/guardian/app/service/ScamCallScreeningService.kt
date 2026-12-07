package com.guardian.app.service

import android.os.Build
import android.telecom.Call
import android.telecom.CallScreeningService
import com.guardian.app.notify.Notifier
import com.guardian.app.scam.ScamNumberDb

/**
 * 通話掃描:攔截「來電篩選」事件,依號碼特徵判斷是否疑似詐騙並跳通知。
 *
 * 一律放行電話(不自動封鎖,避免誤擋重要來電),只在可疑時立即提醒。
 * 需要使用者把本 App 設為「來電篩選 App」(RoleManager)才會收到事件。
 * 只讀號碼,不錄音、不上傳。
 */
class ScamCallScreeningService : CallScreeningService() {

    override fun onScreenCall(callDetails: Call.Details) {
        // 放行這通電話
        respondToCall(callDetails, CallResponse.Builder().build())

        val isIncoming =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
                callDetails.callDirection == Call.Details.DIRECTION_INCOMING
            else true
        if (!isIncoming) return

        val number = callDetails.handle?.schemeSpecificPart ?: ""
        val (suspect, reason) = ScamNumberDb.assess(number)
        if (suspect) {
            Notifier.warnCall(this, number.ifEmpty { "未顯示號碼" }, reason)
        }
    }
}
