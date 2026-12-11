'use strict';
(function () {
  var q = new URLSearchParams(location.search);
  var url = q.get('u') || '';
  var reasons = (q.get('r') || '').split('｜').filter(Boolean);

  document.getElementById('url').textContent = url || '(未知網址)';
  var ul = document.getElementById('reasons');
  if (!reasons.length) {
    var li = document.createElement('li');
    li.textContent = '符合多項詐騙/釣魚網站的特徵。';
    ul.appendChild(li);
  } else {
    reasons.forEach(function (r) {
      var li = document.createElement('li');
      li.textContent = r;
      ul.appendChild(li);
    });
  }

  document.getElementById('back').addEventListener('click', function () {
    // 回上一頁;沒有上一頁就關閉分頁
    if (history.length > 1) history.back();
    else chrome.tabs && chrome.tabs.getCurrent(function (t) { if (t) chrome.tabs.remove(t.id); });
  });

  document.getElementById('go').addEventListener('click', function () {
    if (!url) return;
    chrome.runtime.sendMessage({ type: 'allowOnce', url: url }, function () {
      location.replace(url);
    });
  });
})();
