# 小綠聊天 💬

LINE 風格的網頁聊天程式：文字訊息、語音通話、視訊通話。

## 其他專案
- 🌐 [`net/`](net/README.md)：隨時網，選國家一鍵連線的會員平台
- 🏠 [`gate/`](gate/README.md)：家裡大門遙控
- 🛡️ `/scan/`:假病毒整人 — 打開就是一個假的 iPhone/安卓主畫面(自動判斷),馬上跳出系統風格的「偵測到病毒」視窗,清除失敗、圖示掉光、手機鎖定,最後揭曉「你被整了」。用「加入主畫面」放到朋友手機上,從圖示打開就沒有網址列。右上角連點 5 下可直接揭曉;網址加 `?os=ios` 或 `?os=android` 可強制樣式
- 👵 `/granny/`:AI 阿嬤反詐騙 — 貼上詐騙訊息，幫你想拖時間的回覆，可選阿嬤/阿公/爸爸/媽媽四種角色，可複製、唸出來、匯出對話給 165。在 Render 設定 `ANTHROPIC_API_KEY` 會用 Claude 產生回覆（按用量計費，`GRANNY_DAILY_LIMIT` 可調整整站每日上限，預設 200 次）；沒設定就用內建台詞。另有兩個自動接手的入口（見下方「自動接詐騙訊息 / 電話」）

## 功能
- 暱稱 + 密碼登入（第一次登入自動註冊）
- 好友列表：所有註冊的人、在線狀態、最後一則訊息、未讀數
- 文字訊息：對方離線也能傳，上線後會看到；訊息會儲存
- 語音 / 視訊通話：鈴聲、接聽 / 拒絕、通話計時、靜音、關鏡頭、翻轉前後鏡頭
- 通話紀錄會顯示在聊天室（通話時間、未接來電、對方拒絕）
- 🎮 聊天室小遊戲：猜拳、井字遊戲、五子棋，跟好友即時對戰（伺服器判定輸贏，贏了會放彩帶 🎉，戰績留在聊天紀錄）
- 手機 / 電腦都能用

## 在自己電腦執行
```bash
npm install
npm start
# 打開 http://localhost:3000
```

## 部署到網路（Render 免費方案）
1. 把這個資料夾上傳到 GitHub
2. 到 https://render.com 用 GitHub 登入 → New → Blueprint → 選這個 repo
3. 部署完成後會得到 `https://xxxx.onrender.com` 網址，傳給朋友就能用

> 通話需要 HTTPS 網址（Render 已內建）。

## 自動接詐騙訊息 / 電話（AI 阿嬤進階）
讓阿嬤不只在網頁,還能自動接手。都要先設好 `ANTHROPIC_API_KEY`(否則用內建台詞)。
可用 `BOT_PERSONA`(granny/grandpa/dad/mom)和 `BOT_MOOD`(chat/deaf/slow/pig)選角色與招式。

**LINE 官方帳號(自動回文字訊息)**
1. 到 [LINE Developers](https://developers.line.biz/) 建一個 Messaging API 頻道。
2. 在 Render 設定 `LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`。
3. 把頻道的 Webhook URL 設為 `https://你的網址/api/line/webhook` 並開啟 Webhook、關閉自動回覆。
4. 詐騙犯傳文字來,阿嬤會自動回覆拖時間。(LINE 不開放程式自動接語音通話,只能文字)

**Twilio 來電(真的接電話,AI 語音對話)**
1. 申請 [Twilio](https://www.twilio.com/) 帳號、買一支電話號碼(需付費;台灣號碼取得較麻煩)。
2. 在該號碼的「A call comes in」設為 Webhook:`https://你的網址/api/twilio/voice`(HTTP POST)。
3. (建議)在 Render 設定 `TWILIO_AUTH_TOKEN` 驗證來源、`TWILIO_PUBLIC_URL` 為你的對外網址。
4. 來電會由阿嬤接起,用語音辨識聽、用語音回,一路拖時間。

> ⚠️ 這些是「接起對方、拖延時間」,都是合法的。**不要**拿來自動大量撥號、灌爆對方電話或系統——那是違法的。

## 讓手機網路也能接通（建議）
有些行動網路 / 公司網路無法直接連線，需要 TURN 伺服器。
到 https://www.metered.ca/stun-turn 申請免費帳號，在 Render 的 Environment 設定：
- `TURN_URLS` = `turn:xxx.metered.live:80,turn:xxx.metered.live:443?transport=tcp`
- `TURN_USERNAME` = 你的帳號
- `TURN_CREDENTIAL` = 你的密碼
