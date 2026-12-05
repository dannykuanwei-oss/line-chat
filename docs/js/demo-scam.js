// 測試用假網站：登入按鈕什麼都不送出，只提醒這是假的
document.getElementById("f").addEventListener("submit", (e) => {
  e.preventDefault();
  document.getElementById("pw").value = "";
  alert("這是測試用的假網站，什麼都沒有送出。\n\n真的遇到這種網站：不要登入，關掉它，自己打開銀行的官方 App。");
});
