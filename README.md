# 小綠聊天 💬

LINE 風格的網頁聊天程式：文字訊息、語音通話、視訊通話。

## 其他專案
- 🌐 [`net/`](net/README.md)：隨時網，選國家一鍵連線的會員平台
- 🏠 [`gate/`](gate/README.md)：家裡大門遙控
- 🤖 [`ai/`](ai/README.md)：三合一 AI 助理：聊天找 ChatGPT、問問題找 Gemini、寫程式找 Claude，自動判斷，可上架 Google Play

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

## 讓手機網路也能接通（建議）
有些行動網路 / 公司網路無法直接連線，需要 TURN 伺服器。
到 https://www.metered.ca/stun-turn 申請免費帳號，在 Render 的 Environment 設定：
- `TURN_URLS` = `turn:xxx.metered.live:80,turn:xxx.metered.live:443?transport=tcp`
- `TURN_USERNAME` = 你的帳號
- `TURN_CREDENTIAL` = 你的密碼
