# 🤖 三合一 AI 助理

**一個 AI、三種專長**，不用選、不用切換，直接打字，伺服器會自動判斷交給最擅長的 AI：

| 你說的話 | 交給 | 專長 |
|---|---|---|
| 💬 聊天、心情、抒發壓力 | **ChatGPT** | 情緒價值：同理、陪伴、鼓勵 |
| 🔍 問問題、查資料、生活知識 | **Gemini** | 知識問答 |
| 💻 寫程式、除錯、技術問題 | **Claude** | 寫程式 |

自動判斷用的是便宜又快的 Claude Haiku 5.5（每次只花不到 0.01 元台幣）；萬一它故障，會改用關鍵字判斷。
追問時會延續前文的主題（例如前面在寫程式，說「改成 Python」還是交給 Claude）。

## 其他功能
- 回答一個字一個字即時出現，可以隨時按 ■ 停止；每則回答會標示是哪個專長、哪家 AI 回答的
- 對話只存在使用者的裝置裡；可以一鍵清除
- 複製回答、🚩 檢舉不當回答（Google Play 生成式 AI 政策要求）
- 隱私權政策頁 `/privacy`（Google Play 上架要求）
- PWA：手機瀏覽器可以「加到主畫面」，像 App 一樣全螢幕打開

三家的 API 金鑰只放在伺服器上，網頁和 App 裡都沒有金鑰。

## 在自己電腦執行
```bash
cd ai
npm install
ANTHROPIC_API_KEY=金鑰 OPENAI_API_KEY=金鑰 GEMINI_API_KEY=金鑰 npm start
# 打開 http://localhost:3000
npm test   # 自動測試（不會花到 AI 的錢）
```

金鑰申請：
- Claude：https://console.anthropic.com → API Keys
- ChatGPT：https://platform.openai.com → API keys
- Gemini：https://aistudio.google.com → Get API key

（三家都是用多少付多少，記得在後台設定每月花費上限。）

## 部署到網路（Render）
1. 到 https://render.com → New → Blueprint → 選這個 repo（會自動建立 `duo-ai` 服務）
2. 在 `duo-ai` 的 Environment 填入 `ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`
3. 部署完成後得到 `https://duo-ai-xxxx.onrender.com`，手機打開就能用

| 環境變數 | 說明 | 預設 |
|---|---|---|
| `ANTHROPIC_API_KEY` | Claude 金鑰（寫程式 + 自動判斷） | （必填） |
| `OPENAI_API_KEY` | ChatGPT 金鑰（聊天陪伴） | （必填） |
| `GEMINI_API_KEY` | Gemini 金鑰（知識問答） | （必填） |
| `CLAUDE_MODEL` | 寫程式用的 Claude 模型 | `claude-opus-5-5` |
| `ROUTER_MODEL` | 自動判斷用的模型 | `claude-haiku-5-5` |
| `CLAUDE_EFFORT` | Claude 思考深度 `low`/`medium`/`high` | `medium` |
| `OPENAI_MODEL` | ChatGPT 模型 | `gpt-5` |
| `GEMINI_MODEL` | Gemini 模型 | `gemini-3.8-flash` |
| `RATE_PER_MIN` | 每個 IP 每分鐘最多幾次提問（防止被濫用、燒錢） | `20` |
| `TWA_PACKAGE` / `TWA_SHA256` | 上架 Google Play 用，見下方 | |

> ⚠️ Render 免費方案閒置會休眠（第一次打開要等 30 秒左右），而且檢舉紀錄 `reports.jsonl` 在重新部署後會消失，要長期營運建議升級付費方案。

## 上架 Google Play（把網頁包成 App）
用 Google 官方支援的 **TWA（Trusted Web Activity）**：App 就是全螢幕打開你的網站，網頁更新 App 也跟著更新，不用重新上架。

1. **註冊開發者帳號**：https://play.google.com/console（一次性 25 美元）
   - 2023 年後新註冊的「個人」帳號，要先找 **12 位測試者連續測試 14 天** 才能正式上架
2. **產生 App 檔案**：到 https://www.pwabuilder.com 輸入你的網址 → Package for stores → **Android**
   - Package ID 填自己的，例如 `tw.你的名字.duoai`（上架後不能改）
   - 下載的 zip 裡有 `.aab`（上傳用）和簽章金鑰 `signing.keystore`（**一定要備份**，弄丟就不能更新 App）
3. **讓 App 不顯示網址列**：在 Render 設定
   - `TWA_PACKAGE` = 你的 Package ID
   - `TWA_SHA256` = Play Console → 測試與發布 → 應用程式完整性 → **應用程式簽署金鑰**的 SHA-256 指紋
     （若也想用 PWABuilder 給的上傳金鑰測試，可以用逗號加上 zip 裡 `assetlinks.json` 的指紋）
   - 設好後打開 `https://你的網址/.well-known/assetlinks.json` 確認有內容
4. **Play Console 填資料**
   - 隱私權政策網址：`https://你的網址/privacy`
   - 資料安全性：收集「App 互動 / 使用者產生的內容」（對話內容會傳給 AI 處理，不分享給廣告商、傳輸有加密）
   - 內容分級問卷：勾選 App 含有「AI 生成內容」
   - 商店圖示用 `public/icon-512.png`；截圖用手機打開網頁截圖即可
5. 上傳 `.aab` → 內部測試 → 封閉測試（14 天）→ 正式發布
