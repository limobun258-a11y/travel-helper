/**
 * 旅遊小幫手 — Google Apps Script 後端（資料倉庫）
 *
 * 1. 在 script.google.com 新增專案，把這整段貼進「程式碼.gs」
 * 2. 把下面的 ADMIN_PASSWORD 改成你自己的主密碼
 * 3. 執行一次 setup（完成授權、建立「旅遊小幫手資料」試算表）
 * 4. 部署 → 新增部署作業 → 網頁應用程式
 *    執行身分：我　｜　誰可以存取：所有人
 *
 * 權限設計：
 * - 主密碼：只有你知道，用來建立旅程、查看所有邀請碼、重設邀請碼、刪除旅程
 * - 邀請碼：每趟旅程一組，拿到的人才能看、才能記帳
 */

const ADMIN_PASSWORD = 'CHANGE_ME';   // ← 改成你的主密碼（至少 6 碼）
const VERSION = 2;                     // 倉庫版本，網頁用來判斷要不要提醒更新

const TABLES = {
  trips:     { name: '旅程', cols: ['id', 'name', 'dest', 'start', 'end', 'tz', 'currency', 'members', 'code', 'note', 'createdAt', 'updatedAt', 'budget', 'catBudgets', 'city', 'lat', 'lon'] },
  plans:     { name: '行程', cols: ['id', 'tripId', 'date', 'time', 'type', 'title', 'place', 'note', 'done', 'updatedAt'] },
  expenses:  { name: '記帳', cols: ['id', 'tripId', 'date', 'title', 'category', 'amount', 'currency', 'rate', 'rateDate', 'twd', 'payer', 'sharers', 'note', 'updatedAt'] },
  payments:  { name: '還款', cols: ['id', 'tripId', 'date', 'from', 'to', 'amount', 'note', 'updatedAt'] },
  checklist: { name: '清單', cols: ['id', 'tripId', 'group', 'text', 'done', 'sort', 'updatedAt'] },
  flights:   { name: '航班', cols: ['id', 'tripId', 'dir', 'flightNo', 'airline', 'from', 'to', 'depTime', 'arrTime', 'terminal', 'seat', 'bookingRef', 'note', 'updatedAt'] }
};
const CHILD_TABLES = ['plans', 'expenses', 'payments', 'checklist', 'flights'];
const JSON_FIELDS = ['members', 'sharers', 'catBudgets'];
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
      if (JSON_FIELDS.indexOf(c) >= 0) { const d = c === 'catBudgets' ? {} : []; try { v = v === '' ? d : JSON.parse(v); } catch (e) { v = d; } }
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
    if (JSON_FIELDS.indexOf(c) >= 0) return JSON.stringify(v || (c === 'catBudgets' ? {} : []));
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
