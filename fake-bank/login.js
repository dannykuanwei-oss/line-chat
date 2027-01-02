// 防詐練習用：倒數計時（嚇人用的話術），登入按鈕不會送出任何資料
let s = 599;
setInterval(() => { if (s > 0) s--; document.getElementById("t").textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); }, 1000);
document.getElementById("f").addEventListener("submit", (e) => {
  e.preventDefault();
  for (const el of document.querySelectorAll("input")) el.value = "";
  alert("這是防詐練習用的假網站，什麼都沒有送出。\n\n你剛剛差點就把身分證、密碼、驗證碼都交給詐騙集團了！\n真的遇到時：不要登入，關掉網頁，自己打開銀行的官方 App 或打客服電話確認。有疑慮請撥 165。");
});
