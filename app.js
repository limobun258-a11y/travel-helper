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
    trip: function (id) { return 'th_trip_' + id; }, wx: function (id) { return 'th_wx_' + id; }, me: function (id) { return 'th_me_' + id; }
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
    let res;
    try { res = await fetch(url, { method: 'POST', body: JSON.stringify(req) }); }
    catch (err) { const e = new Error('連不上資料倉庫，可能沒網路'); e.offline = true; throw e; }
    const j = await res.json();
    if (!j.ok) { const e = new Error(j.error || '發生錯誤'); e.code = j.code || ''; throw e; }
    S.needUpdate = !(j.version >= 5);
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
      else setStatus(navigator.onLine === false || e.offline ? 'off' : 'err');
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
    S.ts = ts || { code: rec.code, data: { trip: { id: id, name: rec.name, members: [], catBudgets: {} }, plans: [], expenses: [], payments: [], checklist: [], flights: [] }, outbox: [] };
    S.ts.code = rec.code;
    S.authError = ''; S.tab = 'overview'; S.day = null;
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
      if (fd.type === 'hidden') return '<input type="hidden" id="' + id + '" value="' + esc(v) + '">';
      if (fd.type === 'button') return '<div class="field" data-k="' + fd.key + '"><button type="button" class="btn small" data-act="' + fd.key + '">' + esc(fd.label) + '</button>' +
        (fd.hint != null ? '<div class="hint" id="h_' + fd.key + '">' + fd.hint + '</div>' : '') + '</div>';
      if (fd.type === 'checkbox') return '<div class="field" data-k="' + fd.key + '"><label class="cbline"><input type="checkbox" id="' + id + '"' + (v === true || v === 'true' ? ' checked' : '') + '> ' + esc(fd.label) + '</label>' +
        (fd.hint != null ? '<div class="hint" id="h_' + fd.key + '">' + fd.hint + '</div>' : '') + '</div>';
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
        if (fd.type === 'button') return;
        if (fd.type === 'checks') out[fd.key] = Array.prototype.slice.call(el.querySelectorAll('input:checked')).map(function (i) { return i.value; });
        else if (fd.type === 'checkbox') out[fd.key] = el.checked;
        else out[fd.key] = el.value.trim();
      });
      return out;
    };
    $sheet.onclick = function (ev) {
      if (ev.target === $sheet) return closeForm();
      const act = ev.target.closest('[data-act]');
      if (act && opt.onAction) { opt.onAction(act.dataset.act, read(), function (k, val) { const el = document.getElementById('f_' + k); if (el) el.value = val == null ? '' : val; if ($sheet.oninput) $sheet.oninput(); }, act); return; }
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
    if (S.needUpdate) body += '<div class="banner"><b>資料倉庫要更新一下</b><br>新功能（用 Google 地圖查地址、算交通時間）要更新 Apps Script 才能用。主揪請照「安裝小幫手」最上面的「更新」步驟做一次。</div>';
    body += ({ review: viewReview, overview: viewOverview, plans: viewPlans, expenses: viewExpenses, split: viewSplit, checklist: viewChecklist })[S.tab](d, t);
    const fab = { plans: '＋', expenses: '＋', checklist: '＋' }[S.tab];
    $app.innerHTML =
      '<div class="top"><button data-a="home" aria-label="回到旅程清單">‹ 旅程</button><div class="title">' + esc(t.name || '') + '</div><span id="sync" class="sync"></span></div>' +
      '<div class="wrap">' + body + '</div>' +
      (fab ? '<button class="btn primary fab" data-a="fab" aria-label="新增">' + fab + '</button>' : '') +
      '<nav class="nav">' + TABS.map(function (x) {
        return '<button data-tab="' + x[0] + '"' + (S.tab === x[0] ? ' class="on"' : '') + '><span>' + x[1] + '</span>' + x[2] + '</button>';
      }).join('') + '</nav>';
    paintSync(document.getElementById('sync'));
    if (S.tab === 'overview') paintWeather();
    if (S.tab === 'expenses') paintRuler();
    if (S.tab === 'review') paintShare();
    if (S.tab === 'plans') { paintMap(); bindDrag(); }
    $app.onclick = onTripClick;
    $app.onchange = onTripChange;
  }

  function onTripClick(ev) {
    if (ev.target.closest('a[href]')) return;      // 外部連結（地圖、航班動態）直接開
    if (ev.target.closest('[data-grip]') || (S.dragEnd && Date.now() - S.dragEnd < 400)) return;
    const dayBtn = ev.target.closest('[data-day]');
    if (dayBtn) { S.day = dayBtn.dataset.day; render(); window.scrollTo(0, 0); return; }
    const tab = ev.target.closest('[data-tab]');
    if (tab) { S.tab = tab.dataset.tab; render(); window.scrollTo(0, 0); return; }
    const el = ev.target.closest('[data-a]'); if (!el) return;
    const a = el.dataset.a, id = el.dataset.id;
    const d = S.ts.data;
    switch (a) {
      case 'home': goHome(); break;
      case 'sync': flush(); break;
      case 'recode': openForm({ title: '輸入新的邀請碼', okText: '確定', fields: [{ key: 'code', label: '邀請碼', autocap: false }], onSave: function (v) { recode(v.code); } }); break;
      case 'fab': ({ plans: function () { const tt = S.ts.data.trip, dd = T.tripDays(tt.start, tt.end); planForm({ date: S.day && S.day !== 'all' ? S.day : dd[0] }); }, expenses: function () { expenseForm({}); }, checklist: function () { checkForm({}); } })[S.tab](); break;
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
      case 'flight': flightForm(d.flights.find(function (x) { return x.id === id; }) || {}); break;
      case 'addflight': flightForm({}); break;
      case 'budget': budgetForm(); break;
      case 'city': cityForm(); break;
      case 'review': S.tab = 'review'; render(); window.scrollTo(0, 0); break;
      case 'back': S.tab = 'overview'; render(); window.scrollTo(0, 0); break;
      case 'csv': exportCsv(el.dataset.kind); break;
      case 'shareimg': shareImage(); break;
      case 'wxreload': S.wxFailAt = 0; paintWeather(); break;
      case 'aiplan': aiPlanForm(); break;
      case 'leg': legForm(id); break;
      case 'daystart': dayStartForm(el.dataset.date); break;
      case 'aitravel': aiTravel(el.dataset.date); break;
      case 'maptoggle': store.set('th_mapopen', !store.get('th_mapopen', false)); paintMap(); break;
      case 'optimize': optimizeDay(el.dataset.date); break;
      case 'daymap': {
        store.set('th_mapopen', true); paintMap();
        const mb = document.getElementById('map');
        if (mb) window.scrollTo({ top: mb.getBoundingClientRect().top + window.scrollY - 130, behavior: 'smooth' });
        break;
      }
      case 'receipt': pickReceipt(); break;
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

      '<div id="wx" class="card tape sun"></div>' +
      viewFlightsCard(d) +
      '<div class="two"><div class="card" style="margin:8px 0"><div class="muted">總花費</div><div style="font-size:22px;font-weight:800">' + T.money(spent, 'TWD') + '</div><div class="muted">' + (t.budget ? '預算的 ' + Math.round(spent / t.budget * 100) + '%' : d.expenses.length + ' 筆') + '</div></div>' +
      '<div class="card" style="margin:8px 0"><div class="muted">出國準備</div><div style="font-size:22px;font-weight:800">' + doneN + ' / ' + d.checklist.length + '</div><div class="muted">' + (d.checklist.length - doneN ? '還差 ' + (d.checklist.length - doneN) + ' 項' : '全部完成') + '</div></div></div>' +

      '<button class="btn block primary" data-a="review" style="margin:14px 0">📸 旅程回顧（路線圖、分享圖）</button>' +
      '<div class="card tape sun"><h2>邀請旅伴</h2><div class="muted">把邀請碼或連結傳給旅伴，他們打開就能一起記帳。</div>' +
      '<div style="margin:10px 0"><span class="code">' + esc(S.ts.code) + '</span></div>' +
      '<div class="btns"><button class="btn small primary" data-a="share">📤 分享邀請</button><button class="btn small" data-a="copy">🔗 複製連結</button></div>' +
      '<div class="btns"><button class="btn small ghost" data-a="resetcode">🔑 更換邀請碼（主揪）</button></div></div>' +

      '<div class="card"><h2>其他</h2><div class="muted">' + (S.ts.syncedAt ? '上次同步：' + new Date(S.ts.syncedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '') + '</div>' +
      '<div class="btns"><button class="btn small" data-a="csv" data-kind="all">⬇️ 匯出全部 CSV</button></div>' +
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

  /* 每日行程（時間軸：出發時間＋停留＋交通，自動往下推算） */
  const DAY_COLORS = ['#e8735a', '#3b7dd8', '#2f9e6e', '#c58a1d', '#8a5cc7', '#d4507a', '#2a8f9c'];
  function modeDefault() { return (S.ts.data.trip.tz === 'Asia/Taipei') ? '開車' : '大眾運輸'; }
  function dayItems(date) { return T.sortDay(S.ts.data.plans.filter(function (p) { return p.date === date; })); }
  function dayStart(date, items) {
    const ds = S.ts.data.trip.dayStarts || {};
    return ds[date] || (items && items[0] && items[0].time) || '09:00';
  }
  function blankV(v) { return v === '' || v == null; }

  /** 依新順序重算整天時刻；有變的才寫回。extraOps 會先套用（例如刪除、改出發時間） */
  function commitDay(date, ordered, extraOps) {
    (extraOps || []).forEach(function (op) { applyOp(S.ts.data, op); S.ts.outbox.push(op); });
    // 原本是第一站（交通 0）被移到後面，補上預設交通時間
    const list = ordered.map(function (p, i) {
      if (i > 0 && (blankV(p.travel) || Number(p.travel) === 0) && !p._keepTravel) {
        const est = T.estimateTravel(ordered[i - 1], p, p.mode || modeDefault());
        return Object.assign({}, p, { travel: est || T.TRAVEL_DEFAULT, mode: p.mode || modeDefault() });
      }
      return p;
    });
    const comp = T.computeDay(list, dayStart(date, list));
    comp.forEach(function (c, i) {
      const p = c.p;
      const row = Object.assign({}, p, { date: date, sort: i, time: c.time, stay: c.stay, travel: i === 0 ? 0 : c.travel });
      delete row._new; delete row._keepTravel;
      // 跟目前存的那筆比，有任何欄位不同就寫回
      const stored = p.id && S.ts.data.plans.find(function (x) { return x.id === p.id; });
      const sig = function (o) { const k = Object.assign({}, o); delete k.updatedAt; delete k.tripId; return JSON.stringify(Object.keys(k).sort().map(function (n) { return [n, String(k[n])]; })); };
      const changed = !stored || sig(stored) !== sig(row);
      if (changed) {
        row.id = row.id || uid(); row.tripId = S.tripId; row.updatedAt = nowIso();
        const op = { op: 'save', table: 'plans', row: row };
        applyOp(S.ts.data, op); S.ts.outbox.push(op);
      }
    });
    persist(); render(); flush();
  }

  function viewPlans(d, t) {
    const days = T.tripDays(t.start, t.end);
    const extra = d.plans.map(function (p) { return p.date; }).filter(function (x, i, a) { return x && days.indexOf(x) < 0 && a.indexOf(x) === i; }).sort();
    const all = days.concat(extra);
    if (!all.length) return '<h1 class="page">每日行程</h1><div class="card"><div class="empty">先到「總覽 → 編輯旅程」填好出發日和回國日，這裡就會列出每一天。</div></div>';
    if (S.day == null) { const today = T.todayIn(t.tz || 'Asia/Taipei'); S.day = all.indexOf(today) >= 0 ? today : 'all'; }
    if (S.day !== 'all' && all.indexOf(S.day) < 0) S.day = 'all';
    const tabs = '<div class="daytabs" role="tablist">' + [['all', '總覽', '']].concat(all.map(function (x) {
      const n = days.indexOf(x);
      return [x, n >= 0 ? '第 ' + (n + 1) + ' 天' : '其他', x.slice(5).replace('-', '/').replace(/^0/, '')];
    })).map(function (x) {
      return '<button role="tab" data-day="' + x[0] + '"' + (S.day === x[0] ? ' class="on" aria-selected="true"' : '') + '><small>' + esc(x[2]) + '</small>' + esc(x[1]) + '</button>';
    }).join('') + '</div>';
    return tabs + '<div id="map" class="mapwrap"></div>' + (S.day === 'all' ? viewPlansAll(d, t, all, days) : viewDay(d, t, S.day, days));
  }

  function viewPlansAll(d, t, all, days) {
    const counts = {};
    d.plans.forEach(function (p) { counts[p.type] = (counts[p.type] || 0) + 1; });
    return '<div class="card"><div class="row between"><b>整趟旅程</b><span><span class="chip">' + days.length + ' 天</span><span class="chip">' + d.plans.length + ' 個地點</span></span></div>' +
      '<div style="margin-top:6px">' + Object.keys(counts).map(function (k) { return '<span class="chip">' + (T.PLAN_TYPES[k] || '') + ' ' + esc(k) + ' ' + counts[k] + '</span>'; }).join('') + '</div>' +
      '<div class="btns">' + (T.routePlaces(d.plans).length >= 2 ? '<a class="btn small" target="_blank" rel="noopener" href="' + routeUrl(T.routePlaces(d.plans)) + '">🗺️ 整趟路線</a>' : '') +
      '<button class="btn small" data-a="csv" data-kind="plans">⬇️ 匯出 CSV</button></div>' +
      '<button class="btn block primary" data-a="aiplan" style="margin-top:12px">✨ AI 排行程</button></div>' +
      all.map(function (date) {
        const n = days.indexOf(date), items = dayItems(date);
        const comp = items.length ? T.computeDay(items, dayStart(date, items)) : [];
        const color = DAY_COLORS[Math.max(0, n) % DAY_COLORS.length];
        return '<div class="card daycard" data-day="' + date + '"><div class="day"><div class="daytag" style="background:' + color + ';color:#fff"><small>DAY</small>' + (n >= 0 ? String(n + 1).padStart(2, '0') : '–') + '</div>' +
          '<div class="grow"><b>' + T.md(date) + '</b><div class="muted">' + (items.length ? items.length + ' 個地點・' + comp[0].time + ' – ' + comp[comp.length - 1].end : '還沒排') + '</div></div><span>›</span></div>' +
          (items.length ? '<div class="mini">' + comp.map(function (c) {
            return '<span><b>' + c.time + '</b> ' + (T.PLAN_TYPES[c.p.type] || '📍') + ' ' + esc(c.p.title) + '</span>';
          }).join('') + '</div>' : '') + '</div>';
      }).join('');
  }

  function viewDay(d, t, date, days) {
    const n = days.indexOf(date), items = dayItems(date), start = dayStart(date, items);
    const comp = T.computeDay(items, start);
    const flights = (d.flights || []).filter(function (f) { return (f.depTime || '').slice(0, 10) === date || (f.arrTime || '').slice(0, 10) === date; });
    const places = T.routePlaces(items);
    const dt = T.parseDate(date);
    const long = dt ? dt.getUTCFullYear() + ' 年 ' + (dt.getUTCMonth() + 1) + ' 月 ' + dt.getUTCDate() + ' 日（' + T.WEEK[dt.getUTCDay()] + '）' : date;
    let h = '<div class="card dayhead"><div class="row between" style="align-items:flex-start"><div><div class="dayname">' + (n >= 0 ? '第 ' + (n + 1) + ' 天' : '其他日期') + '</div><div class="muted">' + long + '</div></div>' +
      '<button class="btn small" data-a="daystart" data-date="' + date + '">出發時間 <b>' + start + '</b></button></div>' +
      flights.map(function (f) {
        return '<div class="chip" style="margin-top:8px;display:inline-block" data-a="flight" data-id="' + esc(f.id) + '">✈️ ' + esc(f.flightNo || '') + ' ' + esc(f.from || '') + ' ' + esc((f.depTime || '').slice(11, 16)) + ' → ' + esc(f.to || '') + ' ' + esc((f.arrTime || '').slice(11, 16)) + '</div>';
      }).join(' ') +
      '<div class="btns">' + (items.length >= 2 ? '<button class="btn small primary" data-a="aitravel" data-date="' + date + '">⏱️ 算交通時間</button>' : '') +
      (items.length >= 2 ? '<button class="btn small" data-a="daymap">🗺️ 當天路線</button>' : '') +
      (items.length >= 3 ? '<button class="btn small" data-a="optimize" data-date="' + date + '">🧭 自動排順</button>' : '') + '</div></div>';
    if (!items.length) {
      return h + '<div class="card"><div class="empty">這天還沒排。<br>按右下角 ＋ 自己加，或讓 AI 幫你排。</div><button class="btn block primary" data-a="aiplan">✨ AI 排行程</button></div>';
    }
    h += '<ol class="tl" id="tl" data-date="' + date + '">' + comp.map(function (c, i) {
      const p = c.p;
      const mode = p.mode || modeDefault();
      const leg = i === 0 ? '' : '<div class="leg" data-a="leg" data-id="' + esc(p.id) + '" role="button" tabindex="0"><span class="tm">' + c.depart + '</span><span class="ldot"></span>' +
        '<span class="legtxt">' + (T.MODES[mode] || '🚃') + ' 約 ' + T.durText(c.travel) + ' <small>' + esc(mode) + '</small>' +
        (c.late ? ' <span class="warn">⚠️ 趕不上固定時間，會晚 ' + c.late + ' 分</span>' : '') + (c.wait ? ' <small class="muted">（早到 ' + c.wait + ' 分）</small>' : '') + '</span><span class="edit">✏️</span></div>';
      const mapq = p.address || p.place || p.title;
      return '<li class="stop' + (p.done ? ' done' : '') + '" data-id="' + esc(p.id) + '">' + leg +
        '<div class="stoprow"><span class="tm"><b>' + c.time + '</b>' + (T.bool(p.fixed) ? '<small>📌 固定</small>' : '') + '</span><span class="num">' + (i + 1) + '</span>' +
        '<div class="scard"><div class="row" style="align-items:flex-start;gap:4px"><span class="grip" data-grip title="按住拖拉排序" aria-label="按住拖拉排序">⠿</span>' +
        '<div class="grow" data-a="plan" data-id="' + esc(p.id) + '" style="cursor:pointer"><b class="stitle">' + (T.PLAN_TYPES[p.type] || '📍') + ' ' + esc(p.title) + '</b>' +
        (c.stay ? '<div class="stay">停留 ' + T.durText(c.stay) + '</div>' : '') + '</div><span class="edit" data-a="plan" data-id="' + esc(p.id) + '" aria-label="編輯">✏️</span></div>' +
        (mapq ? '<a class="addr" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(mapq) + '">📍 ' + esc(p.address || '在地圖上找「' + mapq + '」') + '</a>' : '') +
        (p.phone ? '<a class="addr" href="tel:' + esc(String(p.phone).replace(/[^\d+]/g, '')) + '">📞 ' + esc(p.phone) + '</a>' : '') +
        (p.note ? '<div class="muted snote">' + esc(p.note) + '</div>' : '') +
        '<label class="donebox"><input type="checkbox" data-done="plans" data-id="' + esc(p.id) + '"' + (p.done ? ' checked' : '') + '> 去過了</label></div></div></li>';
    }).join('') + '</ol><div class="tl-end">預計 ' + comp[comp.length - 1].end + ' 結束這一天</div>';
    return h;
  }

  function stayOptions(cur) {
    const base = [0, 15, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480, 600];
    if (cur != null && base.indexOf(Number(cur)) < 0) base.push(Number(cur));
    return base.sort(function (a, b) { return a - b; }).map(function (m) { return [String(m), m ? T.durText(m) : '不停留']; });
  }

  function planForm(p) {
    const t = S.ts.data.trip, days = T.tripDays(t.start, t.end);
    const isNew = !p.id;
    const opts = days.map(function (x, i) { return [x, '第 ' + (i + 1) + ' 天　' + T.md(x)]; });
    if (p.date && days.indexOf(p.date) < 0) opts.push([p.date, T.md(p.date)]);
    const type = p.type || '景點';
    const stay = blankV(p.stay) ? (isNew ? T.STAY_DEFAULT[type] : (function () {
      const items = dayItems(p.date), c = T.computeDay(items, dayStart(p.date, items)).find(function (x) { return x.p.id === p.id; });
      return c ? c.stay : 60;
    })()) : Number(p.stay);
    openForm({
      title: isNew ? '新增地點' : '編輯地點', focus: isNew,
      fields: [
        { key: 'title', label: '地點名稱', value: p.title, placeholder: '例如 龍洞灣海洋公園' },
        { key: 'lookup', type: 'button', label: '🔍 查地址、電話', hint: '從 Google 地圖幫你填好地址、電話和地圖座標。' },
        { key: 'address', label: '地址', value: p.address, placeholder: '可以手動填' },
        { key: 'phone', label: '電話', type: 'tel', value: p.phone, placeholder: '例如 02-2490-9445' },
        { key: 'lat', type: 'hidden', value: p.lat }, { key: 'lon', type: 'hidden', value: p.lon },
        opts.length ? { key: 'date', label: '哪一天', type: 'select', value: p.date || days[0], options: opts } : { key: 'date', label: '日期', type: 'date', value: p.date },
        { key: 'type', label: '類型', type: 'select', value: type, options: Object.keys(T.PLAN_TYPES).map(function (k) { return [k, T.PLAN_TYPES[k] + ' ' + k]; }) },
        { key: 'stay', label: '停留多久', type: 'select', value: String(stay), options: stayOptions(stay) },
        { key: 'mode', label: '從上一站怎麼過來', type: 'select', value: p.mode || modeDefault(), options: Object.keys(T.MODES).map(function (k) { return [k, T.MODES[k] + ' ' + k]; }) },
        { key: 'travel', label: '交通時間（分鐘）', type: 'number', value: blankV(p.travel) || (isNew && !Number(p.travel)) ? '' : p.travel, placeholder: '空白＝自動估算', hint: '第一站不用填。之後也可以在時間軸上點交通那一行修改。' },
        { key: 'fixed', type: 'checkbox', label: '📌 固定時間（例如訂位、表演、集合）', value: T.bool(p.fixed) },
        { key: 'time', label: '固定在幾點', type: 'time', value: T.bool(p.fixed) ? p.time : '' },
        { key: 'note', label: '備註', type: 'textarea', value: p.note, placeholder: '訂位代號、要帶的東西、營業時間…' }
      ],
      onInput: function (v, root) {
        root.querySelector('[data-k="time"]').style.display = v.fixed ? '' : 'none';
      },
      onAction: async function (act, v, set, btn) {
        const hint = document.getElementById('h_lookup');
        const info = function (pl) {
          return '✅ 已選：' + esc(pl.name) + (pl.phone ? '' : '（查不到電話）') + (pl.lat ? '' : '（沒有座標，地圖上不會出現）') +
            (pl.hours ? '<details><summary>營業時間</summary>' + esc(pl.hours).replace(/；/g, '<br>') + '</details>' : '');
        };
        const paint = function (sel) {
          if (!hint) return;
          const list = S.found || [];
          hint.innerHTML = '<div class="pickinfo">' + info(list[sel]) + '</div>' + (list.length > 1 ? '<div class="muted" style="margin-top:6px">不是這個？點下面其他的：</div>' + list.map(function (pl, i) {
            return '<button type="button" class="pickbtn' + (i === sel ? ' on' : '') + '" data-act="pick_' + i + '"><b>' + (i === sel ? '✔ ' : '') + esc(pl.name) + '</b><small>' + esc(pl.address) + '</small></button>';
          }).join('') : '');
        };
        const fill = function (i) {
          const pl = (S.found || [])[i]; if (!pl) return;
          set('address', pl.address || ''); set('phone', pl.phone || '');
          set('lat', pl.lat); set('lon', pl.lon);
          paint(i);
        };
        if (act.indexOf('pick_') === 0) { fill(+act.slice(5)); return; }
        if (act !== 'lookup') return;
        if (!v.title) { toast('先填地點名稱'); return; }
        btn.disabled = true; btn.textContent = '查詢中…';
        try {
          const j = await api({ action: 'findPlace', tripId: S.tripId, code: S.ts.code, q: v.title, hint: v.address });
          S.found = j.places || [];
          if (S.found.length) fill(0);     // 先幫你選第一個（通常就是最符合的），不對再換
          if (j.source === 'ai' && hint) hint.insertAdjacentHTML('beforeend', '<div class="muted" style="font-size:12px">（這次是用 AI 查的，請確認一下）</div>');
        } catch (e) { toast(e.message); }
        btn.disabled = false; btn.textContent = '🔍 查地址、電話';
      },
      onSave: function (v) {
        if (!v.title) { toast('請填地點名稱'); return false; }
        if (v.fixed && !v.time) { toast('請填固定在幾點'); return false; }
        if (!v.date) { toast('請選日期'); return false; }
        const row = Object.assign({}, p, {
          title: v.title, address: v.address, phone: v.phone, lat: v.lat, lon: v.lon, date: v.date, type: v.type,
          stay: Number(v.stay), mode: v.mode, travel: v.travel === '' ? '' : Math.max(0, Math.round(Number(v.travel) || 0)),
          fixed: !!v.fixed, note: v.note, place: (p.place && p.place !== p.title) ? p.place : v.title
        });
        if (v.travel !== '') row._keepTravel = true;
        if (v.fixed) row.time = v.time;
        if (isNew) { row.id = uid(); row.done = false; row._new = true; }
        const list = dayItems(v.date).filter(function (x) { return x.id !== row.id; });
        const oldIdx = dayItems(v.date).findIndex(function (x) { return x.id === row.id; });
        let pos = oldIdx >= 0 ? oldIdx : list.length;
        if (oldIdx < 0 && row.fixed) {
          const comp = T.computeDay(list, dayStart(v.date, list));
          pos = comp.findIndex(function (c) { return T.hm(c.time) > T.hm(row.time); });
          if (pos < 0) pos = list.length;
        }
        if (pos > 0 && row.travel === '') { const est = T.estimateTravel(list[pos - 1], row, row.mode); if (est) row.travel = est; }
        list.splice(pos, 0, row);
        if (!isNew && p.date && p.date !== v.date) {
          const rest = dayItems(p.date).filter(function (x) { return x.id !== row.id; });
          setTimeout(function () { commitDay(p.date, rest); }, 0);
        }
        commitDay(v.date, list);
      },
      onDelete: isNew ? null : function () {
        commitDay(p.date, dayItems(p.date).filter(function (x) { return x.id !== p.id; }), [{ op: 'delete', table: 'plans', id: p.id }]);
      }
    });
  }

  function legForm(id) {
    const p = S.ts.data.plans.find(function (x) { return x.id === id; }); if (!p) return;
    const items = dayItems(p.date), i = items.findIndex(function (x) { return x.id === id; });
    const c = T.computeDay(items, dayStart(p.date, items))[i];
    openForm({
      title: '交通：' + (items[i - 1] ? items[i - 1].title : '') + ' → ' + p.title,
      fields: [
        { key: 'mode', label: '交通方式', type: 'select', value: p.mode || modeDefault(), options: Object.keys(T.MODES).map(function (k) { return [k, T.MODES[k] + ' ' + k]; }) },
        { key: 'travel', label: '要花多久（分鐘）', type: 'number', value: c ? c.travel : T.TRAVEL_DEFAULT, hint: '改完後，後面每一站的時間會自動跟著調整。' }
      ],
      onSave: function (v) {
        const m = Math.max(0, Math.round(Number(v.travel) || 0));
        commitDay(p.date, items.map(function (x) { return x.id === id ? Object.assign({}, x, { mode: v.mode, travel: m, _keepTravel: true }) : x; }));
      }
    });
  }

  function dayStartForm(date) {
    const items = dayItems(date), t = S.ts.data.trip;
    openForm({
      title: '這天幾點出發？',
      fields: [{ key: 'start', label: '出發時間', type: 'time', value: dayStart(date, items), hint: items[0] && T.bool(items[0].fixed) ? '第一站是固定時間，會以它為準。' : '改完後，整天的時間會自動跟著調整。' }],
      onSave: function (v) {
        if (!v.start) return false;
        const ds = Object.assign({}, t.dayStarts || {}); ds[date] = v.start;
        const trip = Object.assign({}, t, { dayStarts: ds, updatedAt: nowIso() });
        commitDay(date, items, [{ op: 'save', table: 'trips', row: trip }]);
      }
    });
  }

  /** 某時區某天某時刻 → 含時差的時間字串（給 Google 地圖算塞車用） */
  function zonedIso(date, hhmm, tz) {
    try {
      const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date(date + 'T12:00:00Z'))
        .find(function (x) { return x.type === 'timeZoneName'; });
      const off = part && /GMT([+-]\d{2}:\d{2})/.exec(part.value);
      return date + 'T' + hhmm + ':00' + (off ? off[1] : '+00:00');
    } catch (e) { return ''; }
  }
  async function aiTravel(date) {
    const items = dayItems(date), t = S.ts.data.trip;
    if (items.length < 2) { toast('這天至少要兩個地點'); return; }
    const comp = T.computeDay(items, dayStart(date, items));
    const legs = items.slice(1).map(function (p, i) {
      const a = items[i], k = T.km(a, p);
      return {
        from: { name: a.title, address: a.address || a.place, lat: a.lat, lon: a.lon },
        to: { name: p.title, address: p.address || p.place, lat: p.lat, lon: p.lon },
        mode: p.mode || modeDefault(), km: k ? k.toFixed(1) : '', departure: zonedIso(date, comp[i + 1].depart, t.tz || 'Asia/Taipei')
      };
    });
    showBusy('正在算交通時間…');
    try {
      const j = await api({ action: 'routeDay', tripId: S.tripId, code: S.ts.code, legs: legs });
      closeForm();
      commitDay(date, items.map(function (p, i) {
        const m = i ? j.minutes[i - 1] : null;
        return (i === 0 || m == null) ? p : Object.assign({}, p, { travel: m, mode: p.mode || modeDefault(), _keepTravel: true });
      }));
      const src = j.sources || [], nMaps = src.filter(function (x) { return x === 'maps'; }).length, nAi = src.filter(function (x) { return x === 'ai'; }).length;
      const nFail = (j.minutes || []).filter(function (x) { return x == null; }).length;
      toast(nAi && nMaps ? nMaps + ' 段用 Google 地圖算、' + nAi + ' 段由 AI 估' : nAi ? '這次由 AI 估算' + (j.note ? '：' + j.note : '') : '交通時間算好了，時刻已更新' + (nFail ? '（' + nFail + ' 段算不出來，用預設值）' : ''));
    } catch (e) { closeForm(); toast(e.message); }
  }


  /* 自動排順：找繞最少路的順序，先預覽再套用 */
  function optimizeDay(date) {
    const items = dayItems(date);
    const geo = items.filter(T.hasGeo).length;
    if (geo < 3) { toast('至少要 3 站查過地址（有座標）才能排順'); return; }
    const r = T.optimizeOrder(items);
    if (!r.movable) { toast('這天的站都是固定的（出發點、固定時間或沒有座標），沒有可以調整的'); return; }
    if (!r.changed || r.before - r.after < 0.3) { toast('👍 目前已經是最順的順序了'); return; }
    const list = function (arr) {
      return '<ol class="optlist">' + arr.map(function (p) {
        const moved = r.anchored.indexOf(p) >= 0 ? '' : '';
        return '<li class="' + (r.anchored.indexOf(p) >= 0 ? 'anch' : '') + '">' + esc(p.title) + (r.anchored.indexOf(p) >= 0 ? ' <small>' + (T.bool(p.fixed) ? '📌' : !T.hasGeo(p) ? '（沒座標）' : '（出發點）') + '</small>' : '') + moved + '</li>';
      }).join('') + '</ol>';
    };
    $sheet.innerHTML = '<div class="panel" role="dialog" aria-modal="true"><h3>🧭 排出比較順的順序</h3>' +
      '<div class="banner" style="background:var(--mint-soft);border-color:var(--mint)">直線距離 約 ' + r.before.toFixed(1) + ' 公里 → <b>約 ' + r.after.toFixed(1) + ' 公里</b>，少繞 ' + (r.before - r.after).toFixed(1) + ' 公里</div>' +
      '<div class="two optcmp"><div><b>原本</b>' + list(items) + '</div><div><b>建議</b>' + list(r.items) + '</div></div>' +
      '<div class="muted" style="font-size:13px">第 1 站（出發點）、📌 固定時間的站、沒有座標的站不會移動。距離是用直線估的，實際路況以「算交通時間」為準。</div>' +
      '<label class="cbline" style="margin-top:10px"><input type="checkbox" id="optrecalc" checked> 套用後重新算交通時間</label>' +
      '<div class="btns"><button class="btn" data-a="cancel">不要</button><button class="btn primary" data-a="ok">套用這個順序</button></div></div>';
    $sheet.hidden = false; $sheet.oninput = null; $sheet.onchange = null;
    $sheet.onclick = function (ev) {
      if (ev.target === $sheet) return closeForm();
      const a = ev.target.closest('[data-a]'); if (!a) return;
      if (a.dataset.a === 'cancel') return closeForm();
      if (a.dataset.a === 'ok') {
        const recalc = document.getElementById('optrecalc').checked;
        closeForm();
        const prevOf = {};
        items.forEach(function (x, k) { prevOf[x.id] = k ? items[k - 1].id : null; });
        commitDay(date, r.items.map(function (x, k) { return k && prevOf[x.id] !== r.items[k - 1].id ? Object.assign({}, x, { travel: '' }) : x; }));
        if (recalc) setTimeout(function () { aiTravel(date); }, 200);
        else toast('順序改好了，交通時間先粗估');
      }
    };
  }

  /* 拖拉排序：按住右邊的 ⠿ 上下拖 */
  function bindDrag() {
    const list = document.getElementById('tl'); if (!list) return;
    list.addEventListener('pointerdown', function (ev) {
      const grip = ev.target.closest('[data-grip]'); if (!grip) return;
      ev.preventDefault();
      const lis = Array.prototype.filter.call(list.children, function (x) { return x.matches('li.stop'); });
      const li = grip.closest('li.stop'), idx = lis.indexOf(li);
      const y0 = ev.pageY;
      const tops = lis.map(function (x) { const r = x.getBoundingClientRect(); return { top: r.top + window.scrollY, h: r.height }; });
      const gap = lis.length > 1 ? Math.max(0, tops[1].top - tops[0].top - tops[0].h) : 0;
      let target = idx, lastY = ev.clientY, raf = 0;
      li.classList.add('dragging'); document.body.classList.add('is-dragging');
      try { grip.setPointerCapture(ev.pointerId); } catch (e) { }
      const shift = function () {
        const dy = (lastY + window.scrollY) - y0;
        li.style.transform = 'translateY(' + dy + 'px)';
        const mid = tops[idx].top + tops[idx].h / 2 + dy;
        target = idx;
        for (let k = 0; k < idx; k++) if (mid < tops[k].top + tops[k].h / 2) { target = k; break; }
        for (let k = lis.length - 1; k > idx; k--) if (mid > tops[k].top + tops[k].h / 2) { target = k; break; }
        const hh = tops[idx].h + gap;
        lis.forEach(function (x, k) {
          if (x === li) return;
          let s = 0;
          if (idx < target && k > idx && k <= target) s = -hh;
          if (idx > target && k < idx && k >= target) s = hh;
          x.style.transform = s ? 'translateY(' + s + 'px)' : '';
        });
      };
      const loop = function () {   // 拖到畫面邊緣時自動捲動
        if (lastY < 90) window.scrollBy(0, -10); else if (lastY > window.innerHeight - 140) window.scrollBy(0, 10);
        shift(); raf = requestAnimationFrame(loop);
      };
      const move = function (e) { lastY = e.clientY; };
      const end = function () {
        cancelAnimationFrame(raf);
        grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', end); grip.removeEventListener('pointercancel', end);
        lis.forEach(function (x) { x.style.transform = ''; });
        li.classList.remove('dragging'); document.body.classList.remove('is-dragging');
        S.dragEnd = Date.now();
        if (target !== idx) {
          const date = list.dataset.date, before = dayItems(date), arr = before.slice();
          const m = arr.splice(idx, 1)[0]; arr.splice(target, 0, m);
          // 前一站換人的，交通時間重新估（有座標用距離估，沒有就用預設）
          const prevOf = {};
          before.forEach(function (x, k) { prevOf[x.id] = k ? before[k - 1].id : null; });
          const fixed = arr.map(function (x, k) { return k && prevOf[x.id] !== arr[k - 1].id ? Object.assign({}, x, { travel: '' }) : x; });
          commitDay(date, fixed);
          toast('順序改好了，交通時間先粗估；想更準可以按「⏱️ 算交通時間」');
        }
      };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
      raf = requestAnimationFrame(loop);
    });
  }

  /* 地圖（Leaflet + OpenStreetMap，免費、不用金鑰） */
  let leafletP = null;
  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    if (leafletP) return leafletP;
    leafletP = new Promise(function (res, rej) {
      const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(css);
      const s = document.createElement('script'); s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
      s.onload = res; s.onerror = function () { leafletP = null; rej(new Error('map')); };
      document.head.appendChild(s);
    });
    return leafletP;
  }
  function paintMap() {
    const box = document.getElementById('map'); if (!box) return;
    const t = S.ts.data.trip, days = T.tripDays(t.start, t.end);
    const dates = S.day === 'all' ? days : [S.day];
    const groups = dates.map(function (date) {
      const items = dayItems(date);
      return { color: DAY_COLORS[Math.max(0, days.indexOf(date)) % DAY_COLORS.length], pts: items.map(function (p, i) { return { p: p, n: i + 1 }; }).filter(function (x) { return Number(x.p.lat) && Number(x.p.lon); }) };
    });
    const total = groups.reduce(function (s, g) { return s + g.pts.length; }, 0);
    const single = S.day !== 'all';
    const dayList = single ? dayItems(S.day) : [];
    const missing = dayList.map(function (p, i) { return Number(p.lat) && Number(p.lon) ? 0 : i + 1; }).filter(Boolean);
    if (S.map) { try { S.map.remove(); } catch (e) { } S.map = null; }
    if (!total) { box.className = 'mapwrap'; box.innerHTML = ''; return; }   // 沒有座標就不顯示
    const open = store.get('th_mapopen', false);
    const gplaces = single ? T.routePlaces(dayList.map(function (p) { return Object.assign({}, p, { place: p.address || p.place || p.title }); })) : [];
    box.className = 'mapwrap';
    box.innerHTML = '<button class="maptoggle" data-a="maptoggle" aria-expanded="' + open + '">🗺️ 地圖（' + total + ' 個點）<span>' + (open ? '收起 ▴' : '展開 ▾') + '</span></button>' +
      (open ? '<div id="mapcanvas" class="mapbox' + (single ? ' tall' : '') + '"><div class="muted" style="padding:12px">地圖載入中…</div></div>' +
        (single ? '<div class="mapfoot"><div class="maplegend">' + dayList.map(function (p, i) {
          const has = Number(p.lat) && Number(p.lon);
          return '<span class="' + (has ? '' : 'nogeo') + '"><b>' + (i + 1) + '</b>' + esc(p.title) + '</span>';
        }).join('<i>→</i>') + '</div>' + (missing.length ? '<span>⚠️ 第 ' + missing.join('、') + ' 站還沒有座標，地圖上看不到，點開該站按「🔍 查地址、電話」就會補上。</span>' : '<span>數字是行程順序，箭頭是前進方向。線如果繞來繞去，可以拖拉 ⠿ 調整順序。</span>') +
          (gplaces.length >= 2 ? '<a class="btn small" target="_blank" rel="noopener" href="' + routeUrl(gplaces) + '">用 Google 地圖導航 ↗</a>' : '') + '</div>' : '') : '');
    if (!open) return;
    loadLeaflet().then(function () {
      const b = document.getElementById('mapcanvas'); if (!b || !box.contains(b)) return;
      b.innerHTML = '';
      const map = window.L.map(b, { scrollWheelZoom: false }); S.map = map;
      window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
      const all = [];
      groups.forEach(function (g) {
        const ll = g.pts.map(function (x) { return [Number(x.p.lat), Number(x.p.lon)]; });
        if (ll.length > 1) {
          window.L.polyline(ll, { color: g.color, weight: 4, opacity: 0.85, dashArray: '8 6' }).addTo(map);
          // 每段中間放一個箭頭，看得出往哪走
          for (let k = 1; k < ll.length; k++) {
            const a = ll[k - 1], b = ll[k];
            const ang = Math.atan2(b[0] - a[0], (b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180)) * 180 / Math.PI;
            window.L.marker([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], { interactive: false, icon: window.L.divIcon({ className: 'arrow-pin', html: '<i style="color:' + g.color + ';transform:rotate(' + (-ang) + 'deg)">➤</i>', iconSize: [20, 20], iconAnchor: [10, 10] }) }).addTo(map);
          }
        }
        g.pts.forEach(function (x) {
          const at = [Number(x.p.lat), Number(x.p.lon)]; all.push(at);
          const m = window.L.marker(at, { zIndexOffset: (100 - x.n) * 1000, icon: window.L.divIcon({ className: 'pin', html: '<span style="background:' + g.color + '">' + x.n + '</span>', iconSize: [30, 30], iconAnchor: [15, 15] }) })
            .addTo(map).bindPopup('<b>' + x.n + '. ' + esc(x.p.title) + '</b>' + (x.p.address ? '<br>' + esc(x.p.address) : ''));
        });
      });
      const fit = function () {
        map.invalidateSize();
        if (all.length === 1) map.setView(all[0], 15);
        else map.fitBounds(all, { padding: [36, 36], maxZoom: 16 });
      };
      fit(); setTimeout(fit, 250);
    }).catch(function () { const b = document.getElementById('mapcanvas'); if (b) { b.className = 'mapbox empty'; b.textContent = '地圖載入失敗（可能沒網路）'; } });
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
      '<button class="btn block primary" data-a="receipt" style="margin:4px 0 8px">📷 拍收據記帳</button>' +
      '<div class="card tape"><div class="muted">總共花了</div><div class="big">' + T.money(total, 'TWD') + '</div>' +
      (total ? '<div class="bar" style="margin-top:10px">' + cats.map(function (c) {
        return '<i style="width:' + (byCat[c] / total * 100) + '%;background:' + (CAT_COLOR[c] || '#ddd') + '"></i>';
      }).join('') + '</div><div class="legend">' + cats.map(function (c) {
        return '<span class="dot" style="background:' + (CAT_COLOR[c] || '#ddd') + '"></span><span>' + (CAT_ICON[c] || '') + ' ' + esc(c) + '</span><span class="amt">' + T.money(byCat[c], 'TWD') + '</span><span class="muted">' + Math.round(byCat[c] / total * 100) + '%</span>';
      }).join('') + '</div>' : '<div class="muted">還沒有支出，按右下角 ＋ 記第一筆。</div>') +
      '<div class="btns"><button class="btn small" data-a="csv" data-kind="expenses">⬇️ 匯出 CSV</button></div></div>' +
      viewBudget(d, t, total, byCat) +
      (t.currency && t.currency !== 'TWD' ? '<div id="ruler" class="card tape mint"></div>' : '') +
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
        { key: 'amount', label: '金額', type: 'number', value: x.amount || '', placeholder: '0' },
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
      }).join('') + '<div class="muted">外幣都用記帳當下的匯率換成台幣計算。</div>' +
      '<div class="btns"><button class="btn small" data-a="csv" data-kind="split">⬇️ 匯出結算 CSV</button></div></div>' +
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

  /* ---------- 第 2 階段：天氣、航班、預算、匯率尺、匯出、回顧 ---------- */
  function routeUrl(places) {
    const pts = places.map(function (p) { return p.place; }).slice(0, 10);   // Google 最多 8 個中途點
    const o = pts[0], dst = pts[pts.length - 1], way = pts.slice(1, -1);
    return 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(o) + '&destination=' + encodeURIComponent(dst) +
      (way.length ? '&waypoints=' + encodeURIComponent(way.join('|')) : '');
  }
  function fmtDT(s) {
    if (!s) return '';
    return T.md(s.slice(0, 10)) + ' ' + s.slice(11, 16);
  }

  /* 天氣與當地時間（Open-Meteo，免費、不用金鑰） */
  function paintWeather() {
    const box = document.getElementById('wx'); if (!box) return;
    const t = S.ts.data.trip, tz = t.tz || 'Asia/Tokyo';
    const head = '<div class="row between"><h2 style="margin:0">' + esc(t.city || '當地') + '・天氣</h2><div class="amt"><small>當地時間</small><span id="lclock" style="font-size:22px">' + T.clockIn(tz) + '</span></div></div>';
    if (!t.lat || !t.lon) {
      box.innerHTML = head + '<div class="muted" style="margin-top:6px">設定天氣城市後，這裡會顯示當地天氣和旅行期間的預報。</div><div class="btns"><button class="btn small primary" data-a="city">📍 設定天氣城市</button></div>';
      return;
    }
    const cache = store.get(K.wx(S.tripId), null);
    const fresh = cache && String(cache.lat) === String(t.lat) && String(cache.lon) === String(t.lon) && Date.now() - cache.at < 30 * 60 * 1000;
    if (fresh) { box.innerHTML = head + wxHtml(cache.data, t); return; }
    const usable = cache && String(cache.lat) === String(t.lat) && String(cache.lon) === String(t.lon);
    if (S.wxFailAt && Date.now() - S.wxFailAt < 60000) {
      box.innerHTML = head + (usable ? wxHtml(cache.data, t) + '<div class="muted" style="font-size:13px">（沒網路，顯示上次的天氣）</div>' : '<div class="muted">抓不到天氣，可能沒網路。</div><div class="btns"><button class="btn small" data-a="wxreload">重試</button></div>');
      return;
    }
    box.innerHTML = head + (usable ? wxHtml(cache.data, t) : '<div class="muted" style="margin-top:6px">讀取天氣中…</div>');
    if (S.wxLoading) return;
    S.wxLoading = true;
    const tripId = S.tripId;
    fetch('https://api.open-meteo.com/v1/forecast?latitude=' + t.lat + '&longitude=' + t.lon +
      '&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=16')
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.current || !j.daily) throw new Error('bad');
        store.set(K.wx(tripId), { at: Date.now(), lat: t.lat, lon: t.lon, data: j });
        S.wxFailAt = 0;
      })
      .catch(function () { S.wxFailAt = Date.now(); })
      .then(function () { S.wxLoading = false; if (S.tripId === tripId && S.tab === 'overview') paintWeather(); });
  }
  function wxHtml(j, t) {
    const c = j.current, dly = j.daily, w = T.weatherText(c.weather_code);
    const rain = function (i) { const v = dly.precipitation_probability_max && dly.precipitation_probability_max[i]; return v == null ? '–' : v; };
    let h = '<div class="row" style="gap:14px;margin-top:8px"><div style="font-size:46px;line-height:1">' + w[0] + '</div><div><div class="big">' + Math.round(c.temperature_2m) + '°</div>' +
      '<div class="muted">' + w[1] + '・' + Math.round(dly.temperature_2m_min[0]) + '°–' + Math.round(dly.temperature_2m_max[0]) + '°</div></div></div>' +
      '<div class="wxstats"><span>☔ 降雨 ' + rain(0) + '%</span><span>💧 濕度 ' + c.relative_humidity_2m + '%</span><span>🌬️ ' + Math.round(c.wind_speed_10m) + ' km/h</span></div>';
    const days = T.tripDays(t.start, t.end);
    let idx = [];
    dly.time.forEach(function (d, i) { if (days.indexOf(d) >= 0) idx.push(i); });
    let label = '旅行期間預報';
    if (!idx.length) { idx = [0, 1, 2, 3, 4, 5, 6].filter(function (i) { return i < dly.time.length; }); label = '未來 7 天' + (days.length ? '（出發前 16 天內會換成旅行期間的預報）' : ''); }
    h += '<div class="muted" style="margin-top:10px">' + label + '</div><div class="wxdays">' + idx.map(function (i) {
      const ww = T.weatherText(dly.weather_code[i]);
      return '<div><small>' + T.md(dly.time[i]) + '</small><span>' + ww[0] + '</span><b>' + Math.round(dly.temperature_2m_max[i]) + '°</b><small>' + Math.round(dly.temperature_2m_min[i]) + '°・☔' + rain(i) + '%</small></div>';
    }).join('') + '</div><div class="btns"><button class="btn small" data-a="city">📍 換城市</button></div>';
    return h;
  }
  function cityForm() {
    const t = S.ts.data.trip;
    const guess = t.city || String(t.dest || '').split(/[\s・、,，]+/).filter(Boolean).pop() || '';
    openForm({
      title: '設定天氣城市', okText: '搜尋',
      fields: [{ key: 'q', label: '城市名稱', value: guess, placeholder: '例如 岡山 或 Okayama', hint: '找不到的話，改用英文試試看。' }],
      onSave: function (v) { if (!v.q) return false; searchCity(v.q); }
    });
  }
  async function searchCity(q) {
    try {
      toast('搜尋中…');
      const r = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=8&language=zh&name=' + encodeURIComponent(q));
      const j = await r.json();
      const res = j.results || [];
      if (!res.length) { toast('找不到「' + q + '」，換成英文試試'); return; }
      openForm({
        title: '是哪一個？', okText: '使用這個',
        fields: [{ key: 'i', label: '搜尋結果', type: 'select', value: '0', options: res.map(function (x, i) { return [String(i), x.name + '（' + [x.admin1, x.country].filter(Boolean).join('，') + '）']; }) }],
        onSave: function (v) {
          const x = res[+v.i];
          store.del(K.wx(S.tripId)); S.wxFailAt = 0;
          save('trips', Object.assign({}, S.ts.data.trip, { city: x.name, lat: x.latitude.toFixed(4), lon: x.longitude.toFixed(4) }));
          toast('天氣城市：' + x.name);
        }
      });
    } catch (e) { toast('搜尋失敗，可能沒網路'); }
  }
  setInterval(function () {
    const el = document.getElementById('lclock');
    if (el && S.ts) el.textContent = T.clockIn(S.ts.data.trip.tz || 'Asia/Tokyo');
  }, 15000);

  /* 航班 */
  function viewFlightsCard(d) {
    const fl = (d.flights || []).slice().sort(function (a, b) { return (a.depTime || '').localeCompare(b.depTime || ''); });
    return '<div class="card"><div class="row between"><h2 style="margin:0">✈️ 航班資訊</h2><button class="btn small" data-a="addflight" aria-label="新增航班">＋</button></div>' +
      (fl.length ? fl.map(function (f) {
        const extra = [f.terminal && '航廈 ' + f.terminal, f.seat && '座位 ' + f.seat, f.bookingRef && '訂位代號 ' + f.bookingRef].filter(Boolean);
        return '<div class="flight"><div data-a="flight" data-id="' + esc(f.id) + '" style="cursor:pointer"><div class="row between"><span class="chip">' + esc(f.dir) + '</span><b class="grow">' + esc(f.flightNo || '') + '</b><span class="muted">' + esc(f.airline || '') + '</span></div>' +
          '<div class="fl-route"><div><b>' + esc(f.from || '—') + '</b><small>' + fmtDT(f.depTime) + '</small></div><div class="fl-line">✈</div><div style="text-align:right"><b>' + esc(f.to || '—') + '</b><small>' + fmtDT(f.arrTime) + '</small></div></div>' +
          (extra.length ? '<div class="muted">' + extra.map(esc).join('・') + '</div>' : '') + (f.note ? '<div class="muted" style="white-space:pre-wrap">' + esc(f.note) + '</div>' : '') + '</div>' +
          (f.flightNo ? '<a class="mapbtn" target="_blank" rel="noopener" href="https://www.google.com/search?q=' + encodeURIComponent(f.flightNo + ' flight status') + '">查航班動態</a>' : '') + '</div>';
      }).join('') : '<div class="muted" style="margin-top:6px">去程、回程都填上，出發當天一看就知道幾點、哪個航廈。航班也會自動出現在每日行程裡。</div>') + '</div>';
  }
  function flightForm(f) {
    openForm({
      title: f.id ? '編輯航班' : '新增航班',
      fields: [
        { key: 'dir', label: '哪一段', type: 'select', value: f.dir || '去程', options: ['去程', '回程', '轉機', '其他'] },
        { key: 'flightNo', label: '航班號碼', value: f.flightNo, placeholder: '例如 JL802' },
        { key: 'airline', label: '航空公司', value: f.airline, placeholder: '例如 日本航空' },
        { key: 'from', label: '出發機場', value: f.from, placeholder: '例如 桃園 TPE' },
        { key: 'depTime', label: '起飛時間（出發地當地時間）', type: 'datetime-local', value: f.depTime },
        { key: 'to', label: '抵達機場', value: f.to, placeholder: '例如 岡山 OKJ' },
        { key: 'arrTime', label: '抵達時間（目的地當地時間）', type: 'datetime-local', value: f.arrTime },
        { key: 'terminal', label: '航廈', value: f.terminal, placeholder: '例如 第 2 航廈' },
        { key: 'seat', label: '座位', value: f.seat, placeholder: '例如 32A、32B' },
        { key: 'bookingRef', label: '訂位代號', value: f.bookingRef },
        { key: 'note', label: '備註', type: 'textarea', value: f.note, placeholder: '行李額度、報到時間…' }
      ],
      onSave: function (v) {
        if (!v.flightNo && !v.from && !v.to) { toast('至少填航班號碼或機場'); return false; }
        v.flightNo = v.flightNo.toUpperCase().replace(/\s+/g, '');
        save('flights', Object.assign({}, f, v));
      },
      onDelete: f.id ? function () { del('flights', f.id); } : null
    });
  }

  /* 預算 */
  function viewBudget(d, t, total, byCat) {
    const cb = t.catBudgets || {};
    const cats = T.EXPENSE_CATS.filter(function (c) { return Number(cb[c]) > 0; });
    const B = Number(t.budget) || 0;
    if (!B && !cats.length) return '<div class="card"><h2>💰 預算規劃</h2><div class="muted">設定總預算，就能隨時看到還剩多少可以花；也可以幫每個分類設額度。</div><div class="btns"><button class="btn small primary" data-a="budget">設定預算</button></div></div>';
    const left = B - total, allocated = cats.reduce(function (s, c) { return s + Number(cb[c]); }, 0);
    return '<div class="card tape"><div class="row between"><h2 style="margin:0">💰 預算規劃</h2><button class="btn small" data-a="budget">✏️ 調整</button></div>' +
      (B ? '<div class="two" style="margin-top:8px"><div><div class="muted">總預算</div><div style="font-size:22px;font-weight:800">' + T.money(B, 'TWD') + '</div></div>' +
        '<div style="text-align:right"><div class="muted">' + (left >= 0 ? '還可以花' : '已經超支') + '</div><div style="font-size:22px;font-weight:800;color:' + (left >= 0 ? '#2f7d5d' : 'var(--danger)') + '">' + T.money(Math.abs(left), 'TWD') + '</div></div></div>' +
        '<div class="bar" style="margin-top:8px"><i style="width:' + Math.min(100, total / B * 100) + '%;background:' + (left >= 0 ? 'var(--mint)' : 'var(--accent)') + '"></i></div>' +
        '<div class="muted">已花 ' + T.money(total, 'TWD') + '（' + Math.round(total / B * 100) + '%）' + (cats.length ? '・分類額度合計 ' + T.money(allocated, 'TWD') + (B - allocated > 0 ? '，未分配 ' + T.money(B - allocated, 'TWD') : '') : '') + '</div>' : '') +
      cats.map(function (c) {
        const b = Number(cb[c]), s = byCat[c] || 0, r = b - s;
        return '<div style="margin-top:12px"><div class="row between"><span>' + (CAT_ICON[c] || '') + ' ' + esc(c) + '</span><span class="muted">' + T.money(s, 'TWD') + ' / ' + T.money(b, 'TWD') + '</span></div>' +
          '<div class="bar"><i style="width:' + Math.min(100, s / b * 100) + '%;background:' + (r >= 0 ? 'var(--sun)' : 'var(--accent)') + '"></i></div>' +
          '<div class="muted" style="font-size:13px">' + (r >= 0 ? '剩 ' + T.money(r, 'TWD') : '超過 ' + T.money(-r, 'TWD')) + '・用了 ' + Math.round(s / b * 100) + '%</div></div>';
      }).join('') + '</div>';
  }
  function budgetForm() {
    const t = S.ts.data.trip, cb = t.catBudgets || {};
    openForm({
      title: '預算規劃（台幣）',
      fields: [{ key: 'budget', label: '總預算', type: 'number', value: t.budget || '', placeholder: '例如 72000' }].concat(
        T.EXPENSE_CATS.map(function (c) { return { key: 'cb_' + c, label: (CAT_ICON[c] || '') + ' ' + c + ' 額度（可不填）', type: 'number', value: cb[c] || '' }; })),
      onSave: function (v) {
        const nb = {};
        T.EXPENSE_CATS.forEach(function (c) { const n = Number(v['cb_' + c]); if (n > 0) nb[c] = Math.round(n); });
        save('trips', Object.assign({}, t, { budget: Math.round(Number(v.budget) || 0), catBudgets: nb }));
      }
    });
  }

  /* 匯率對照尺 */
  function paintRuler() {
    const box = document.getElementById('ruler'); if (!box) return;
    const cur = S.ts.data.trip.currency;
    box.innerHTML = '<h2>💱 匯率對照尺</h2><div class="muted">讀取匯率中…</div>';
    getRate(cur).then(function (r) {
      const b = document.getElementById('ruler'); if (!b) return;
      if (!r) { b.innerHTML = '<h2>💱 匯率對照尺</h2><div class="muted">抓不到匯率（可能沒網路）。有網路時打開一次，之後離線也能用。</div>'; return; }
      const steps = T.rulerSteps(r.rate);
      b.innerHTML = '<div class="row between"><h2 style="margin:0">💱 匯率對照尺</h2><span class="muted">1 ' + esc(cur) + ' ≈ ' + r.rate.toFixed(r.rate < 0.1 ? 4 : 3) + ' 台幣</span></div>' +
        '<div class="ruler">' + steps.map(function (s) { return '<div><b>' + T.money(s, cur) + '</b><span>≈ ' + T.money(s * r.rate, 'TWD') + '</span></div>'; }).join('') + '</div>' +
        '<div class="field"><label for="conv">自己換算</label><div class="row"><input id="conv" type="number" inputmode="decimal" placeholder="輸入' + esc((T.CURRENCIES[cur] || {}).name || cur) + '金額"><b id="convout" class="amt" style="min-width:110px">—</b></div></div>' +
        '<div class="muted" style="font-size:13px">' + esc(r.date) + ' 的匯率' + (r.stale ? '（沒網路，用上次存的）' : '') + '，只供參考，實際以刷卡或換匯為準。</div>';
      const inp = document.getElementById('conv');
      inp.oninput = function () { const n = Number(inp.value); document.getElementById('convout').textContent = n ? '≈ ' + T.money(n * r.rate, 'TWD') : '—'; };
    });
  }

  /* 匯出 CSV */
  function download(name, data) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  function exportCsv(kind) {
    const d = S.ts.data, t = d.trip, members = t.members || [];
    const nm = String(t.name || '旅程').replace(/[\\/:*?"<>|]/g, '');
    const plans = function () {
      const rows = [];
      d.plans.map(function (p) { return p.date; }).filter(function (x, i, a) { return x && a.indexOf(x) === i; }).sort().forEach(function (date) {
        const items = dayItems(date);
        T.computeDay(items, dayStart(date, items)).forEach(function (c, i) {
          const p = c.p;
          rows.push([p.date, c.time, i ? (p.mode || '') + ' ' + c.travel + ' 分' : '', p.type, p.title, p.address || p.place, p.phone, c.stay, T.bool(p.fixed) ? '固定' : '', p.note, p.done ? '✓' : '']);
        });
      });
      return [['日期', '時間', '交通（從上一站）', '類型', '地點', '地址', '電話', '停留（分）', '固定時間', '備註', '去過']].concat(rows);
    };
    const expenses = function () {
      return [['日期', '項目', '分類', '金額', '幣別', '匯率', '匯率日期', '台幣', '付款人', '分攤的人', '備註']].concat(d.expenses.slice().sort(function (a, b) {
        return (a.date || '').localeCompare(b.date || '');
      }).map(function (x) {
        return [x.date, x.title, x.category, x.amount, x.currency, x.rate, x.rateDate, x.twd, x.payer, (x.sharers && x.sharers.length ? x.sharers : members).join('、'), x.note];
      }));
    };
    const split = function () {
      const bal = T.balances(members, d.expenses, d.payments);
      return [['旅伴', '淨額（正數＝會收到）']].concat(Object.keys(bal).map(function (k) { return [k, bal[k]]; }))
        .concat([[], ['還要轉帳：誰', '給誰', '金額']]).concat(T.settle(bal).map(function (x) { return [x.from, x.to, x.amount]; }))
        .concat([[], ['已轉帳：日期', '誰', '給誰', '金額', '備註']]).concat(d.payments.map(function (p) { return [p.date, p.from, p.to, p.amount, p.note]; }));
    };
    let rows, label;
    if (kind === 'plans') { rows = plans(); label = '行程'; }
    else if (kind === 'expenses') { rows = expenses(); label = '記帳'; }
    else if (kind === 'split') { rows = split(); label = '分攤'; }
    else { rows = [['【每日行程】']].concat(plans(), [[], ['【旅費記帳】']], expenses(), [[], ['【旅伴分攤】']], split()); label = '全部'; }
    download(nm + '_' + label + '.csv', T.toCsv(rows));
    toast('已下載「' + nm + '_' + label + '.csv」');
  }

  /* 旅程回顧 */
  function reviewStats(d, t) {
    const days = T.tripDays(t.start, t.end);
    const total = d.expenses.reduce(function (s, x) { return s + x.twd; }, 0);
    const byCat = {};
    d.expenses.forEach(function (x) { byCat[x.category] = (byCat[x.category] || 0) + x.twd; });
    const top = Object.keys(byCat).sort(function (a, b) { return byCat[b] - byCat[a]; })[0] || '';
    const n = (t.members || []).length || 1;
    // 路線：行程地點 + 航班起訖，依時間排
    const pts = [];
    d.plans.forEach(function (p) { if (p.place) pts.push({ name: p.place, at: (p.date || '') + 'T' + (p.time || '99:99'), ico: T.PLAN_TYPES[p.type] || '📍', date: p.date }); });
    (d.flights || []).forEach(function (f) {
      if (f.from && f.depTime) pts.push({ name: f.from, at: f.depTime, ico: '✈️', date: f.depTime.slice(0, 10) });
      if (f.to && f.arrTime) pts.push({ name: f.to, at: f.arrTime, ico: '✈️', date: f.arrTime.slice(0, 10) });
    });
    pts.sort(function (a, b) { return a.at.localeCompare(b.at); });
    const route = pts.filter(function (p, i) { return i === 0 || p.name !== pts[i - 1].name; });
    route.forEach(function (p) { const i = days.indexOf(p.date); p.day = i >= 0 ? i + 1 : ''; });
    return { days: days, total: total, top: top, perPerson: total / n, route: route, places: T.routePlaces(d.plans).length, pct: t.budget ? Math.round(total / t.budget * 100) : null };
  }
  function viewReview(d, t) {
    const st = reviewStats(d, t);
    const box = function (ico, big, small) { return '<div class="card stat"><span>' + ico + '</span><b>' + big + '</b><small>' + small + '</small></div>'; };
    return '<button class="btn small" data-a="back" style="margin-top:12px">‹ 回總覽</button><h1 class="page">旅程回顧</h1>' +
      '<div class="stats">' +
      box('🗓️', st.days.length || '–', '天') + box('📍', st.places, '個地點') +
      box('👛', T.money(st.total, 'TWD'), '總花費' + (st.pct != null ? '・預算的 ' + st.pct + '%' : '')) +
      box('🏷️', esc(st.top || '–'), '最常花在') + box('👥', T.money(st.perPerson, 'TWD'), '每人平均') + box('🧾', d.expenses.length, '筆記帳') +
      '</div>' +
      '<div class="card tape"><div class="row between"><h2 style="margin:0">這趟走過</h2><span class="muted">' + (t.start ? T.md(t.start) + ' – ' + T.md(t.end) : '') + '</span></div>' +
      (st.route.length ? '<ol class="route">' + st.route.map(function (p, i) {
        return '<li><span class="node">' + p.ico + '<i>' + (i + 1) + '</i></span><b>' + esc(p.name) + '</b><small>' + (p.day ? 'DAY ' + p.day : '') + '</small></li>';
      }).join('') + '</ol>' +
        (T.routePlaces(d.plans).length >= 2 ? '<a class="btn small" target="_blank" rel="noopener" href="' + routeUrl(T.routePlaces(d.plans)) + '">🗺️ 在 Google 地圖看路線</a>' : '')
        : '<div class="empty">在每日行程填上「地點」，這裡就會畫出路線。</div>') + '</div>' +
      '<div class="card tape sun"><h2>分享圖</h2><div class="muted">一張整理好的旅程卡片，可以傳到 LINE 或存到相簿。</div>' +
      '<img id="shareprev" alt="旅程分享圖預覽" style="width:100%;border-radius:12px;border:2px solid var(--line);margin-top:10px;display:block">' +
      '<div class="btns"><button class="btn primary" data-a="shareimg">📤 分享／儲存圖片</button></div></div>';
  }
  function drawShareCanvas() {
    const d = S.ts.data, t = d.trip, st = reviewStats(d, t);
    const W = 1080, H = 1350, cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const F = '"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif';
    g.fillStyle = '#f6f1e6'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#e9e1cf'; g.lineWidth = 2;
    for (let x = 0; x <= W; x += 45) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let y = 0; y <= H; y += 45) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    const card = function (x, y, w, h, fill) {
      g.fillStyle = '#263547'; roundRect(g, x + 8, y + 10, w, h, 28); g.fill();
      g.fillStyle = fill || '#fffdf8'; roundRect(g, x, y, w, h, 28); g.fill();
      g.lineWidth = 5; g.strokeStyle = '#263547'; roundRect(g, x, y, w, h, 28); g.stroke();
    };
    // 標題卡
    card(70, 80, 940, 330);
    g.fillStyle = 'rgba(232,115,90,.5)'; g.save(); g.translate(540, 80); g.rotate(-0.03); g.fillRect(-110, -22, 220, 44); g.restore();
    g.fillStyle = '#7a7f86'; g.font = '600 34px ' + F; g.fillText('MY TRIP' + (st.days.length ? '・' + st.days.length + ' 天' : ''), 120, 170);
    let size = 84; g.font = '800 ' + size + 'px ' + F;
    while (g.measureText(t.name || '').width > 840 && size > 44) { size -= 4; g.font = '800 ' + size + 'px ' + F; }
    g.fillStyle = '#263547'; g.fillText(t.name || '', 120, 265);
    g.font = '500 38px ' + F; g.fillStyle = '#263547';
    g.fillText((t.dest || '') + (t.start ? '　' + T.md(t.start) + ' → ' + T.md(t.end) : ''), 120, 335);
    g.font = '400 30px ' + F; g.fillStyle = '#7a7f86';
    g.fillText('👥 ' + (t.members || []).join('、'), 120, 385);
    // 數字
    const stats = [['總花費', T.money(st.total, 'TWD')], ['每人平均', T.money(st.perPerson, 'TWD')], ['地點', st.places + ' 個']];
    stats.forEach(function (s, i) {
      const x = 70 + i * 320, w = 300;
      card(x, 470, w, 170, i === 0 ? '#fbf0d4' : '#fffdf8');
      g.fillStyle = '#7a7f86'; g.font = '500 30px ' + F; g.fillText(s[0], x + 30, 525);
      let fs = 50; g.font = '800 ' + fs + 'px ' + F;
      while (g.measureText(s[1]).width > w - 50 && fs > 28) { fs -= 2; g.font = '800 ' + fs + 'px ' + F; }
      g.fillStyle = '#263547'; g.fillText(s[1], x + 30, 600);
    });
    // 路線
    card(70, 700, 940, 540);
    g.fillStyle = '#263547'; g.font = '800 44px ' + F; g.fillText('這趟走過', 120, 775);
    const route = st.route.slice(0, 8);
    if (!route.length) { g.fillStyle = '#7a7f86'; g.font = '400 32px ' + F; g.fillText('（行程還沒填地點）', 120, 860); }
    const colX = [130, 590], rowY = function (i) { return 840 + (i % 4) * 92; };
    route.forEach(function (p, i) {
      const x = colX[Math.floor(i / 4)], y = rowY(i);
      g.fillStyle = '#f2c66d'; g.beginPath(); g.arc(x + 26, y, 26, 0, Math.PI * 2); g.fill();
      g.lineWidth = 4; g.strokeStyle = '#263547'; g.stroke();
      g.fillStyle = '#263547'; g.font = '800 26px ' + F; g.textAlign = 'center'; g.fillText(String(i + 1), x + 26, y + 9); g.textAlign = 'left';
      g.font = '700 32px ' + F; let name = p.name;
      while (g.measureText(name).width > 330 && name.length > 2) name = name.slice(0, -1);
      if (name !== p.name) name = name.slice(0, -1) + '…';
      g.fillText(name, x + 68, y + 4);
      g.fillStyle = '#7a7f86'; g.font = '400 24px ' + F; g.fillText(p.day ? 'DAY ' + p.day : '', x + 68, y + 36);
      if (i % 4 !== 3 && i < route.length - 1) { g.strokeStyle = '#c9bfa9'; g.setLineDash([8, 8]); g.beginPath(); g.moveTo(x + 26, y + 28); g.lineTo(x + 26, y + 64); g.stroke(); g.setLineDash([]); }
    });
    if (st.route.length > 8) { g.fillStyle = '#7a7f86'; g.font = '400 28px ' + F; g.fillText('…還有 ' + (st.route.length - 8) + ' 個地點', 590, 1200); }
    g.fillStyle = '#263547'; g.font = '700 30px ' + F; g.textAlign = 'center'; g.fillText('🧳 旅遊小幫手', W / 2, 1305); g.textAlign = 'left';
    return cv;
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function paintShare() {
    const img = document.getElementById('shareprev'); if (!img) return;
    try { img.src = drawShareCanvas().toDataURL('image/png'); } catch (e) { img.remove(); }
  }
  function shareImage() {
    const t = S.ts.data.trip, nm = String(t.name || '旅程').replace(/[\\/:*?"<>|]/g, '') + '_旅程回顧.png';
    drawShareCanvas().toBlob(async function (blob) {
      if (!blob) { toast('產生圖片失敗'); return; }
      try {
        const file = new File([blob], nm, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: t.name }); return; }
      } catch (e) { if (e && e.name === 'AbortError') return; }
      download(nm, blob); toast('圖片已下載');
    }, 'image/png');
  }

  /* ---------- 第 3 階段：AI 排行程、拍收據 ---------- */
  function showBusy(msg) {
    $sheet.innerHTML = '<div class="panel" role="status"><h3>✨ ' + esc(msg) + '</h3><div class="spin" aria-hidden="true"></div><div class="muted" style="text-align:center">請不要關掉畫面</div></div>';
    $sheet.hidden = false; $sheet.onclick = null; $sheet.oninput = null; $sheet.onchange = null;
  }
  function aiPlanForm() {
    const t = S.ts.data.trip, days = T.tripDays(t.start, t.end);
    if (!days.length) { toast('先到總覽 → 編輯旅程，填好出發日和回國日'); return; }
    const planned = {};
    S.ts.data.plans.forEach(function (p) { planned[p.date] = 1; });
    const empty = days.filter(function (d) { return !planned[d]; });
    const opts = [['all', '全部 ' + days.length + ' 天']];
    if (empty.length && empty.length < days.length) opts.push(['empty', '還沒排的 ' + empty.length + ' 天']);
    days.forEach(function (d, i) { opts.push([d, '只排 Day ' + (i + 1) + '　' + T.md(d)]); });
    openForm({
      title: '✨ AI 排行程', okText: '開始排',
      fields: [
        { key: 'scope', label: '要排哪幾天', type: 'select', value: opts[1] && opts[1][0] === 'empty' ? 'empty' : 'all', options: opts },
        { key: 'wish', label: '想去的地方、想做的事', type: 'textarea', placeholder: '例如 後樂園、倉敷老街、吃水果聖代；想安排一天去宮島' },
        { key: 'pace', label: '步調', type: 'select', value: '適中', options: ['悠閒（一天 3 個點左右）', '適中', '緊湊（能多排就多排）'] },
        { key: 'needs', label: '特別需求', placeholder: '例如 帶 5 歲小孩、不想太早起、全程搭大眾運輸', hint: 'AI 排的是草稿，會先給你預覽，勾選想要的才加入。已經排好的行程不會被動到。' }
      ],
      onSave: function (v) {
        const sel = v.scope === 'all' ? [] : v.scope === 'empty' ? empty : [v.scope];
        runAiPlan({ wish: v.wish, pace: v.pace, needs: v.needs, days: sel });
      }
    });
  }
  async function runAiPlan(opt) {
    setTimeout(function () { showBusy('AI 正在排行程，大約 10～30 秒…'); }, 0);
    try {
      const j = await api(Object.assign({ action: 'aiPlan', tripId: S.tripId, code: S.ts.code }, opt));
      aiPlanPreview(j);
    } catch (e) { closeForm(); toast(e.message); }
  }
  function aiPlanPreview(j) {
    const t = S.ts.data.trip, days = T.tripDays(t.start, t.end);
    const items = j.items || [];
    const byDate = {};
    items.forEach(function (it, i) { it._i = i; (byDate[it.date] = byDate[it.date] || []).push(it); });
    $sheet.innerHTML = '<div class="panel" role="dialog" aria-modal="true"><h3>✨ AI 排好了，勾選要加入的</h3>' +
      (j.tips ? '<div class="banner" style="background:var(--mint-soft);border-color:var(--mint)">💡 ' + esc(j.tips) + '</div>' : '') +
      Object.keys(byDate).sort().map(function (d) {
        const n = days.indexOf(d);
        return '<div class="card" style="margin:12px 0"><b>Day ' + (n + 1) + '　' + T.md(d) + '</b><ul class="list">' + byDate[d].sort(function (a, b) { return (a.time || '').localeCompare(b.time || ''); }).map(function (it) {
          return '<li class="item"><input type="checkbox" class="check" data-pick="' + it._i + '" checked aria-label="加入"><span class="time">' + esc(it.time) + '</span><span class="ico">' + (T.PLAN_TYPES[it.type] || '📍') + '</span>' +
            '<div class="body"><b>' + esc(it.title) + '</b><span class="muted">' + esc(it.place) + (it.place && it.note ? '・' : '') + esc(it.note) + '</span></div></li>';
        }).join('') + '</ul></div>';
      }).join('') +
      '<div class="muted" style="font-size:13px">營業時間、交通班次請出發前再確認一次。</div>' +
      '<div class="btns"><button class="btn" data-a="cancel">不要了</button><button class="btn primary" data-a="ok">加入勾選的</button></div></div>';
    $sheet.hidden = false; $sheet.oninput = null; $sheet.onchange = null;
    $sheet.onclick = function (ev) {
      const a = ev.target.closest('[data-a]'); if (!a) return;
      if (a.dataset.a === 'cancel') { if (confirm('確定不要這份草稿？')) closeForm(); return; }
      if (a.dataset.a === 'ok') {
        const picked = Array.prototype.slice.call($sheet.querySelectorAll('[data-pick]:checked')).map(function (el) { return items[+el.dataset.pick]; });
        if (!picked.length) { toast('沒有勾選任何項目'); return; }
        closeForm();
        addAiPlans(picked);
        toast('已加入 ' + picked.length + ' 項行程');
      }
    };
  }
  function addAiPlans(picked) {
    const t = S.ts.data.trip, ds = Object.assign({}, t.dayStarts || {});
    const byDate = {};
    picked.forEach(function (it) { (byDate[it.date] = byDate[it.date] || []).push(it); });
    let tripChanged = false;
    Object.keys(byDate).forEach(function (date) {
      const rows = byDate[date].sort(function (a, b) { return (a.time || '').localeCompare(b.time || ''); }).map(function (it) {
        return { id: uid(), _new: true, date: date, title: it.title, type: it.type, place: it.place || it.title, address: it.address || '', note: it.note, done: false,
          stay: it.stay === '' || it.stay == null ? '' : it.stay, travel: it.travel, mode: it.mode || modeDefault(), time: it.time, _keepTravel: true };
      });
      const existing = dayItems(date);
      if (!existing.length && !ds[date] && rows[0].time) { ds[date] = rows[0].time; tripChanged = true; }
      rows[0]._keepTravel = !!existing.length && Number(rows[0].travel) > 0;
      byDate[date] = existing.concat(rows);
    });
    const extra = tripChanged ? [{ op: 'save', table: 'trips', row: Object.assign({}, t, { dayStarts: ds, updatedAt: nowIso() }) }] : [];
    Object.keys(byDate).forEach(function (date, i) { commitDay(date, byDate[date], i === 0 ? extra : []); });
  }
  function saveMany(table, rows) {
    rows.forEach(function (r) {
      const row = Object.assign({}, r, { id: uid(), tripId: S.tripId, updatedAt: nowIso() });
      const op = { op: 'save', table: table, row: row };
      applyOp(S.ts.data, op); S.ts.outbox.push(op);
    });
    persist(); render(); flush();
  }

  function pickReceipt() {
    let inp = document.getElementById('rcpt');
    if (!inp) {
      inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/*'; inp.id = 'rcpt'; inp.hidden = true;
      document.body.appendChild(inp);
      inp.onchange = function () { const f = inp.files && inp.files[0]; inp.value = ''; if (f) scanReceipt(f); };
    }
    inp.click();
  }
  function shrinkImage(file) {
    return new Promise(function (resolve, reject) {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        const max = 1400, s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.82).split(',')[1]);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('讀不到這張照片，換一張試試')); };
      img.src = url;
    });
  }
  async function scanReceipt(file) {
    showBusy('AI 正在讀收據…');
    try {
      const b64 = await shrinkImage(file);
      const j = await api({ action: 'aiReceipt', tripId: S.tripId, code: S.ts.code, image: b64, mime: 'image/jpeg' });
      closeForm();
      const r = j.receipt, t = S.ts.data.trip, days = T.tripDays(t.start, t.end);
      expenseForm({
        amount: r.amount || '',
        currency: T.CURRENCIES[r.currency] ? r.currency : (t.currency || 'TWD'),
        title: r.title || r.store, category: r.category,
        date: r.date && (!days.length || days.indexOf(r.date) >= 0) ? r.date : undefined,
        note: r.store ? '店家：' + r.store : ''
      });
      if (r.currency && !T.CURRENCIES[r.currency]) toast('收據幣別是 ' + r.currency + '，App 還不支援，請手動換算');
      else toast(r.low || !r.amount ? '有些地方看不清楚，請確認金額' : '讀好了，確認一下再按儲存');
    } catch (e) { closeForm(); toast(e.message); }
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
