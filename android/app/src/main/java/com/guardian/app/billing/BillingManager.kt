package com.guardian.app.billing

import android.app.Activity
import android.content.Context
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Google Play 訂閱管理:Premium 解鎖「清除病毒」相關動作(偵測永遠免費)。
 *
 * 在 Play Console 需建立一個「訂閱」商品:
 *   商品 ID = virusshield_premium_monthly
 *   基本方案 = 每月自動續訂(monthly, auto-renewing)
 *
 * 側載(非 Google Play 安裝)無法真正扣款;那種情況 isPremium 會維持 false,
 * 但 full 版在 App 端會直接視為已解鎖(見 MainActivity)。
 */
class BillingManager(context: Context) {

    companion object {
        const val PRODUCT_ID = "virusshield_premium_monthly"
    }

    private val _isPremium = MutableStateFlow(false)
    val isPremium: StateFlow<Boolean> = _isPremium

    private val _priceText = MutableStateFlow<String?>(null)
    val priceText: StateFlow<String?> = _priceText

    private val _status = MutableStateFlow("")
    val status: StateFlow<String> = _status

    private var productDetails: ProductDetails? = null

    private val purchasesListener = PurchasesUpdatedListener { result, purchases ->
        when (result.responseCode) {
            BillingClient.BillingResponseCode.OK -> purchases?.forEach { handlePurchase(it) }
            BillingClient.BillingResponseCode.USER_CANCELED -> _status.value = "已取消訂閱流程"
            else -> _status.value = "購買未完成(代碼 ${result.responseCode})"
        }
    }

    private val client: BillingClient = BillingClient.newBuilder(context)
        .setListener(purchasesListener)
        .enablePendingPurchases(
            PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
        )
        .build()

    /** 連線到 Google Play,載入商品與目前訂閱狀態。 */
    fun connect() {
        if (client.isReady) { refresh(); return }
        client.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                    queryProduct()
                    refresh()
                }
            }
            override fun onBillingServiceDisconnected() { /* 下次操作時會自動重連 */ }
        })
    }

    private fun queryProduct() {
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(
                listOf(
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(PRODUCT_ID)
                        .setProductType(BillingClient.ProductType.SUBS)
                        .build()
                )
            ).build()
        client.queryProductDetailsAsync(params) { result, list ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK && list.isNotEmpty()) {
                productDetails = list[0]
                val phase = list[0].subscriptionOfferDetails
                    ?.firstOrNull()?.pricingPhases?.pricingPhaseList?.firstOrNull()
                _priceText.value = phase?.formattedPrice
            }
        }
    }

    /** 重新查詢目前是否有有效訂閱。 */
    fun refresh() {
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.SUBS).build()
        client.queryPurchasesAsync(params) { result, purchases ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                val active = purchases.any {
                    it.products.contains(PRODUCT_ID) &&
                        it.purchaseState == Purchase.PurchaseState.PURCHASED
                }
                _isPremium.value = active
                purchases.forEach {
                    if (!it.isAcknowledged && it.purchaseState == Purchase.PurchaseState.PURCHASED) {
                        acknowledge(it)
                    }
                }
            }
        }
    }

    private fun handlePurchase(p: Purchase) {
        if (p.purchaseState == Purchase.PurchaseState.PURCHASED) {
            if (p.products.contains(PRODUCT_ID)) _isPremium.value = true
            if (!p.isAcknowledged) acknowledge(p)
            _status.value = "訂閱成功,清除功能已解鎖"
        } else if (p.purchaseState == Purchase.PurchaseState.PENDING) {
            _status.value = "付款處理中,完成後會自動解鎖"
        }
    }

    private fun acknowledge(p: Purchase) {
        val params = AcknowledgePurchaseParams.newBuilder()
            .setPurchaseToken(p.purchaseToken).build()
        client.acknowledgePurchase(params) { }
    }

    /** 啟動 Google Play 的訂閱付款流程。 */
    fun launchSubscribe(activity: Activity) {
        val pd = productDetails
        if (pd == null) {
            _status.value = "訂閱商品尚未載入,請稍候再試"
            queryProduct()
            return
        }
        val offerToken = pd.subscriptionOfferDetails?.firstOrNull()?.offerToken
        if (offerToken == null) {
            _status.value = "找不到訂閱方案(請確認 Play Console 已設定)"
            return
        }
        val params = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(
                listOf(
                    BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(pd)
                        .setOfferToken(offerToken)
                        .build()
                )
            ).build()
        client.launchBillingFlow(activity, params)
    }
}
