/**
 * 旅遊小幫手 — Google Apps Script 後端（資料倉庫）
 *
 * 1. 在 script.google.com 新增專案，把這整段貼進「程式碼.gs」
 * 2. 把下面的 ADMIN_PASSWORD 改成你自己的主密碼
 * 3. 執行一次 setup（完成授權、建立「旅遊小幫手資料」試算表）
 * 4. 部署 → 新增部署作業 → 網頁應用程式
 *    執行身分：我　｜　誰可以存取：所有人
 *
 * AI 功能（第 3 階段，可不設）：
 * 專案設定（齒輪）→ 指令碼屬性 → 新增 GEMINI_API_KEY，值貼上 Google AI Studio 的金鑰
 * （想固定模型可再加 GEMINI_MODEL，例如 gemini-3.5-flash；不加就自動挑最新的 Flash）
 * Google 地圖（查地點、算交通時間，可不設）：再新增 GOOGLE_MAPS_KEY
 * （Google Cloud 要啟用 Places API (New) 和 Routes API）
 *
 * 權限設計：
 * - 主密碼：只有你知道，用來建立旅程、查看所有邀請碼、重設邀請碼、刪除旅程
 * - 邀請碼：每趟旅程一組，拿到的人才能看、才能記帳
 */

const ADMIN_PASSWORD = 'CHANGE_ME';   // ← 改成你的主密碼（至少 6 碼）
const VERSION = 5;                     // 倉庫版本，網頁用來判斷要不要提醒更新

const TABLES = {
  trips:     { name: '旅程', cols: ['id', 'name', 'dest', 'start', 'end', 'tz', 'currency', 'members', 'code', 'note', 'createdAt', 'updatedAt', 'budget', 'catBudgets', 'city', 'lat', 'lon', 'dayStarts'] },
  plans:     { name: '行程', cols: ['id', 'tripId', 'date', 'time', 'type', 'title', 'place', 'note', 'done', 'updatedAt', 'address', 'phone', 'lat', 'lon', 'stay', 'travel', 'mode', 'fixed', 'sort'] },
  expenses:  { name: '記帳', cols: ['id', 'tripId', 'date', 'title', 'category', 'amount', 'currency', 'rate', 'rateDate', 'twd', 'payer', 'sharers', 'note', 'updatedAt'] },
  payments:  { name: '還款', cols: ['id', 'tripId', 'date', 'from', 'to', 'amount', 'note', 'updatedAt'] },
  checklist: { name: '清單', cols: ['id', 'tripId', 'group', 'text', 'done', 'sort', 'updatedAt'] },
  flights:   { name: '航班', cols: ['id', 'tripId', 'dir', 'flightNo', 'airline', 'from', 'to', 'depTime', 'arrTime', 'terminal', 'seat', 'bookingRef', 'note', 'updatedAt'] }
};
const CHILD_TABLES = ['plans', 'expenses', 'payments', 'checklist', 'flights'];
const JSON_FIELDS = ['members', 'sharers', 'catBudgets', 'dayStarts'];
const OBJ_FIELDS = ['catBudgets', 'dayStarts'];   // 這兩個是物件，其他是陣列
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 拿掉容易看錯的 0 O 1 I

const DEFAULT_CHECKLIST = [
  ['證件', '護照（效期 6 個月以上）'],
  ['證件', '填寫入境資料（例如 Visit Japan Web）'],
  ['證件', '旅平險／不便險'],
  ['金錢與網路', '換外幣現金'],
  ['金錢與網路', '網卡或 eSIM'],
  ['金錢與網路', '交通 IC 卡'],
  ['行李', '充電器、行動電源、轉接頭'],
  ['行李', '常備藥品']
];

/** 第一次請手動執行，完成授權並建立資料表 */
function setup() {
  Object.keys(TABLES).forEach(sheet_);
  const ss = book_();
  ss.getSheets().forEach(function (sh) {
    const ours = Object.keys(TABLES).some(function (t) { return TABLES[t].name === sh.getName(); });
    if (!ours && ss.getSheets().length > 1 && sh.getLastRow() === 0) ss.deleteSheet(sh);
  });
  Logger.log('設定完成！資料存在：' + ss.getUrl());
  if (ADMIN_PASSWORD === 'CHANGE_ME') Logger.log('⚠️ 記得把 ADMIN_PASSWORD 改成你自己的主密碼');
}

function doGet() {
  return json_({ ok: true, app: 'travel-helper', version: VERSION, ready: ADMIN_PASSWORD !== 'CHANGE_ME' });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); }
  catch (err) { return json_({ ok: false, error: '看不懂的請求' }); }
  const out = handle_(req);
  out.version = VERSION;
  return json_(out);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(req) {
  // AI 要等十幾秒，不佔用寫入鎖，免得別人同步卡住
  try {
    if (req.action === 'aiPlan') return aiPlan_(req);
    if (req.action === 'aiReceipt') return aiReceipt_(req);
    if (req.action === 'aiPlace') return aiPlace_(req);
    if (req.action === 'aiTravel') return aiTravel_(req);
    if (req.action === 'findPlace') return findPlace_(req);
    if (req.action === 'routeDay') return routeDay_(req);
    if (req.action === 'aiStatus') return { ok: true, ai: !!aiKey_(), maps: !!mapsKey_() };
  } catch (err) {
    return { ok: false, error: err.message || String(err), code: err.code || '' };
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    switch (req.action) {
      case 'ping':       return { ok: true };
      case 'createTrip': return createTrip_(req);
      case 'listTrips':  return listTrips_(req);
      case 'join':       return join_(req);
      case 'sync':       return sync_(req);
      case 'resetCode':  return resetCode_(req);
      case 'deleteTrip': return deleteTrip_(req);
      default:           return { ok: false, error: '未知的動作' };
    }
  } catch (err) {
    return { ok: false, error: err.message || String(err), code: err.code || '' };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- 權限 ---------- */

function fail_(msg, code) { const e = new Error(msg); e.code = code || ''; throw e; }

function checkAdmin_(req) {
  if (ADMIN_PASSWORD === 'CHANGE_ME') fail_('還沒設定主密碼：請到程式碼.gs 修改 ADMIN_PASSWORD 後重新部署');
  if (String(req.admin || '') !== ADMIN_PASSWORD) fail_('主密碼不對', 'ADMIN');
}

function tripByCode_(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return null;
  return read_('trips').filter(function (t) { return String(t.code).toUpperCase() === c; })[0] || null;
}

function checkTrip_(req) {
  const trip = read_('trips').filter(function (t) { return t.id === String(req.tripId); })[0];
  if (!trip || String(trip.code).toUpperCase() !== String(req.code || '').trim().toUpperCase()) {
    fail_('邀請碼不對，或已經被主揪更換了', 'AUTH');
  }
  return trip;
}

/* ---------- 動作 ---------- */

function createTrip_(req) {
  checkAdmin_(req);
  const t = req.trip || {};
  if (!t.name) fail_('請填旅程名稱');
  const now = new Date().toISOString();
  const trip = {
    id: uid_(), name: t.name, dest: t.dest || '', start: t.start || '', end: t.end || '',
    tz: t.tz || 'Asia/Tokyo', currency: t.currency || 'JPY', members: t.members || [],
    code: newCode_(), note: t.note || '', createdAt: now, updatedAt: now
  };
  upsert_('trips', trip);
  DEFAULT_CHECKLIST.forEach(function (c, i) {
    upsert_('checklist', { id: uid_(), tripId: trip.id, group: c[0], text: c[1], done: false, sort: i, updatedAt: now });
  });
  return { ok: true, tripId: trip.id, code: trip.code, data: snapshot_(trip.id) };
}

function listTrips_(req) {
  checkAdmin_(req);
  const trips = read_('trips').map(function (t) { return { id: t.id, name: t.name, start: t.start, end: t.end, code: t.code }; });
  return { ok: true, trips: trips };
}

function join_(req) {
  const trip = tripByCode_(req.code);
  if (!trip) fail_('找不到這組邀請碼，請再確認一次', 'AUTH');
  return { ok: true, tripId: trip.id, code: trip.code, data: snapshot_(trip.id) };
}

/** 一次送出多筆變更（離線時累積的也一起），回傳最新資料 */
function sync_(req) {
  const trip = checkTrip_(req);
  (req.ops || []).forEach(function (op) {
    if (!op || !TABLES[op.table]) return;
    if (op.table === 'trips') {
      if (op.op !== 'save') return;                       // 旅程只能改內容，不能刪
      const row = op.row || {};
      row.id = trip.id; row.code = trip.code; row.createdAt = trip.createdAt;   // 邀請碼不能從這裡改
      upsert_('trips', row);
      return;
    }
    if (CHILD_TABLES.indexOf(op.table) < 0) return;
    if (op.op === 'save') {
      const row = op.row || {};
      if (!row.id) return;
      const old = find_(op.table, row.id);
      if (old && old.tripId !== trip.id) return;           // 不能改別趟旅程的資料
      row.tripId = trip.id;
      upsert_(op.table, row);
    } else if (op.op === 'delete') {
      const old = find_(op.table, op.id);
      if (old && old.tripId === trip.id) remove_(op.table, op.id);
    }
  });
  return { ok: true, data: snapshot_(trip.id) };
}

function resetCode_(req) {
  checkAdmin_(req);
  const trip = find_('trips', req.tripId);
  if (!trip) fail_('找不到這趟旅程');
  trip.code = newCode_();
  trip.updatedAt = new Date().toISOString();
  upsert_('trips', trip);
  return { ok: true, code: trip.code, data: snapshot_(trip.id) };
}

function deleteTrip_(req) {
  checkAdmin_(req);
  const id = String(req.tripId);
  CHILD_TABLES.forEach(function (t) {
    read_(t).filter(function (r) { return r.tripId === id; }).forEach(function (r) { remove_(t, r.id); });
  });
  remove_('trips', id);
  return { ok: true };
}

function snapshot_(tripId) {
  const out = { trip: find_('trips', tripId) };
  CHILD_TABLES.forEach(function (t) {
    out[t] = read_(t).filter(function (r) { return r.tripId === tripId; });
  });
  return out;
}

/* ---------- 試算表工具 ---------- */

function book_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const ss = SpreadsheetApp.create('旅遊小幫手資料');
  props.setProperty('SHEET_ID', ss.getId());
  return ss;
}

function sheet_(table) {
  const def = TABLES[table];
  if (!def) fail_('沒有這個資料表：' + table);
  const ss = book_();
  let sh = ss.getSheetByName(def.name);
  if (!sh) {
    sh = ss.insertSheet(def.name);
    sh.getRange(1, 1, sh.getMaxRows(), def.cols.length).setNumberFormat('@');   // 全部當文字存
    sh.getRange(1, 1, 1, def.cols.length).setValues([def.cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else {
    // 改版加了新欄位時，自動補上標題列（舊資料不會動）
    const head = sh.getRange(1, 1, 1, def.cols.length).getValues()[0];
    if (head.join('|') !== def.cols.join('|')) {
      sh.getRange(1, 1, sh.getMaxRows(), def.cols.length).setNumberFormat('@');
      sh.getRange(1, 1, 1, def.cols.length).setValues([def.cols]).setFontWeight('bold');
    }
  }
  return sh;
}

function read_(table) {
  const sh = sheet_(table);
  const cols = TABLES[table].cols;
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, cols.length).getValues().map(function (vals) {
    const o = {};
    cols.forEach(function (c, i) {
      let v = vals[i];
      if (JSON_FIELDS.indexOf(c) >= 0) { const d = OBJ_FIELDS.indexOf(c) >= 0 ? {} : []; try { v = v === '' ? d : JSON.parse(v); } catch (e) { v = d; } }
      else v = String(v);
      o[c] = v;
    });
    return o;
  }).filter(function (o) { return o.id; });
}

function find_(table, id) {
  return read_(table).filter(function (r) { return r.id === String(id); })[0] || null;
}

function rowIndex_(sh, id) {
  const n = sh.getLastRow() - 1;
  if (n < 1) return -1;
  const ids = sh.getRange(2, 1, n, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return -1;
}

function upsert_(table, row) {
  const sh = sheet_(table);
  const cols = TABLES[table].cols;
  const vals = cols.map(function (c) {
    const v = row[c];
    if (JSON_FIELDS.indexOf(c) >= 0) return JSON.stringify(v || (OBJ_FIELDS.indexOf(c) >= 0 ? {} : []));
    return v === undefined || v === null ? '' : String(v);
  });
  const at = rowIndex_(sh, row.id);
  if (at > 0) sh.getRange(at, 1, 1, cols.length).setValues([vals]);
  else {
    const r = sh.getLastRow() + 1;
    sh.getRange(r, 1, 1, cols.length).setNumberFormat('@').setValues([vals]);
  }
}

function remove_(table, id) {
  const sh = sheet_(table);
  const at = rowIndex_(sh, id);
  if (at > 0) sh.deleteRow(at);
}

function uid_() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 12);
}

function newCode_() {
  const used = read_('trips').map(function (t) { return String(t.code).toUpperCase(); });
  let c;
  do {
    c = '';
    for (let i = 0; i < 8; i++) c += CODE_CHARS.charAt(Math.floor(Math.random() * CODE_CHARS.length));
  } while (used.indexOf(c) >= 0);
  return c;
}


/* ---------- AI（Gemini） ---------- */

const AI_DAILY_LIMIT = 100;      // 每趟旅程每天最多幾次
const PLAN_TYPES = ['航班', '交通', '景點', '餐廳', '住宿', '購物', '其他'];
const EXPENSE_CATS = ['機票', '住宿', '交通', '餐飲', '門票', '購物', '其他'];
const MODES = ['開車', '大眾運輸', '走路'];

function aiKey_() {
  return PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '';
}

/** 自動挑最新的 Flash 模型（名稱常換，所以不寫死），結果快取 6 小時 */
function aiModel_(key) {
  const props = PropertiesService.getScriptProperties();
  const fixed = props.getProperty('GEMINI_MODEL');
  if (fixed) return fixed;
  const cache = CacheService.getScriptCache();
  const hit = cache.get('gemini_model');
  if (hit) return hit;
  let best = 'gemini-3.5-flash', bestScore = -1;
  try {
    const res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
      headers: { 'x-goog-api-key': key }, muteHttpExceptions: true
    });
    const list = (JSON.parse(res.getContentText()).models || []);
    list.forEach(function (m) {
      const id = String(m.name || '').replace(/^models\//, '');
      const methods = m.supportedGenerationMethods || [];
      if (methods.length && methods.indexOf('generateContent') < 0) return;
      const mm = /^gemini-(\d+(?:\.\d+)?)-flash$/.exec(id);      // 只要正式版 Flash，不要 lite / preview / image
      if (!mm) return;
      const score = parseFloat(mm[1]);
      if (score > bestScore) { bestScore = score; best = id; }
    });
  } catch (e) { /* 用預設 */ }
  cache.put('gemini_model', best, 21600);
  return best;
}

function aiQuota_(tripId) {
  const props = PropertiesService.getScriptProperties();
  const today = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd');
  const k = 'ai_' + tripId + '_' + today;
  const n = Number(props.getProperty(k) || 0);
  if (n >= AI_DAILY_LIMIT) fail_('這趟旅程今天的 AI 次數用完了（每天 ' + AI_DAILY_LIMIT + ' 次），明天再試');
  props.setProperty(k, String(n + 1));
  // 順手清掉以前的計數
  Object.keys(props.getProperties()).forEach(function (key) {
    if (key.indexOf('ai_') === 0 && key.slice(-8) !== today) props.deleteProperty(key);
  });
}

/** 呼叫 Gemini，要求只回 JSON，並把回應解析成物件 */
function aiJson_(parts, tools) {
  const key = aiKey_();
  if (!key) fail_('主揪還沒設定 AI 金鑰（GEMINI_API_KEY）', 'NOKEY');
  const model = aiModel_(key);
  const res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-goog-api-key': key },
    payload: JSON.stringify(Object.assign({ contents: [{ role: 'user', parts: parts }], generationConfig: { temperature: 0.4 } }, tools ? { tools: tools } : {}))
  });
  const code = res.getResponseCode();
  const body = JSON.parse(res.getContentText() || '{}');
  if (code === 404) CacheService.getScriptCache().remove('gemini_model');   // 模型下架了，下次重挑
  if (code !== 200) fail_('AI 暫時無法使用（' + code + '）' + (body.error && body.error.message ? '：' + body.error.message : ''));
  const text = ((((body.candidates || [])[0] || {}).content || {}).parts || []).map(function (x) { return x.text || ''; }).join('');
  const s = text.indexOf('{'), e = text.lastIndexOf('}');
  if (s < 0 || e < s) fail_('AI 回覆看不懂，再試一次');
  try { return { data: JSON.parse(text.slice(s, e + 1)), model: model }; }
  catch (err) { fail_('AI 回覆看不懂，再試一次'); }
}

function aiPlan_(req) {
  const trip = checkTrip_(req);
  aiQuota_(trip.id);
  const days = [];
  if (trip.start && trip.end) {
    for (let d = new Date(trip.start + 'T00:00:00Z'); d <= new Date(trip.end + 'T00:00:00Z') && days.length < 30; d.setUTCDate(d.getUTCDate() + 1)) {
      days.push(d.toISOString().slice(0, 10));
    }
  }
  if (!days.length) fail_('請先在旅程填好出發日和回國日');
  const want = (req.days && req.days.length) ? days.filter(function (d) { return req.days.indexOf(d) >= 0; }) : days;
  const existing = read_('plans').filter(function (p) { return p.tripId === trip.id; })
    .map(function (p) { return p.date + ' ' + (p.time || '') + ' ' + p.title + (p.place ? '（' + p.place + '）' : ''); });
  const flights = read_('flights').filter(function (f) { return f.tripId === trip.id; })
    .map(function (f) { return f.dir + ' ' + f.flightNo + ' ' + f.from + ' ' + f.depTime + ' → ' + f.to + ' ' + f.arrTime; });
  const prompt = [
    '你是熟悉當地的旅遊規劃師，請用台灣繁體中文，幫一個家庭排每日行程草稿。',
    '目的地：' + (trip.dest || trip.name),
    '旅程名稱：' + trip.name,
    '要排的日期：' + want.join('、') + '（整趟：' + days[0] + ' 到 ' + days[days.length - 1] + '）',
    '人數：' + (trip.members || []).length + ' 人',
    '步調：' + (req.pace || '適中'),
    '想去的地方或想做的事：' + (req.wish || '沒有特別指定，請推薦當地經典'),
    '特別需求：' + (req.needs || '無'),
    flights.length ? '已訂航班（第一天和最後一天要配合起降時間，留足機場往返時間）：' + flights.join('；') : '',
    existing.length ? '已經排好的行程（不要重複，時間不要衝突）：' + existing.join('；') : '',
    '規則：每天 3～6 項，時間用 24 小時制 HH:MM；地點寫 Google 地圖搜得到的正式名稱（可加當地文字）；',
    'type 只能是：' + PLAN_TYPES.join('、') + '；note 一句話寫重點（交通方式、要不要預約、大概停留多久）；',
    '不要編造不存在的店家或景點，不確定的寫「建議出發前確認營業時間」。',
    '只回傳 JSON，不要其他文字，格式：',
    'stay 是建議停留分鐘數；travel 是從前一站過來的交通分鐘數（每天第一項填 0）；mode 只能是 開車、大眾運輸、走路；address 寫完整地址（不確定就留空）。',
    '{"days":[{"date":"YYYY-MM-DD","items":[{"time":"09:00","type":"景點","title":"…","place":"…","address":"…","stay":60,"travel":0,"mode":"大眾運輸","note":"…"}]}],"tips":"整體建議一兩句"}'
  ].filter(Boolean).join('\n');
  const r = aiJson_([{ text: prompt }]);
  const out = [];
  (r.data.days || []).forEach(function (d) {
    if (want.indexOf(d.date) < 0) return;
    (d.items || []).slice(0, 8).forEach(function (it) {
      if (!it || !it.title) return;
      out.push({
        date: d.date,
        time: /^\d{1,2}:\d{2}$/.test(it.time || '') ? ('0' + it.time).slice(-5) : '',
        type: PLAN_TYPES.indexOf(it.type) >= 0 ? it.type : '景點',
        title: String(it.title).slice(0, 60), place: String(it.place || '').slice(0, 80), note: String(it.note || '').slice(0, 200),
        address: String(it.address || '').slice(0, 120),
        stay: Math.max(0, Math.min(600, Math.round(Number(it.stay) || 0))) || '',
        travel: Math.max(0, Math.min(600, Math.round(Number(it.travel) || 0))),
        mode: MODES.indexOf(it.mode) >= 0 ? it.mode : ''
      });
    });
  });
  if (!out.length) fail_('AI 沒排出東西，換個說法再試一次');
  return { ok: true, items: out, tips: String(r.data.tips || '').slice(0, 300), model: r.model };
}

function aiReceipt_(req) {
  const trip = checkTrip_(req);
  const img = String(req.image || '');
  if (!img || img.length > 8000000) fail_('照片太大或沒有照片');
  aiQuota_(trip.id);
  const prompt = [
    '這是一張旅行中的收據或發票照片。請讀出以下資訊，只回傳 JSON，不要其他文字：',
    '{"amount":數字（實際付款總額，含稅；只要數字）,"currency":"ISO 幣別代碼","store":"店名","title":"買了什麼（台灣繁體中文，10 字內）","category":"分類","date":"YYYY-MM-DD 或空字串","confidence":"high 或 low"}',
    '幣別判斷：看符號、國家、語言（日文收據的 ¥／円 是 JPY；韓文 ₩ 是 KRW；台灣的「元」是 TWD）。這趟旅程的當地幣別是 ' + (trip.currency || 'JPY') + '。',
    '分類只能是：' + EXPENSE_CATS.join('、') + '。',
    '看不清楚的欄位留空字串，金額看不清楚就填 0 並把 confidence 設成 low。'
  ].join('\n');
  const r = aiJson_([{ text: prompt }, { inline_data: { mime_type: req.mime || 'image/jpeg', data: img } }]);
  const d = r.data || {};
  return {
    ok: true, model: r.model,
    receipt: {
      amount: Number(d.amount) || 0,
      currency: /^[A-Z]{3}$/.test(d.currency || '') ? d.currency : (trip.currency || 'JPY'),
      store: String(d.store || '').slice(0, 60), title: String(d.title || '').slice(0, 40),
      category: EXPENSE_CATS.indexOf(d.category) >= 0 ? d.category : '其他',
      date: /^\d{4}-\d{2}-\d{2}$/.test(d.date || '') ? d.date : '',
      low: d.confidence === 'low'
    }
  };
}


/** 用 Google 搜尋查地點的地址、電話、座標 */
function aiPlace_(req) {
  const trip = checkTrip_(req);
  const q = String(req.q || '').trim().slice(0, 100);
  if (!q) fail_('請先填地點名稱');
  aiQuota_(trip.id);
  const prompt = [
    '請用 Google 搜尋，找出這個地點目前正確的資訊：「' + q + '」' + (req.hint ? '（補充：' + String(req.hint).slice(0, 100) + '）' : ''),
    '這趟旅程的目的地是：' + (trip.dest || trip.name) + '。同名地點很多時，選在目的地附近的那一個。',
    '只回傳 JSON，不要其他文字：',
    '{"name":"正式名稱","address":"完整地址（要能在 Google 地圖搜到）","phone":"電話，外國要含國碼，例如 +81-86-272-1148；查不到留空","lat":緯度數字,"lon":經度數字,"hours":"營業時間一句話；查不到留空"}',
    '找不到這個地點就回傳 {"name":""}。電話和地址不確定就留空，絕對不要編造。'
  ].join('\n');
  const r = aiJson_([{ text: prompt }], [{ google_search: {} }]);
  const d = r.data || {};
  if (!d.name) fail_('找不到「' + q + '」，換個寫法或加上城市名再試');
  const lat = Number(d.lat), lon = Number(d.lon);
  return {
    ok: true, model: r.model,
    place: {
      name: String(d.name).slice(0, 80), address: String(d.address || '').slice(0, 160),
      phone: String(d.phone || '').replace(/[^\d+\-() ]/g, '').slice(0, 30), hours: String(d.hours || '').slice(0, 120),
      lat: isFinite(lat) && lat !== 0 ? lat.toFixed(5) : '', lon: isFinite(lon) && lon !== 0 ? lon.toFixed(5) : ''
    }
  };
}

/** 估算一天裡每一段的交通時間 */
function aiTravel_(req) {
  const trip = checkTrip_(req);
  const legs = (req.legs || []).slice(0, 20);
  if (!legs.length) fail_('這天至少要有兩個地點才需要估交通時間');
  aiQuota_(trip.id);
  const lines = legs.map(function (l, i) {
    const f = l.from || {}, t = l.to || {};
    return (i + 1) + '. ' + (f.name || '') + (f.address ? '（' + f.address + '）' : '') + ' → ' + (t.name || '') + (t.address ? '（' + t.address + '）' : '') +
      '，交通方式：' + (MODES.indexOf(l.mode) >= 0 ? l.mode : '大眾運輸') + (l.km ? '，直線距離約 ' + l.km + ' 公里' : '');
  });
  const prompt = [
    '你熟悉 ' + (trip.dest || trip.name) + ' 的交通。請估算下面每一段「門到門」的交通時間（分鐘），',
    '大眾運輸要含走路到車站和等車，開車要含找停車位，用一般觀光客的速度估，寧可多估一點。',
    lines.join('\n'),
    '只回傳 JSON，不要其他文字：{"minutes":[每一段的分鐘數，順序跟上面一樣],"note":"一句提醒（可留空）"}'
  ].join('\n');
  const r = aiJson_([{ text: prompt }]);
  const m = (r.data.minutes || []).map(function (x) { return Math.max(1, Math.min(720, Math.round(Number(x) || 0))); });
  if (m.length !== legs.length) fail_('AI 回的段數對不起來，再試一次');
  return { ok: true, minutes: m, note: String(r.data.note || '').slice(0, 200), model: r.model };
}


/* ---------- Google 地圖（Places API (New)、Routes API） ---------- */

function mapsKey_() {
  return PropertiesService.getScriptProperties().getProperty('GOOGLE_MAPS_KEY') || '';
}
function mapsError_(code, body, what) {
  const msg = (body && body.error && body.error.message) || '';
  if (code === 403) fail_('Google 地圖金鑰不能用來' + what + '（請確認 Google Cloud 已啟用對應的 API，且金鑰限制有勾選它）');
  fail_('Google 地圖暫時無法使用（' + code + '）' + (msg ? '：' + msg : ''));
}

/** 查地點：有 Google 地圖金鑰就用 Places Text Search（快、準），沒有或查不到就退回 AI */
function findPlace_(req) {
  const trip = checkTrip_(req);
  const q = String(req.q || '').trim().slice(0, 100);
  if (!q) fail_('請先填地點名稱');
  const key = mapsKey_();
  if (!key) { const r = aiPlace_(req); return { ok: true, source: 'ai', places: [r.place] }; }
  aiQuota_(trip.id);
  const body = { textQuery: q + (trip.lat ? '' : ' ' + (trip.dest || '')), languageCode: 'zh-TW', pageSize: 5 };
  if (trip.lat && trip.lon) body.locationBias = { circle: { center: { latitude: Number(trip.lat), longitude: Number(trip.lon) }, radius: 50000 } };
  const res = UrlFetchApp.fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: {
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.location,places.regularOpeningHours.weekdayDescriptions'
    },
    payload: JSON.stringify(body)
  });
  const code = res.getResponseCode(), data = JSON.parse(res.getContentText() || '{}');
  if (code !== 200) mapsError_(code, data, '查地點');
  const list = (data.places || []).map(function (pl) {
    const loc = pl.location || {};
    const hours = ((pl.regularOpeningHours || {}).weekdayDescriptions || []);
    return {
      name: String((pl.displayName || {}).text || '').slice(0, 80),
      address: String(pl.formattedAddress || '').slice(0, 160),
      phone: String(pl.internationalPhoneNumber || pl.nationalPhoneNumber || '').slice(0, 30),
      lat: loc.latitude != null ? Number(loc.latitude).toFixed(5) : '', lon: loc.longitude != null ? Number(loc.longitude).toFixed(5) : '',
      hours: hours.join('；').slice(0, 300)
    };
  }).filter(function (x) { return x.name; });
  if (!list.length) {
    if (aiKey_()) { const r = aiPlace_(req); return { ok: true, source: 'ai', places: [r.place] }; }
    fail_('Google 地圖找不到「' + q + '」，換個寫法或加上城市名再試');
  }
  return { ok: true, source: 'maps', places: list };
}

/** 算一天每一段的交通時間：Routes API 平行算，算不出來的段落再請 AI 估 */
function routeDay_(req) {
  const trip = checkTrip_(req);
  const legs = (req.legs || []).slice(0, 20);
  if (!legs.length) fail_('這天至少要有兩個地點才需要算交通時間');
  const key = mapsKey_();
  if (!key) { const r = aiTravel_(req); return { ok: true, minutes: r.minutes, sources: r.minutes.map(function () { return 'ai'; }), note: r.note }; }
  aiQuota_(trip.id);
  const MODE = { 開車: 'DRIVE', 大眾運輸: 'TRANSIT', 走路: 'WALK' };
  const wp = function (s) {
    if (Number(s.lat) && Number(s.lon)) return { location: { latLng: { latitude: Number(s.lat), longitude: Number(s.lon) } } };
    return { address: String(s.address || s.name || '') + (s.address ? '' : ' ' + (trip.dest || '')) };
  };
  const now = Date.now();
  const reqs = legs.map(function (l) {
    const mode = MODE[l.mode] || 'TRANSIT';
    const body = { origin: wp(l.from || {}), destination: wp(l.to || {}), travelMode: mode, languageCode: 'zh-TW' };
    const dep = l.departure ? Date.parse(l.departure) : NaN;
    if (mode === 'DRIVE') body.routingPreference = (dep > now + 60000) ? 'TRAFFIC_AWARE' : 'TRAFFIC_UNAWARE';
    if (dep > now + 60000 && mode !== 'WALK') body.departureTime = new Date(dep).toISOString();
    return {
      url: 'https://routes.googleapis.com/directions/v2:computeRoutes', method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.duration' }, payload: JSON.stringify(body)
    };
  });
  const out = [], sources = [];
  let denied = null;
  UrlFetchApp.fetchAll(reqs).forEach(function (res, i) {
    const code = res.getResponseCode(), data = JSON.parse(res.getContentText() || '{}');
    if (code === 403) denied = data;
    const d = code === 200 && data.routes && data.routes[0] && data.routes[0].duration;
    const sec = d ? parseInt(String(d), 10) : NaN;
    out[i] = isFinite(sec) ? Math.max(1, Math.round(sec / 60)) : null;
    sources[i] = out[i] == null ? '' : 'maps';
  });
  if (denied && out.every(function (x) { return x == null; })) mapsError_(403, denied, '算交通時間');
  // 算不出來的（例如當地沒有大眾運輸資料）請 AI 補
  const missing = out.map(function (x, i) { return x == null ? i : -1; }).filter(function (i) { return i >= 0; });
  let note = '';
  if (missing.length && aiKey_()) {
    try {
      const r = aiTravel_({ tripId: req.tripId, code: req.code, legs: missing.map(function (i) { return legs[i]; }) });
      missing.forEach(function (i, k) { out[i] = r.minutes[k]; sources[i] = 'ai'; });
      note = r.note;
    } catch (e) { /* 留空，網頁會用預設值 */ }
  }
  return { ok: true, minutes: out, sources: sources, note: note };
}
