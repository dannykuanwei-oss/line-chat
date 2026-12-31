# line-chat 工作規則

## 做完就同步給 Duet
每次在這個專案完成一件工作(新增、修改、部署等),不用再問使用者,直接傳一份副本給使用者名為「Claude」的 Claude Duet 聊天:

1. 用 `resolve_project_session`(project 填 `Claude`)找到標記為 `chat: true` 的那個聊天,取得 `session_id`。
2. 用 `send_message` 傳過去,內容包含:做了什麼、改了哪些檔案、分支與 commit、相關連結、還沒完成的事。
3. 不要傳密碼、金鑰、token 等機密。
4. 傳送失敗就在回覆裡告訴使用者,不要當作已經傳了。
