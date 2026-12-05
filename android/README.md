# 守護者防毒 Guardian (Android)

一個**真正能裝到手機上**的 Android 資安防護 App 原始碼。所有掃描與判讀都在手機本機完成,不蒐集、不上傳任何資料。

## 功能

| 功能 | 說明 | 用到的機制 |
|---|---|---|
| **自動掃描已安裝 App** | 列出手機上所有 App,依「危險權限組合 + 安裝來源」算出高/中/低風險,並可一鍵叫出系統移除畫面 | `PackageManager` |
| **釣魚網址檢查** | 貼上網址,依結構特徵(@ 轉址、IP 主機、Punycode、可疑頂級域、仿冒品牌名…)判讀風險 | 離線啟發式 |
| **釣魚網址即時防護** | 在瀏覽器開到疑似釣魚網站時,自動跳通知警告你別用 | 無障礙服務(需手動授權) |

## 怎麼編譯安裝到手機

這是原生 Android 專案,需要用 **Android Studio** 編譯(本容器沒有 Android SDK,無法在這裡產生 APK)。

1. 安裝 [Android Studio](https://developer.android.com/studio)
2. `檔案 → Open`,選這個 `android/` 資料夾
3. 等 Gradle 同步完成(第一次會下載相依套件)
4. 手機開啟「開發者選項 → USB 偵錯」,用 USB 接電腦
5. 按 Android Studio 上方的 ▶ **Run**,App 就會裝到你手機上

> 想直接產生 APK:`Build → Build Bundle(s)/APK(s) → Build APK(s)`,
> 或在這個資料夾執行 `./gradlew assembleDebug`(需先設定好 Android SDK)。

## 使用

1. 開啟 App → 分頁「掃描 App」→ 按「開始掃描」→ 看哪些是高風險 → 展開看原因 → 按「移除」
2. 分頁「網址檢查」→ 貼上可疑連結 → 看判讀結果
3. 分頁「設定」→ 按「前往開啟無障礙防護」→ 在系統設定裡開啟「守護者」→ 之後逛到釣魚網站會自動跳通知

## 重要說明

- `QUERY_ALL_PACKAGES` 權限:列出所有 App 是防毒類 App 的合法用途。自己編譯側載測試不受限;若要上架 Google Play,需向 Google 申報用途。
- 無障礙服務只讀取瀏覽器**網址列的文字**做比對,不讀其他內容、不連外、不上傳。
- 風險判讀是依「常見特徵」的提醒,非 100% 保證;重要操作仍請以官方管道查證。

## 可選:接 Google 安全瀏覽 API

想讓釣魚判讀更準,可申請 [Safe Browsing API](https://developers.google.com/safe-browsing) 金鑰,
在 `url/UrlChecker.kt` 旁新增比對邏輯(目前為離線啟發式,已可獨立運作)。
