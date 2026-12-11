/* VirusShield 背景服務:每次切換頁面前先判讀網址,危險就擋下來導到警告頁。 */
'use strict';
importScripts('checker.js');

var SETTINGS = { enabled: true, blocked: 0 };
var sessionAllow = {};   // 使用者按「仍要前往」後,本工作階段放行的網址

chrome.storage.local.get(['enabled', 'blocked'], function (v) {
  if (typeof v.enabled === 'boolean') SETTINGS.enabled = v.enabled;
  if (typeof v.blocked === 'number') SETTINGS.blocked = v.blocked;
});
chrome.storage.onChanged.addListener(function (ch) {
  if (ch.enabled) SETTINGS.enabled = ch.enabled.newValue;
  if (ch.blocked) SETTINGS.blocked = ch.blocked.newValue;
});

function isOwnPage(url) { return url.indexOf(chrome.runtime.getURL('')) === 0; }

chrome.webNavigation.onBeforeNavigate.addListener(function (d) {
  if (!SETTINGS.enabled) return;
  if (d.frameId !== 0) return;                 // 只看主框架
  var url = d.url || '';
  if (!/^https?:/i.test(url)) return;
  if (isOwnPage(url)) return;
  if (sessionAllow[url]) return;

  var r;
  try { r = self.VirusShieldCheck(url); } catch (e) { return; }
  if (!r || r.level !== 'DANGER') return;

  SETTINGS.blocked += 1;
  chrome.storage.local.set({ blocked: SETTINGS.blocked });

  var warn = chrome.runtime.getURL('warning.html') +
    '?u=' + encodeURIComponent(url) +
    '&r=' + encodeURIComponent((r.reasons || []).join('｜')) +
    '&s=' + encodeURIComponent(r.score);
  chrome.tabs.update(d.tabId, { url: warn });
});

// 警告頁按「仍要前往」→ 放行這個網址一次
chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
  if (msg && msg.type === 'allowOnce' && msg.url) {
    sessionAllow[msg.url] = true;
    sendResponse({ ok: true });
  } else if (msg && msg.type === 'getStats') {
    sendResponse({ enabled: SETTINGS.enabled, blocked: SETTINGS.blocked });
  }
  return true;
});
