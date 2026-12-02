/* 旅遊小幫手 — 畫面與同步 */
(function () {
  'use strict';
  const T = window.TH;
  const $app = document.getElementById('app');
  const $sheet = document.getElementById('sheet');
  const $toast = document.getElementById('toast');

  /* ---------- 本機儲存 ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 空間滿或被禁用 */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { } }
  };
  const K = {
    trips: 'th_trips', current: 'th_current', api: 'th_api', rates: 'th_rates',
    trip: function (id) { return 'th_trip_' + id; }, me: function (id) { return 'th_me_' + id; }
  };

  const S = {
    tab: 'overview',
    tripId: store.get(K.current, null),
    ts: null,          // { code, data, outbox }
    syncing: false,
    status: 'ok',      // ok | sync | off | err
    authError: ''
  };

  function apiUrl() { return (window.TH_CONFIG && window.TH_CONFIG.API_URL) || store.get(K.api, ''); }
  function myTrips() { return store.get(K.trips, []); }
  function saveMyTrips(list) { store.set(K.trips, list); }

  /* ---------- 小工具 ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function nowIso() { return new Date().toISOString(); }
  let toastTimer = null;
  function toast(msg) {
    $toast.textContent = msg; $toast.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { $toast.hidden = true; }, 2600);
  }
  function shareLink(code) {
    return location.origin + location.pathname + '#join=' + encodeURIComponent(code);
  }

  async function api(req) {
    const url = apiUrl();
    if (!url) { const e = new Error('還沒連接資料倉庫'); e.code = 'NOAPI'; throw e; }
    const res = await fetch(url, { method: 'POST', body: JSON.stringify(req) });
    const j = await res.json();
    if (!j.ok) { const e = new Error(j.error || '發生錯誤'); e.code = j.code || ''; throw e; }
    return j;
  }

  /* ---------- 旅程資料與離線同步 ---------- */
  function loadTrip(id) {
    const ts = store.get(K.trip(id), null);
    if (ts && ts.data) T.normalize(ts.data);
    return ts;
  }
  function persist() { if (S.tripId && S.ts) store.set(K.trip(S.tripId), S.ts); }

  function applyOp(data, op) {
    if (op.table === 'trips') { if (op.op === 'save') data.trip = Object.assign({}, data.trip, op.row); return; }
    const list = data[op.table] || (data[op.table] = []);
    const i = list.findIndex(function (r) { return r.id === (op.op === 'save' ? op.row.id : op.id); });
    if (op.op === 'save') { if (i >= 0) list[i] = op.row; else list.push(op.row); }
    else if (i >= 0) list.splice(i, 1);
  }

  function save(table, row) {
    row = Object.assign({}, row, { updatedAt: nowIso() });
    if (table !== 'trips') { row.id = row.id || uid(); row.tripId = S.tripId; }
    const op = { op: 'save', table: table, row: row };
    applyOp(S.ts.data, op); S.ts.outbox.push(op);
    persist(); render(); flush();
  }
  function del(table, id) {
    const op = { op: 'delete', table: table, id: id };
    applyOp(S.ts.data, op); S.ts.outbox.push(op);
    persist(); render(); flush();
  }

  async function flush() {
    if (S.syncing || !S.ts || S.authError) return;
    S.syncing = true; setStatus('sync');
    const tripId = S.tripId;
    const ops = S.ts.outbox.slice();
    try {
      const j = await api({ action: 'sync', tripId: tripId, code: S.ts.code, ops: ops });
      if (S.tripId !== tripId) return;
      S.ts.outbox.splice(0, ops.length);
      const data = T.normalize(j.data);
      S.ts.outbox.forEach(function (op) { applyOp(data, op); });   // 同步途中新增的，疊回去
      S.ts.data = data;
      S.ts.syncedAt = nowIso();
      persist();
      updateTripName(tripId, data.trip && data.trip.name, S.ts.code);
      setStatus('ok');
      render();
    } catch (e) {
      if (e.code === 'AUTH') { S.authError = e.message; setStatus('err'); render(); }
      else setStatus(navigator.onLine === false || e instanceof TypeError ? 'off' : 'err');
    } finally {
      S.syncing = false;
      if (S.ts && S.ts.outbox.length && S.status === 'ok') setTimeout(flush, 300);
    }
  }

  function setStatus(s) {
    S.status = s;
    const el = document.getElementById('sync');
    if (el) paintSync(el);
  }
  function paintSync(el) {
    const n = S.ts ? S.ts.outbox.length : 0;
    const txt = { ok: '✓ 已同步', sync: '同步中…', off: '離線' + (n ? '・' + n + ' 筆待傳' : ''), err: '同步失敗' + (n ? '・' + n + ' 筆待傳' : '') }[S.status];
    el.textContent = txt; el.className = 'sync' + (S.status === 'off' ? ' off' : S.status === 'err' ? ' err' : '');
  }

  function updateTripName(id, name, code) {
    const list = myTrips();
    const t = list.find(function (x) { return x.id === id; });
    if (t && ((name && t.name !== name) || (code && t.code !== code))) {
      if (name) t.name = name; if (code) t.code = code; saveMyTrips(list);
    }
  }

  function openTrip(id) {
    const ts = loadTrip(id);
    const rec = myTrips().find(function (x) { return x.id === id; });
    if (!rec) return goHome();
    S.tripId = id; store.set(K.current, id);
    S.ts = ts || { code: rec.code, data: { trip: { id: id, name: rec.name, members: [] }, plans: [], expenses: [], payments: [], checklist: [] }, outbox: [] };
    S.ts.code = rec.code;
    S.authError = ''; S.tab = 'overview';
    render(); flush();
  }
  function goHome() { S.tripId = null; S.ts = null; store.del(K.current); render(); }

  async function joinByCode(code) {
    code = String(code || '').trim().toUpperCase();
    if (!code) return;
    try {
      toast('查詢中…');
      const j = await api({ action: 'join', code: code });
      addTripLocal(j.tripId, j.code, j.data);
      toast('已加入「' + j.data.trip.name + '」');
      openTrip(j.tripId);
    } catch (e) { toast(e.message); }
  }
  function addTripLocal(id, code, data) {
    const list = myTrips().filter(function (x) { return x.id !== id; });
    list.unshift({ id: id, code: code, name: data.trip.name });
    saveMyTrips(list);
    store.set(K.trip(id), { code: code, data: T.normalize(data), outbox: [] });
  }

  /* ---------- 匯率 ---------- */
  async function getRate(cur) {
    if (cur === 'TWD') return { rate: 1, date: T.todayIn('Asia/Taipei') };
    const cache = store.get(K.rates, {});
    const today = T.todayIn('Asia/Taipei');
    if (cache[cur] && cache[cur].date === today) return cache[cur];
    try {
      const res = await fetch('https://open.er-api.com/v6/latest/' + cur);
      const j = await res.json();
      const r = j && j.rates && j.rates.TWD;
      if (!r) throw new Error('no rate');
      cache[cur] = { rate: r, date: today };
      store.set(K.rates, cache);
      return cache[cur];
    } catch (e) {
      if (cache[cur]) return Object.assign({ stale: true }, cache[cur]);
      return null;
    }
  }

  /* ---------- 底部表單 ---------- */
  function openForm(opt) {
    const f = opt.fields.map(function (fd) {
      const id = 'f_' + fd.key;
      let input;
      const v = fd.value == null ? '' : fd.value;
      if (fd.type === 'select') {
        input = '<select id="' + id + '">' + fd.options.map(function (o) {
          const val = Array.isArray(o) ? o[0] : o, lab = Array.isArray(o) ? o[1] : o;
          return '<option value="' + esc(val) + '"' + (String(val) === String(v) ? ' selected' : '') + '>' + esc(lab) + '</option>';
        }).join('') + '</select>';
      } else if (fd.type === 'checks') {
        input = '<div class="checks" id="' + id + '">' + fd.options.map(function (o) {
          return '<label><input type="checkbox" value="' + esc(o) + '"' + ((v || []).indexOf(o) >= 0 ? ' checked' : '') + '>' + esc(o) + '</label>';
        }).join('') + '</div>';
      } else if (fd.type === 'textarea') {
        input = '<textarea id="' + id + '" placeholder="' + esc(fd.placeholder || '') + '">' + esc(v) + '</textarea>';
      } else {
        input = '<input id="' + id + '" type="' + (fd.type || 'text') + '" value="' + esc(v) + '"' +
          (fd.type === 'number' ? ' inputmode="decimal" step="any"' : '') +
          ' placeholder="' + esc(fd.placeholder || '') + '"' + (fd.autocap === false ? ' autocapitalize="characters"' : '') + '>';
      }
      return '<div class="field' + (fd.half ? ' half' : '') + '" data-k="' + fd.key + '"><label for="' + id + '">' + esc(fd.label) + '</label>' + input +
        (fd.hint != null ? '<div class="hint" id="h_' + fd.key + '">' + fd.hint + '</div>' : '') + '</div>';
    }).join('');
    $sheet.innerHTML = '<div class="panel" role="dialog" aria-modal="true"><h3>' + esc(opt.title) + '</h3>' + f +
      '<div class="btns">' + (opt.onDelete ? '<button class="btn danger" data-a="del">刪除</button>' : '') +
      '<button class="btn" data-a="cancel">取消</button><button class="btn primary" data-a="ok">' + esc(opt.okText || '儲存') + '</button></div></div>';
    $sheet.hidden = false;
    const read = function () {
      const out = {};
      opt.fields.forEach(function (fd) {
        const el = document.getElementById('f_' + fd.key);
        if (fd.type === 'checks') out[fd.key] = Array.prototype.slice.call(el.querySelectorAll('input:checked')).map(function (i) { return i.value; });
        else out[fd.key] = el.value.trim();
      });
      return out;
    };
    $sheet.onclick = function (ev) {
      if (ev.target === $sheet) return closeForm();
      const a = ev.target.closest('[data-a]'); if (!a) return;
      if (a.dataset.a === 'cancel') closeForm();
      if (a.dataset.a === 'del') { if (confirm('確定要刪除嗎？')) { closeForm(); opt.onDelete(); } }
      if (a.dataset.a === 'ok') { const r = opt.onSave(read()); if (r !== false) closeForm(); }
    };
    if (opt.onInput) {
      $sheet.oninput = function () { opt.onInput(read(), $sheet); };
      $sheet.onchange = $sheet.oninput;
      opt.onInput(read(), $sheet);
    } else { $sheet.oninput = null; $sheet.onchange = null; }
    const first = $sheet.querySelector('input,select,textarea');
    if (first && opt.focus !== false && first.type !== 'date') setTimeout(function () { first.focus(); }, 50);
  }
  function closeForm() { $sheet.hidden = true; $sheet.innerHTML = ''; }

  /* ---------- 首頁（沒有選旅程時） ---------- */
  function renderHome() {
    const list = myTrips();
    const noApi = !apiUrl();
    $app.innerHTML =
      '<div class="top"><div class="title">🧳 旅遊小幫手</div></div><div class="wrap">' +
      (noApi ? '<div class="banner">還沒連接資料倉庫。請在下方「設定」貼上 Apps Script 的網址。</div>' : '') +
      '<h1 class="page">我的旅程</h1>' +
      (list.length ? list.map(function (t) {
        const ts = loadTrip(t.id);
        const tr = ts && ts.data && ts.data.trip || {};
        return '<div class="card tape tripcard" data-open="' + esc(t.id) + '"><div class="row between"><div class="grow"><h2>' + esc(t.name) + '</h2>' +
          '<div class="muted">' + esc(tr.dest || '') + (tr.start ? '　' + T.md(tr.start) + ' → ' + T.md(tr.end) : '') + '</div></div><div>›</div></div></div>';
      }).join('') : '<div class="card"><div class="empty">還沒有旅程。<br>拿到邀請碼就能加入，或建立一趟新的。</div></div>') +
      '<div class="btns"><button class="btn primary" data-a="join">🎫 輸入邀請碼</button><button class="btn" data-a="create">＋ 建立旅程</button></div>' +
      '<div class="card" style="margin-top:28px"><h2>設定</h2>' +
      '<div class="field"><label for="apiurl">資料倉庫網址（Apps Script）</label><input id="apiurl" placeholder="https://script.google.com/macros/s/…/exec" value="' + esc(store.get(K.api, '')) + '"' + (window.TH_CONFIG && window.TH_CONFIG.API_URL ? ' disabled' : '') + '>' +
      '<div class="hint">' + (window.TH_CONFIG && window.TH_CONFIG.API_URL ? '已經內建，不用填。' : '主揪部署好之後貼在這裡，按儲存。') + '</div></div>' +
      (window.TH_CONFIG && window.TH_CONFIG.API_URL ? '' : '<button class="btn small" data-a="saveapi">儲存網址</button>') +
      '<div class="btns"><button class="btn small" data-a="admin">🔑 主揪：查看所有旅程與邀請碼</button></div></div>' +
      '</div>';
    $app.onclick = function (ev) {
      const o = ev.target.closest('[data-open]'); if (o) return openTrip(o.dataset.open);
      const a = ev.target.closest('[data-a]'); if (!a) return;
      if (a.dataset.a === 'join') openForm({ title: '輸入邀請碼', okText: '加入', fields: [{ key: 'code', label: '邀請碼（8 碼英數字）', placeholder: '例如 K7MP2QXR', autocap: false }], onSave: function (v) { joinByCode(v.code); } });
      if (a.dataset.a === 'create') createTripForm();
      if (a.dataset.a === 'saveapi') { store.set(K.api, document.getElementById('apiurl').value.trim()); toast('已儲存'); render(); }
      if (a.dataset.a === 'admin') adminList();
    };
  }

  function tripFields(t) {
    t = t || {};
    return [
      { key: 'name', label: '旅程名稱', value: t.name, placeholder: '例如 京都賞楓五日遊' },
      { key: 'dest', label: '目的地', value: t.dest, placeholder: '例如 日本 京都・大阪' },
      { key: 'start', label: '出發日', type: 'date', value: t.start },
      { key: 'end', label: '回國日', type: 'date', value: t.end },
      { key: 'currency', label: '當地幣別', type: 'select', value: t.currency || 'JPY', options: Object.keys(T.CURRENCIES).map(function (c) { return [c, c + ' ' + T.CURRENCIES[c].name]; }) },
      { key: 'tz', label: '當地時區', type: 'select', value: t.tz || 'Asia/Tokyo', options: T.TIMEZONES },
      { key: 'members', label: '旅伴名字（用逗號或空白分開）', value: (t.members || []).join('、'), placeholder: '例如 爸爸、媽媽、小寶' },
      { key: 'note', label: '備註', type: 'textarea', value: t.note }
    ];
  }
  function parseMembers(s) {
    const seen = {};
    return String(s || '').split(/[,，、\s]+/).map(function (x) { return x.trim(); }).filter(function (x) { if (!x || seen[x]) return false; seen[x] = 1; return true; });
  }

  function askAdmin(then) {
    openForm({
      title: '輸入主密碼', okText: '確定',
      fields: [{ key: 'pw', label: '主密碼（只有主揪知道）', type: 'password' }],
      onSave: function (v) { if (!v.pw) return false; then(v.pw); }
    });
  }

  function createTripForm() {
    openForm({
      title: '建立新旅程', okText: '下一步',
      fields: tripFields({}),
      onSave: function (v) {
        if (!v.name) { toast('請填旅程名稱'); return false; }
        if (v.start && v.end && v.end < v.start) { toast('回國日不能早於出發日'); return false; }
        v.members = parseMembers(v.members);
        if (!v.members.length) { toast('至少要填一位旅伴'); return false; }
        const trip = v;
        setTimeout(function () {
          askAdmin(async function (pw) {
            try {
              toast('建立中…');
              const j = await api({ action: 'createTrip', admin: pw, trip: trip });
              addTripLocal(j.tripId, j.code, j.data);
              toast('建立好了！邀請碼 ' + j.code);
              openTrip(j.tripId);
            } catch (e) { toast(e.message); }
          });
        }, 50);
      }
    });
  }

  function adminList() {
    askAdmin(async function (pw) {
      try {
        const j = await api({ action: 'listTrips', admin: pw });
        const mine = myTrips().map(function (x) { return x.id; });
        $sheet.innerHTML = '<div class="panel"><h3>所有旅程</h3>' + (j.trips.length ? j.trips.map(function (t) {
          return '<div class="card"><b>' + esc(t.name) + '</b><div class="muted">' + esc(t.start || '') + '</div>' +
            '<div class="row between" style="margin-top:6px"><span class="code" style="font-size:18px">' + esc(t.code) + '</span>' +
            (mine.indexOf(t.id) < 0 ? '<button class="btn small" data-join="' + esc(t.code) + '">加入</button>' : '<span class="muted">已在清單</span>') + '</div></div>';
        }).join('') : '<div class="empty">還沒有旅程</div>') + '<div class="btns"><button class="btn" data-a="cancel">關閉</button></div></div>';
        $sheet.hidden = false; $sheet.oninput = null; $sheet.onchange = null;
        $sheet.onclick = function (ev) {
          if (ev.target === $sheet || ev.target.closest('[data-a="cancel"]')) return closeForm();
          const b = ev.target.closest('[data-join]'); if (b) { closeForm(); joinByCode(b.dataset.join); }
        };
      } catch (e) { toast(e.message); }
    });
  }

  /* ---------- 旅程畫面 ---------- */
  const TABS = [['overview', '📖', '總覽'], ['plans', '🗓️', '行程'], ['expenses', '👛', '記帳'], ['split', '👥', '分攤'], ['checklist', '✅', '清單']];

  function me() {
    const m = store.get(K.me(S.tripId), '');
    const members = (S.ts.data.trip && S.ts.data.trip.members) || [];
    return members.indexOf(m) >= 0 ? m : '';
  }

  function renderTrip() {
    const d = S.ts.data, t = d.trip || {};
    let body = '';
    if (S.authError) body += '<div class="banner"><b>沒辦法同步：</b>' + esc(S.authError) + '<br>請跟主揪要新的邀請碼，再按「重新輸入邀請碼」。<div class="btns"><button class="btn small" data-a="recode">重新輸入邀請碼</button></div></div>';
    body += ({ overview: viewOverview, plans: viewPlans, expenses: viewExpenses, split: viewSplit, checklist: viewChecklist })[S.tab](d, t);
    const fab = { plans: '＋', expenses: '＋', checklist: '＋' }[S.tab];
    $app.innerHTML =
      '<div class="top"><button data-a="home" aria-label="回到旅程清單">‹ 旅程</button><div class="title">' + esc(t.name || '') + '</div><span id="sync" class="sync"></span></div>' +
      '<div class="wrap">' + body + '</div>' +
      (fab ? '<button class="btn primary fab" data-a="fab" aria-label="新增">' + fab + '</button>' : '') +
      '<nav class="nav">' + TABS.map(function (x) {
        return '<button data-tab="' + x[0] + '"' + (S.tab === x[0] ? ' class="on"' : '') + '><span>' + x[1] + '</span>' + x[2] + '</button>';
      }).join('') + '</nav>';
    paintSync(document.getElementById('sync'));
    $app.onclick = onTripClick;
    $app.onchange = onTripChange;
  }

  function onTripClick(ev) {
    const tab = ev.target.closest('[data-tab]');
    if (tab) { S.tab = tab.dataset.tab; render(); window.scrollTo(0, 0); return; }
    const el = ev.target.closest('[data-a]'); if (!el) return;
    const a = el.dataset.a, id = el.dataset.id;
    const d = S.ts.data;
    switch (a) {
      case 'home': goHome(); break;
      case 'sync': flush(); break;
      case 'recode': openForm({ title: '輸入新的邀請碼', okText: '確定', fields: [{ key: 'code', label: '邀請碼', autocap: false }], onSave: function (v) { recode(v.code); } }); break;
      case 'fab': ({ plans: function () { planForm({}); }, expenses: function () { expenseForm({}); }, checklist: function () { checkForm({}); } })[S.tab](); break;
      case 'edittrip': editTrip(); break;
      case 'copy': copyText(shareLink(S.ts.code), '邀請連結已複製'); break;
      case 'share': shareInvite(); break;
      case 'resetcode': resetCode(); break;
      case 'leave': leaveTrip(); break;
      case 'deltrip': deleteTrip(); break;
      case 'plan': planForm(d.plans.find(function (x) { return x.id === id; }) || {}); break;
      case 'addplan': planForm({ date: el.dataset.date }); break;
      case 'exp': expenseForm(d.expenses.find(function (x) { return x.id === id; }) || {}); break;
      case 'paid': markPaid(el.dataset.from, el.dataset.to, +el.dataset.amt); break;
      case 'pay': payForm(d.payments.find(function (x) { return x.id === id; })); break;
      case 'check': checkForm(d.checklist.find(function (x) { return x.id === id; }) || {}); break;
      case 'addcheck': checkForm({ group: el.dataset.group }); break;
    }
  }
  function onTripChange(ev) {
    const el = ev.target;
    if (el.matches('[data-done]')) {
      const tbl = el.dataset.done, row = S.ts.data[tbl].find(function (x) { return x.id === el.dataset.id; });
      if (row) save(tbl, Object.assign({}, row, { done: el.checked }));
    }
    if (el.id === 'whoami') { store.set(K.me(S.tripId), el.value); toast(el.value ? '好，你是「' + el.value + '」' : '已清除'); }
  }

  async function recode(code) {
    try {
      const j = await api({ action: 'join', code: code });
      if (j.tripId !== S.tripId) { toast('這組邀請碼是別趟旅程的'); return; }
      S.ts.code = j.code; S.authError = '';
      updateTripName(S.tripId, null, j.code);
      persist(); flush();
    } catch (e) { toast(e.message); }
  }

  function copyText(s, msg) {
    if (navigator.clipboard) navigator.clipboard.writeText(s).then(function () { toast(msg); }, function () { prompt('長按複製：', s); });
    else prompt('長按複製：', s);
  }
  function shareInvite() {
    const t = S.ts.data.trip, link = shareLink(S.ts.code);
    const text = '一起用「旅遊小幫手」記錄「' + t.name + '」！\n邀請碼：' + S.ts.code + '\n直接點連結加入：' + link;
    if (navigator.share) navigator.share({ title: '旅遊小幫手邀請', text: text }).catch(function () { });
    else copyText(text, '邀請訊息已複製，貼到 LINE 就好');
  }

  /* 總覽 */
  function viewOverview(d, t) {
    const today = T.todayIn('Asia/Taipei');
    const days = T.tripDays(t.start, t.end);
    const until = t.start ? T.daysBetween(today, t.start) : null;
    let cd = '';
    if (until !== null) {
      if (until > 0) cd = '<div class="countdown"><small>還有</small><b>' + until + '</b><small>天出發</small></div>';
      else if (t.end && T.daysBetween(today, t.end) >= 0) cd = '<div class="countdown"><small>旅行中</small><b>D' + (1 - until) + '</b><small>第 ' + (1 - until) + ' 天</small></div>';
      else cd = '<div class="countdown"><b>✓</b><small>已回國</small></div>';
    }
    const spent = d.expenses.reduce(function (s, x) { return s + x.twd; }, 0);
    const doneN = d.checklist.filter(function (x) { return x.done; }).length;
    const who = me();
    return '<h1 class="page">旅程總覽</h1>' +
      '<div class="card tape"><div class="row between" style="align-items:flex-start"><div class="grow">' +
      '<div class="muted">MY TRIP' + (days.length ? '・' + days.length + ' 天' : '') + '</div><div class="big">' + esc(t.name) + '</div>' +
      '<div>' + esc(t.dest || '') + '</div>' +
      (t.start ? '<div style="font-weight:700;margin-top:4px">' + T.md(t.start) + ' → ' + T.md(t.end) + '</div>' : '') +
      '<div class="muted">👥 ' + (t.members || []).length + ' 人・' + esc(t.currency || '') + '・' + esc(t.tz || '') + '</div></div>' + cd + '</div>' +
      (t.note ? '<p class="muted" style="white-space:pre-wrap">' + esc(t.note) + '</p>' : '') +
      '<div class="btns"><button class="btn small" data-a="edittrip">✏️ 編輯旅程</button></div></div>' +

      '<div class="card tape mint"><h2>我是誰？</h2><div class="muted">記帳時會自動帶入你是付款人（只存在這支手機）</div>' +
      '<div class="field"><select id="whoami"><option value="">— 選擇 —</option>' + (t.members || []).map(function (m) {
        return '<option' + (m === who ? ' selected' : '') + '>' + esc(m) + '</option>';
      }).join('') + '</select></div><div>' + (t.members || []).map(function (m) { return '<span class="chip">' + esc(m) + '</span>'; }).join('') + '</div></div>' +

      '<div class="two"><div class="card" style="margin:8px 0"><div class="muted">總花費</div><div style="font-size:22px;font-weight:800">' + T.money(spent, 'TWD') + '</div><div class="muted">' + d.expenses.length + ' 筆</div></div>' +
      '<div class="card" style="margin:8px 0"><div class="muted">出國準備</div><div style="font-size:22px;font-weight:800">' + doneN + ' / ' + d.checklist.length + '</div><div class="muted">' + (d.checklist.length - doneN ? '還差 ' + (d.checklist.length - doneN) + ' 項' : '全部完成') + '</div></div></div>' +

      '<div class="card tape sun"><h2>邀請旅伴</h2><div class="muted">把邀請碼或連結傳給旅伴，他們打開就能一起記帳。</div>' +
      '<div style="margin:10px 0"><span class="code">' + esc(S.ts.code) + '</span></div>' +
      '<div class="btns"><button class="btn small primary" data-a="share">📤 分享邀請</button><button class="btn small" data-a="copy">🔗 複製連結</button></div>' +
      '<div class="btns"><button class="btn small ghost" data-a="resetcode">🔑 更換邀請碼（主揪）</button></div></div>' +

      '<div class="card"><h2>其他</h2><div class="muted">' + (S.ts.syncedAt ? '上次同步：' + new Date(S.ts.syncedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '') + '</div>' +
      '<div class="btns"><button class="btn small" data-a="sync">🔄 立即同步</button><button class="btn small" data-a="leave">從這支手機移除</button></div>' +
      '<div class="btns"><button class="btn small danger ghost" data-a="deltrip">🗑️ 刪除整趟旅程（主揪）</button></div></div>';
  }

  function editTrip() {
    const t = S.ts.data.trip;
    openForm({
      title: '編輯旅程', fields: tripFields(t),
      onSave: function (v) {
        if (!v.name) { toast('請填旅程名稱'); return false; }
        if (v.start && v.end && v.end < v.start) { toast('回國日不能早於出發日'); return false; }
        v.members = parseMembers(v.members);
        if (!v.members.length) { toast('至少要填一位旅伴'); return false; }
        const used = {};
        S.ts.data.expenses.forEach(function (x) { used[x.payer] = 1; (x.sharers || []).forEach(function (m) { used[m] = 1; }); });
        const gone = (t.members || []).filter(function (m) { return used[m] && v.members.indexOf(m) < 0; });
        if (gone.length && !confirm('「' + gone.join('、') + '」已經有記帳紀錄，拿掉後分攤可能會對不起來。確定要改嗎？')) return false;
        save('trips', Object.assign({}, t, v));
      }
    });
  }

  function resetCode() {
    askAdmin(async function (pw) {
      try {
        const j = await api({ action: 'resetCode', admin: pw, tripId: S.tripId });
        S.ts.code = j.code; S.ts.data = T.normalize(j.data);
        updateTripName(S.tripId, null, j.code); persist(); render();
        toast('新的邀請碼：' + j.code + '（舊的已失效）');
      } catch (e) { toast(e.message); }
    });
  }
  function leaveTrip() {
    if (S.ts.outbox.length && !confirm('還有 ' + S.ts.outbox.length + ' 筆沒同步，移除後會不見。確定嗎？')) return;
    if (!confirm('從這支手機移除這趟旅程？（資料還在雲端，之後用邀請碼可以再加入）')) return;
    saveMyTrips(myTrips().filter(function (x) { return x.id !== S.tripId; }));
    store.del(K.trip(S.tripId)); goHome();
  }
  function deleteTrip() {
    if (!confirm('刪除後所有人的行程、記帳都會永久消失，無法復原。確定要刪除整趟旅程嗎？')) return;
    askAdmin(async function (pw) {
      try {
        await api({ action: 'deleteTrip', admin: pw, tripId: S.tripId });
        saveMyTrips(myTrips().filter(function (x) { return x.id !== S.tripId; }));
        store.del(K.trip(S.tripId)); toast('已刪除'); goHome();
      } catch (e) { toast(e.message); }
    });
  }

  /* 每日行程 */
  function viewPlans(d, t) {
    const days = T.tripDays(t.start, t.end);
    const byDate = {};
    d.plans.forEach(function (p) { (byDate[p.date] = byDate[p.date] || []).push(p); });
    const extra = Object.keys(byDate).filter(function (k) { return days.indexOf(k) < 0; }).sort();
    const all = days.concat(extra);
    if (!all.length) return '<h1 class="page">每日行程</h1><div class="card"><div class="empty">先到「總覽 → 編輯旅程」填好出發日和回國日，這裡就會列出每一天。</div></div>';
    const counts = {};
    d.plans.forEach(function (p) { counts[p.type] = (counts[p.type] || 0) + 1; });
    return '<h1 class="page">每日行程</h1>' +
      '<div class="card"><div class="row between"><b>整趟旅程</b><span><span class="chip">' + days.length + ' 天</span><span class="chip">' + d.plans.length + ' 個活動</span></span></div>' +
      '<div style="margin-top:6px">' + Object.keys(counts).map(function (k) { return '<span class="chip">' + (T.PLAN_TYPES[k] || '') + ' ' + esc(k) + ' ' + counts[k] + '</span>'; }).join('') + '</div></div>' +
      all.map(function (date) {
        const n = days.indexOf(date);
        const list = (byDate[date] || []).sort(function (a, b) { return (a.time || '99').localeCompare(b.time || '99'); });
        return '<div class="card"><div class="day"><div class="daytag"><small>DAY</small>' + (n >= 0 ? String(n + 1).padStart(2, '0') : '–') + '</div>' +
          '<div class="grow"><b>' + T.md(date) + '</b></div><button class="btn small" data-a="addplan" data-date="' + date + '" aria-label="新增這天的活動">＋</button></div>' +
          (list.length ? '<ul class="list">' + list.map(function (p) {
            const map = p.place ? ' <a class="mapbtn" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.place) + '">地圖</a>' : '';
            return '<li class="item' + (p.done ? ' done' : '') + '"><span class="time">' + esc(p.time || '') + '</span><span class="ico">' + (T.PLAN_TYPES[p.type] || '📝') + '</span>' +
              '<div class="body" data-a="plan" data-id="' + esc(p.id) + '"><b>' + esc(p.title) + '</b>' +
              (p.place || p.note ? '<span class="muted">' + esc(p.place || '') + (p.place && p.note ? '・' : '') + esc(p.note || '') + '</span>' : '') + '</div>' + map +
              '<input type="checkbox" class="check" data-done="plans" data-id="' + esc(p.id) + '"' + (p.done ? ' checked' : '') + ' aria-label="完成"></li>';
          }).join('') + '</ul>' : '<div class="muted">還沒排活動</div>') + '</div>';
      }).join('');
  }
  function planForm(p) {
    const t = S.ts.data.trip, days = T.tripDays(t.start, t.end);
    const opts = days.map(function (x, i) { return [x, 'Day ' + (i + 1) + '　' + T.md(x)]; });
    if (p.date && days.indexOf(p.date) < 0) opts.push([p.date, T.md(p.date)]);
    openForm({
      title: p.id ? '編輯活動' : '新增活動',
      fields: [
        opts.length ? { key: 'date', label: '哪一天', type: 'select', value: p.date || days[0], options: opts } : { key: 'date', label: '日期', type: 'date', value: p.date },
        { key: 'time', label: '時間', type: 'time', value: p.time },
        { key: 'type', label: '類型', type: 'select', value: p.type || '景點', options: Object.keys(T.PLAN_TYPES).map(function (k) { return [k, T.PLAN_TYPES[k] + ' ' + k]; }) },
        { key: 'title', label: '要做什麼', value: p.title, placeholder: '例如 清水寺、搭 JR 到大阪' },
        { key: 'place', label: '地點（可開地圖）', value: p.place, placeholder: '例如 清水寺' },
        { key: 'note', label: '備註', type: 'textarea', value: p.note, placeholder: '航班號碼、訂位代號、注意事項…' }
      ],
      onSave: function (v) {
        if (!v.title) { toast('請填要做什麼'); return false; }
        save('plans', Object.assign({}, p, v, { done: !!p.done }));
      },
      onDelete: p.id ? function () { del('plans', p.id); } : null
    });
  }

  /* 旅費記帳 */
  const CAT_ICON = { 機票: '✈️', 住宿: '🛏️', 交通: '🚃', 餐飲: '🍜', 門票: '🎫', 購物: '🛍️', 其他: '📝' };
  const CAT_COLOR = { 機票: '#9fb7d9', 住宿: '#cfe0f0', 交通: '#e8a598', 餐飲: '#f2c66d', 門票: '#8cc5b0', 購物: '#c7b2dd', 其他: '#d6cfc2' };

  function viewExpenses(d, t) {
    const total = d.expenses.reduce(function (s, x) { return s + x.twd; }, 0);
    const byCat = {};
    d.expenses.forEach(function (x) { byCat[x.category] = (byCat[x.category] || 0) + x.twd; });
    const cats = Object.keys(byCat).sort(function (a, b) { return byCat[b] - byCat[a]; });
    const byDate = {};
    d.expenses.forEach(function (x) { (byDate[x.date] = byDate[x.date] || []).push(x); });
    const dates = Object.keys(byDate).sort().reverse();
    return '<h1 class="page">旅費記帳</h1>' +
      '<div class="card tape"><div class="muted">總共花了</div><div class="big">' + T.money(total, 'TWD') + '</div>' +
      (total ? '<div class="bar" style="margin-top:10px">' + cats.map(function (c) {
        return '<i style="width:' + (byCat[c] / total * 100) + '%;background:' + (CAT_COLOR[c] || '#ddd') + '"></i>';
      }).join('') + '</div><div class="legend">' + cats.map(function (c) {
        return '<span class="dot" style="background:' + (CAT_COLOR[c] || '#ddd') + '"></span><span>' + (CAT_ICON[c] || '') + ' ' + esc(c) + '</span><span class="amt">' + T.money(byCat[c], 'TWD') + '</span><span class="muted">' + Math.round(byCat[c] / total * 100) + '%</span>';
      }).join('') + '</div>' : '<div class="muted">還沒有支出，按右下角 ＋ 記第一筆。</div>') + '</div>' +
      dates.map(function (date) {
        const list = byDate[date];
        const sum = list.reduce(function (s, x) { return s + x.twd; }, 0);
        return '<div class="card"><div class="row between"><b>' + T.md(date) + '</b><span class="muted">' + T.money(sum, 'TWD') + '</span></div><ul class="list">' +
          list.map(function (x) {
            const foreign = x.currency !== 'TWD';
            return '<li class="item"><span class="ico">' + (CAT_ICON[x.category] || '📝') + '</span><div class="body" data-a="exp" data-id="' + esc(x.id) + '"><b>' + esc(x.title || x.category) + '</b>' +
              '<span class="muted">' + esc(x.payer) + ' 付・' + ((x.sharers && x.sharers.length) ? x.sharers.length : (t.members || []).length) + ' 人分' + '</span></div>' +
              '<div class="amt">' + T.money(x.amount, x.currency) + (foreign ? '<small>≈ ' + T.money(x.twd, 'TWD') + '</small>' : '') + '</div></li>';
          }).join('') + '</ul></div>';
      }).join('');
  }

  function expenseForm(x) {
    const t = S.ts.data.trip, members = t.members || [];
    const isNew = !x.id;
    const today = T.todayIn(t.tz || 'Asia/Taipei');
    const days = T.tripDays(t.start, t.end);
    const defDate = x.date || (days.indexOf(today) >= 0 ? today : (days[0] || today));
    const cur0 = x.currency || t.currency || 'TWD';
    let rateInfo = isNew ? null : { rate: x.rate, date: x.rateDate, locked: true };
    const curOpts = [t.currency || 'JPY', 'TWD'].concat(Object.keys(T.CURRENCIES)).filter(function (c, i, a) { return a.indexOf(c) === i; });
    openForm({
      title: isNew ? '新增支出' : '編輯支出',
      fields: [
        { key: 'amount', label: '金額', type: 'number', value: isNew ? '' : x.amount, placeholder: '0' },
        { key: 'currency', label: '幣別', type: 'select', value: cur0, options: curOpts.map(function (c) { return [c, c + ' ' + T.CURRENCIES[c].name]; }) },
        { key: 'rate', label: '匯率（1 外幣 = ? 台幣）', type: 'number', value: isNew ? '' : x.rate, hint: '' },
        { key: 'title', label: '買了什麼', value: x.title, placeholder: '例如 一蘭拉麵、地鐵一日券' },
        { key: 'category', label: '分類', type: 'select', value: x.category || '餐飲', options: T.EXPENSE_CATS.map(function (c) { return [c, (CAT_ICON[c] || '') + ' ' + c]; }) },
        { key: 'date', label: '日期', type: 'date', value: defDate },
        { key: 'payer', label: '誰付的錢', type: 'select', value: x.payer || me() || members[0], options: members },
        { key: 'sharers', label: '誰要分攤', type: 'checks', value: x.sharers && x.sharers.length ? x.sharers : members, options: members },
        { key: 'note', label: '備註', type: 'textarea', value: x.note }
      ],
      onInput: function (v, root) {
        const hint = root.querySelector('#h_rate');
        const rateEl = root.querySelector('#f_rate');
        const rateField = root.querySelector('[data-k="rate"]');
        if (v.currency === 'TWD') { rateField.style.display = 'none'; return; }
        rateField.style.display = '';
        if (rateEl.dataset.cur !== v.currency) {
          rateEl.dataset.cur = v.currency;
          if (rateInfo && rateInfo.locked && v.currency === x.currency) { rateEl.value = rateInfo.rate; }
          else {
            rateEl.value = ''; hint.textContent = '抓取匯率中…';
            getRate(v.currency).then(function (r) {
              if (rateEl.dataset.cur !== v.currency) return;
              if (r) { rateInfo = r; rateEl.value = r.rate.toFixed(r.rate < 0.1 ? 5 : 4); }
              else hint.textContent = '抓不到匯率（可能沒網路），請自己填';
              paintHint();
            });
          }
        }
        paintHint();
        function paintHint() {
          const amt = Number(rateEl.closest('.panel').querySelector('#f_amount').value) || 0;
          const r = Number(rateEl.value) || 0;
          let s = '';
          if (amt && r) s = '≈ ' + T.money(amt * r, 'TWD') + '　';
          if (rateInfo && rateInfo.date) s += (rateInfo.locked ? '記帳時鎖定的匯率（' : '今天的匯率（') + rateInfo.date + (rateInfo.stale ? '，離線用舊的' : '') + '）';
          hint.textContent = s;
        }
      },
      onSave: function (v) {
        const amount = Number(v.amount);
        if (!amount || amount <= 0) { toast('請填金額'); return false; }
        if (!v.payer) { toast('請先到總覽填旅伴'); return false; }
        if (!v.sharers.length) { toast('至少要一個人分攤'); return false; }
        let rate = v.currency === 'TWD' ? 1 : Number(v.rate);
        if (!rate || rate <= 0) { toast('請填匯率'); return false; }
        let rateDate = x.rateDate;
        if (isNew || v.currency !== x.currency || rate !== x.rate) rateDate = (rateInfo && rateInfo.date && Number(rateInfo.rate).toFixed(5) === rate.toFixed(5) ? rateInfo.date : T.todayIn('Asia/Taipei'));
        save('expenses', Object.assign({}, x, {
          amount: amount, currency: v.currency, rate: rate, rateDate: rateDate || T.todayIn('Asia/Taipei'),
          twd: Math.round(amount * rate), title: v.title, category: v.category, date: v.date,
          payer: v.payer, sharers: v.sharers.length === members.length ? [] : v.sharers, note: v.note
        }));
      },
      onDelete: isNew ? null : function () { del('expenses', x.id); }
    });
  }

  /* 旅伴分攤 */
  function viewSplit(d, t) {
    const members = t.members || [];
    const bal = T.balances(members, d.expenses, d.payments);
    const tr = T.settle(bal);
    const names = Object.keys(bal);
    const max = Math.max.apply(null, names.map(function (k) { return Math.abs(bal[k]); }).concat([1]));
    const short = function (n) { return esc(String(n).slice(0, 3)); };
    return '<h1 class="page">旅伴分攤</h1>' +
      '<div class="card tape"><div class="row between"><h2 style="margin:0">要這樣轉帳</h2>' + (tr.length ? '<span class="stamp">' + tr.length + ' 筆就結清</span>' : '') + '</div>' +
      (tr.length ? tr.map(function (x) {
        return '<div class="transfer"><div class="who">' + short(x.from) + '</div><div class="arrow">' + T.money(x.amount, 'TWD') + '</div><div class="who">' + short(x.to) + '</div>' +
          '<button class="btn small primary" data-a="paid" data-from="' + esc(x.from) + '" data-to="' + esc(x.to) + '" data-amt="' + x.amount + '">已轉</button></div>' +
          '<div class="muted" style="margin:-6px 0 4px">' + esc(x.from) + ' → ' + esc(x.to) + '</div>';
      }).join('') : '<div class="empty">🎉 目前大家都不欠錢</div>') + '</div>' +
      '<div class="card"><h2>誰多付、誰少付</h2><div class="muted" style="display:flex;justify-content:center;gap:24px">← 要付出　會收到 →</div>' +
      names.map(function (k) {
        const v = bal[k], w = Math.abs(v) / max * 100;
        return '<div class="balrow"><b>' + esc(k) + '</b><div class="neg">' + (v < 0 ? '<i style="width:' + w + '%;background:var(--sun)"></i>' : '') + '</div>' +
          '<div class="pos">' + (v > 0 ? '<i style="width:' + w + '%;background:var(--mint)"></i>' : '') + '</div><span class="amt" style="color:' + (v < 0 ? 'var(--danger)' : '#2f7d5d') + '">' + (v > 0 ? '+' : '') + T.money(v, 'TWD') + '</span></div>';
      }).join('') + '<div class="muted">外幣都用記帳當下的匯率換成台幣計算。</div></div>' +
      (d.payments.length ? '<div class="card"><h2>已轉帳紀錄</h2><ul class="list">' + d.payments.slice().sort(function (a, b) { return (b.date || '').localeCompare(a.date || ''); }).map(function (p) {
        return '<li class="item"><span class="ico">💸</span><div class="body" data-a="pay" data-id="' + esc(p.id) + '"><b>' + esc(p.from) + ' → ' + esc(p.to) + '</b><span class="muted">' + esc(p.date || '') + (p.note ? '・' + esc(p.note) : '') + '</span></div><div class="amt">' + T.money(p.amount, 'TWD') + '</div></li>';
      }).join('') + '</ul></div>' : '');
  }
  function markPaid(from, to, amt) {
    if (!confirm('確認「' + from + '」已經轉 ' + T.money(amt, 'TWD') + ' 給「' + to + '」？')) return;
    save('payments', { from: from, to: to, amount: amt, date: T.todayIn('Asia/Taipei'), note: '' });
    toast('已記下');
  }
  function payForm(p) {
    if (!p) return;
    const members = S.ts.data.trip.members || [];
    openForm({
      title: '轉帳紀錄',
      fields: [
        { key: 'from', label: '誰轉出', type: 'select', value: p.from, options: members.indexOf(p.from) >= 0 ? members : members.concat([p.from]) },
        { key: 'to', label: '轉給誰', type: 'select', value: p.to, options: members.indexOf(p.to) >= 0 ? members : members.concat([p.to]) },
        { key: 'amount', label: '金額（台幣）', type: 'number', value: p.amount },
        { key: 'date', label: '日期', type: 'date', value: p.date },
        { key: 'note', label: '備註', value: p.note }
      ],
      onSave: function (v) {
        const a = Number(v.amount); if (!a || a <= 0 || v.from === v.to) { toast('金額或人選不對'); return false; }
        save('payments', Object.assign({}, p, v, { amount: a }));
      },
      onDelete: function () { del('payments', p.id); }
    });
  }

  /* 出國準備清單 */
  const GROUP_ICON = { 證件: '🛂', 金錢與網路: '💳', 行李: '🧳' };
  function viewChecklist(d) {
    const groups = [];
    d.checklist.slice().sort(function (a, b) { return a.sort - b.sort; }).forEach(function (c) {
      let g = groups.find(function (x) { return x.name === c.group; });
      if (!g) groups.push(g = { name: c.group || '其他', items: [] });
      g.items.push(c);
    });
    const done = d.checklist.filter(function (x) { return x.done; }).length, all = d.checklist.length;
    const pct = all ? Math.round(done / all * 100) : 0;
    return '<h1 class="page">出國準備</h1>' +
      '<div class="card tape"><div class="row"><div class="ring" style="background:conic-gradient(var(--mint) ' + pct + '%,#e6e0d2 0)"><span>' + done + '<small class="muted">/' + all + '</small></span></div>' +
      '<div class="grow">' + groups.map(function (g) {
        const n = g.items.filter(function (x) { return x.done; }).length;
        return '<div class="row between"><span>' + (GROUP_ICON[g.name] || '📌') + ' ' + esc(g.name) + '</span><b>' + n + '/' + g.items.length + '</b></div>';
      }).join('') + '</div></div></div>' +
      groups.map(function (g) {
        const allDone = g.items.every(function (x) { return x.done; });
        return '<div class="card"><div class="row between"><h2 style="margin:0">' + (GROUP_ICON[g.name] || '📌') + ' ' + esc(g.name) + '</h2>' + (allDone ? '<span class="stamp">全部完成</span>' : '') + '</div><ul class="list">' +
          g.items.map(function (c) {
            return '<li class="item' + (c.done ? ' done' : '') + '"><input type="checkbox" class="check" data-done="checklist" data-id="' + esc(c.id) + '"' + (c.done ? ' checked' : '') + ' aria-label="完成"><div class="body" data-a="check" data-id="' + esc(c.id) + '"><b>' + esc(c.text) + '</b></div></li>';
          }).join('') + '</ul><button class="btn small ghost" data-a="addcheck" data-group="' + esc(g.name) + '">＋ 加一項</button></div>';
      }).join('') + (groups.length ? '' : '<div class="card"><div class="empty">按右下角 ＋ 新增要準備的東西</div></div>');
  }
  function checkForm(c) {
    const groups = S.ts.data.checklist.map(function (x) { return x.group; }).filter(function (g, i, a) { return g && a.indexOf(g) === i; });
    openForm({
      title: c.id ? '編輯項目' : '新增項目',
      fields: [
        { key: 'text', label: '要準備什麼', value: c.text, placeholder: '例如 兒童汽座、牙刷' },
        { key: 'group', label: '分類（可自己打新的）', value: c.group || groups[0] || '行李', hint: groups.length ? '現有：' + groups.map(esc).join('、') : '' }
      ],
      onSave: function (v) {
        if (!v.text) { toast('請填內容'); return false; }
        const maxSort = S.ts.data.checklist.reduce(function (m, x) { return Math.max(m, x.sort); }, 0);
        save('checklist', Object.assign({ done: false, sort: maxSort + 1 }, c, v));
      },
      onDelete: c.id ? function () { del('checklist', c.id); } : null
    });
  }

  /* ---------- 進入點 ---------- */
  function render() {
    if (S.tripId && S.ts) renderTrip(); else renderHome();
  }

  function handleHash() {
    const m = /join=([^&]+)/.exec(location.hash);
    if (m) {
      const code = decodeURIComponent(m[1]);
      history.replaceState(null, '', location.pathname + location.search);
      const known = myTrips().find(function (x) { return x.code.toUpperCase() === code.toUpperCase(); });
      if (known) openTrip(known.id); else joinByCode(code);
      return true;
    }
    return false;
  }

  window.addEventListener('online', function () { flush(); });
  window.addEventListener('hashchange', handleHash);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && S.ts) flush(); });

  if (S.tripId && myTrips().some(function (x) { return x.id === S.tripId; })) openTrip(S.tripId);
  else { S.tripId = null; render(); }
  handleHash();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(function () { });
  }
})();
