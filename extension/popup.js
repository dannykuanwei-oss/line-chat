'use strict';
(function () {
  var toggle = document.getElementById('toggle');
  var blocked = document.getElementById('blocked');

  chrome.storage.local.get(['enabled', 'blocked'], function (v) {
    toggle.checked = (typeof v.enabled === 'boolean') ? v.enabled : true;
    blocked.textContent = (typeof v.blocked === 'number') ? v.blocked : 0;
  });

  toggle.addEventListener('change', function () {
    chrome.storage.local.set({ enabled: toggle.checked });
  });

  // 下載連結用分頁開啟(popup 內 target=_blank 有時不動作)
  var dl = document.getElementById('dl');
  dl.addEventListener('click', function (e) {
    e.preventDefault();
    chrome.tabs.create({ url: dl.href });
  });
})();
