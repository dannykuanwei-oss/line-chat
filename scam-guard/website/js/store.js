// 本網站的本機資料（localStorage）：防詐紀錄、網站設定、警報已讀時間。
// 絕不存密碼、絕不存郵件正文。瀏覽器不允許 localStorage 時改用記憶體，網站照常可用。
window.Store = (() => {
  const KEY = "mmg.v1";
  const MAX_RECORDS = 500;
  let mem = null;

  function load() {
    if (mem) return mem;
    let data = null;
    try { data = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { data = null; }
    mem = Object.assign({ records: [], keepRecords: true, alertsSeenAt: null }, data || {});
    return mem;
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(mem)); return true; } catch { return false; }
  }

  // 去掉網址的查詢參數和 #，避免存到登入代碼之類的敏感資訊
  function safeUrl(u) {
    try { const x = new URL(u); return x.origin + x.pathname; } catch { return String(u).slice(0, 200); }
  }

  return {
    get keepRecords() { return load().keepRecords; },
    setKeepRecords(v) { load().keepRecords = !!v; save(); },
    get alertsSeenAt() { return load().alertsSeenAt; },
    setAlertsSeenAt(t) { load().alertsSeenAt = t; save(); },

    records() { return load().records.slice(); },
    addRecord(rec) {
      const d = load();
      if (!d.keepRecords) return null;
      const r = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), time: new Date().toISOString(), ...rec };
      d.records.unshift(r);
      d.records = d.records.slice(0, MAX_RECORDS);
      save();
      return r;
    },
    removeRecord(id) { const d = load(); d.records = d.records.filter((r) => r.id !== id); save(); },
    clearRecords() { load().records = []; save(); },
    wipe() { try { localStorage.removeItem(KEY); } catch {} mem = null; load(); },
    safeUrl,
  };
})();
