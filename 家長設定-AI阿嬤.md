# 給家長：AI 阿嬤接 LINE 的設定清單

小朋友做了一個「AI 阿嬤」反詐騙小工具。網頁版(`/granny/`)打開就能用,不用設定。
如果想讓它**自動回覆 LINE 上的詐騙訊息**,需要家長幫忙設定一次。以下是步驟。

> 這只是「陪對方聊天、拖延時間」的文字回覆,合法。它不會公開對方個資、不會自動撥號、不會去駭對方。
> LINE 不開放程式接「LINE 語音通話」,所以只能回文字。真的講電話,就用一般手機自己接就好。

## 需要準備的
- 一個 LINE 帳號(家長的)
- 這個網站已經部署好的網址(例如 `https://xxxx.onrender.com`)
- 能登入 Render 後台改設定

## 設定步驟
1. 到 **LINE Developers**:https://developers.line.biz/ ,用 LINE 登入。
2. 建立一個 **Provider**,再建立一個 **Messaging API** 頻道(就是「官方帳號」)。
3. 同意 LINE 的服務條款(這一步請由家長本人確認)。
4. 在頻道設定裡找到兩個東西:
   - **Channel secret**
   - **Channel access token**(按「Issue / 發行」產生)
5. 到 **Render** 後台 → 這個網站的服務 → **Environment**,新增兩個環境變數:
   - `LINE_CHANNEL_SECRET` = 上面的 Channel secret
   - `LINE_CHANNEL_ACCESS_TOKEN` = 上面的 Channel access token
   - (順便確認有設 `ANTHROPIC_API_KEY`,阿嬤才會用 AI 回話;沒設就用內建的罐頭台詞)
6. 回到 LINE 頻道設定的 **Messaging API** 分頁:
   - **Webhook URL** 填:`https://你的網址/api/line/webhook`
   - 打開 **Use webhook**
   - 關閉 **Auto-reply messages**(自動回覆)和 **Greeting messages**,不然會跟阿嬤打架
7. 存檔、等 Render 重新部署好(約一兩分鐘)。

## 測試
用自己的 LINE 加這個官方帳號為好友,傳一句話給它,看阿嬤會不會回。

## 可以微調(選填,在 Render 的 Environment)
- `BOT_PERSONA`:`granny`(阿嬤,預設)、`grandpa`(阿公)、`dad`(爸爸)、`mom`(媽媽)
- `BOT_MOOD`:`chat`(碎念,預設)、`deaf`(重聽)、`slow`(不會用手機)、`pig`(叫對方學豬叫)
- `GRANNY_DAILY_LIMIT`:每天最多用幾次 AI,避免費用太高(預設 200)

## ⚠️ 安全提醒
- **不要**把 Channel secret、access token、API 金鑰貼到聊天或公開的地方。它們只放在 Render 的 Environment 裡。
- 遇到真的詐騙,請打 **165**;緊急狀況打 **110**。
- 不要用這個工具去大量撥號、灌爆別人電話——那是違法的。
