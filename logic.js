/* 旅遊小幫手 — 純計算工具（不碰畫面，方便測試） */
(function (root) {
  const CURRENCIES = {
    TWD: { sym: 'NT$', name: '台幣' }, JPY: { sym: '¥', name: '日圓' }, KRW: { sym: '₩', name: '韓元' },
    THB: { sym: '฿', name: '泰銖' }, USD: { sym: 'US$', name: '美元' }, EUR: { sym: '€', name: '歐元' },
    HKD: { sym: 'HK$', name: '港幣' }, SGD: { sym: 'S$', name: '新幣' }, CNY: { sym: 'RMB¥', name: '人民幣' },
    VND: { sym: '₫', name: '越南盾' }, GBP: { sym: '£', name: '英鎊' }, AUD: { sym: 'A$', name: '澳幣' },
    MYR: { sym: 'RM', name: '馬幣' }, PHP: { sym: '₱', name: '披索' }
  };
  const TIMEZONES = [
    ['Asia/Tokyo', '日本'], ['Asia/Seoul', '韓國'], ['Asia/Bangkok', '泰國／越南'], ['Asia/Taipei', '台灣'],
    ['Asia/Hong_Kong', '香港／澳門'], ['Asia/Shanghai', '中國'], ['Asia/Singapore', '新加坡／馬來西亞'],
    ['Asia/Manila', '菲律賓'], ['Europe/London', '英國'], ['Europe/Paris', '西歐'],
    ['America/Los_Angeles', '美西'], ['America/New_York', '美東'], ['Australia/Sydney', '澳洲東岸']
  ];
  const EXPENSE_CATS = ['機票', '住宿', '交通', '餐飲', '門票', '購物', '其他'];
  const PLAN_TYPES = {
    航班: '✈️', 交通: '🚃', 景點: '📍', 餐廳: '🍜', 住宿: '🛏️', 購物: '🛍️', 其他: '📝'
  };
  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

  function todayIn(tz) {
    return new Date().toLocaleDateString('en-CA', { timeZone: tz || 'Asia/Taipei' });
  }
  function parseDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  }
  function fmtDate(d) { return d.toISOString().slice(0, 10); }
  function daysBetween(a, b) {
    const x = parseDate(a), y = parseDate(b);
    if (!x || !y) return null;
    return Math.round((y - x) / 86400000);
  }
  function tripDays(start, end) {
    const s = parseDate(start), e = parseDate(end);
    if (!s || !e || e < s) return start ? [start] : [];
    const out = [];
    for (let d = new Date(s); d <= e && out.length < 60; d.setUTCDate(d.getUTCDate() + 1)) out.push(fmtDate(d));
    return out;
  }
  function md(s) {
    const d = parseDate(s);
    if (!d) return s || '';
    return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '（' + WEEK[d.getUTCDay()] + '）';
  }
  function money(n, cur) {
    const c = CURRENCIES[cur] || { sym: (cur || '') + ' ' };
    const v = Math.round(Number(n) || 0);
    return (v < 0 ? '-' : '') + c.sym + Math.abs(v).toLocaleString('en-US');
  }
  function num(v, d) { const n = Number(v); return isFinite(n) ? n : (d || 0); }
  function bool(v) { return v === true || v === 'true' || v === 'TRUE'; }

  /** 把後端傳來的文字欄位轉回數字／布林 */
  function normalize(data) {
    if (!data) return data;
    (data.expenses || []).forEach(function (x) {
      x.amount = num(x.amount); x.rate = num(x.rate, 1); x.twd = num(x.twd);
      if (!Array.isArray(x.sharers)) x.sharers = [];
    });
    (data.payments || []).forEach(function (x) { x.amount = num(x.amount); });
    (data.plans || []).forEach(function (x) { x.done = bool(x.done); });
    (data.checklist || []).forEach(function (x) { x.done = bool(x.done); x.sort = num(x.sort); });
    (data.flights || []).forEach(function (x) { x.dir = x.dir || '去程'; });
    if (!data.flights) data.flights = [];
    if (data.trip) {
      if (!Array.isArray(data.trip.members)) data.trip.members = [];
      if (!data.trip.dayStarts || typeof data.trip.dayStarts !== 'object' || Array.isArray(data.trip.dayStarts)) data.trip.dayStarts = {};
      if (!data.trip.catBudgets || typeof data.trip.catBudgets !== 'object' || Array.isArray(data.trip.catBudgets)) data.trip.catBudgets = {};
      data.trip.budget = num(data.trip.budget);
    }
    return data;
  }

  /** 每個人的淨額（台幣）：正數＝會收到，負數＝要付出 */
  function balances(members, expenses, payments) {
    const bal = {};
    (members || []).forEach(function (m) { bal[m] = 0; });
    (expenses || []).forEach(function (x) {
      const total = num(x.twd);
      const who = (x.sharers && x.sharers.length) ? x.sharers : members;
      if (!x.payer || !who.length || !total) return;
      bal[x.payer] = (bal[x.payer] || 0) + total;
      const each = total / who.length;
      who.forEach(function (m) { bal[m] = (bal[m] || 0) - each; });
    });
    (payments || []).forEach(function (p) {
      const a = num(p.amount);
      bal[p.from] = (bal[p.from] || 0) + a;
      bal[p.to] = (bal[p.to] || 0) - a;
    });
    Object.keys(bal).forEach(function (k) { bal[k] = Math.round(bal[k]); });
    return bal;
  }

  /** 用最少轉帳筆數結清：每次讓欠最多的人付給該收最多的人 */
  function settle(bal) {
    const cred = [], debt = [];
    Object.keys(bal).forEach(function (k) {
      if (bal[k] > 0) cred.push({ name: k, v: bal[k] });
      else if (bal[k] < 0) debt.push({ name: k, v: -bal[k] });
    });
    const out = [];
    let guard = 0;
    while (cred.length && debt.length && guard++ < 200) {
      cred.sort(function (a, b) { return b.v - a.v; });
      debt.sort(function (a, b) { return b.v - a.v; });
      const c = cred[0], d = debt[0];
      const amt = Math.min(c.v, d.v);
      if (amt >= 1) out.push({ from: d.name, to: c.name, amount: Math.round(amt) });
      c.v -= amt; d.v -= amt;
      if (c.v < 1) cred.shift();
      if (d.v < 1) debt.shift();
    }
    return out;
  }


  /** Open-Meteo 天氣代碼 → 中文與圖示 */
  function weatherText(code) {
    const c = Number(code);
    if (c === 0) return ['☀️', '晴'];
    if (c === 1) return ['🌤️', '大致晴朗'];
    if (c === 2) return ['⛅', '多雲時晴'];
    if (c === 3) return ['☁️', '陰'];
    if (c === 45 || c === 48) return ['🌫️', '霧'];
    if (c >= 51 && c <= 57) return ['🌦️', '毛毛雨'];
    if (c >= 61 && c <= 67) return ['🌧️', '雨'];
    if (c >= 71 && c <= 77) return ['🌨️', '雪'];
    if (c >= 80 && c <= 82) return ['🌦️', '陣雨'];
    if (c === 85 || c === 86) return ['🌨️', '陣雪'];
    if (c >= 95) return ['⛈️', '雷雨'];
    return ['🌡️', ''];
  }

  /** 匯率對照尺要顯示哪幾個面額：依匯率大小自動挑 */
  function rulerSteps(rate) {
    const r = Number(rate) || 1;
    // 讓最小面額大約等於台幣 100～300
    const base = [1, 2, 5];
    let unit = 1;
    while (unit * r < 100) unit *= 10;
    while (unit * r > 3000 && unit > 1) unit /= 10;
    const out = [];
    [1, 3, 5, 10].forEach(function (m) { out.push(unit * m); });
    return out;
  }

  /** 轉成 Excel 打得開的 CSV（含 BOM，中文不會亂碼） */
  function toCsv(rows) {
    return '\ufeff' + rows.map(function (r) {
      return r.map(function (v) {
        const s = v == null ? '' : String(v);
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    }).join('\r\n');
  }

  /** 行程裡出現過的地點（依日期、時間排序、不重複） */
  function routePlaces(plans) {
    const seen = {};
    return (plans || []).slice().sort(function (a, b) {
      return ((a.date || '') + (a.time || '99')).localeCompare((b.date || '') + (b.time || '99'));
    }).filter(function (p) {
      const k = (p.place || '').trim();
      if (!k || seen[k]) return false;
      seen[k] = 1; return true;
    });
  }

  /** 某時區現在的時間文字 */
  function clockIn(tz) {
    try { return new Date().toLocaleTimeString('zh-TW', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }); }
    catch (e) { return ''; }
  }


  /* ---------- 時間軸計算 ---------- */
  const MODES = { 開車: '🚗', 大眾運輸: '🚃', 走路: '🚶' };
  const STAY_DEFAULT = { 景點: 60, 餐廳: 60, 購物: 60, 住宿: 0, 交通: 0, 航班: 0, 其他: 30 };
  const TRAVEL_DEFAULT = 30;
  function hm(s) { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? (+m[1]) * 60 + (+m[2]) : null; }
  function fmtHM(n) { n = ((Math.round(n) % 1440) + 1440) % 1440; return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0'); }
  function blank(v) { return v === '' || v == null; }
  function durText(min) {
    min = Math.round(min);
    if (min < 60) return min + ' 分';
    return Math.floor(min / 60) + ' 小時' + (min % 60 ? ' ' + (min % 60) + ' 分' : '');
  }
  /** 一天的排序：有 sort 照 sort，舊資料照時間 */
  function sortDay(items) {
    return items.slice().sort(function (a, b) {
      const sa = blank(a.sort) ? null : Number(a.sort), sb = blank(b.sort) ? null : Number(b.sort);
      if (sa !== null && sb !== null && sa !== sb) return sa - sb;
      return (a.time || '99:99').localeCompare(b.time || '99:99');
    });
  }
  /**
   * 依出發時間、停留、交通往下推算每一站的時刻。
   * 固定時間的站：時刻不動，趕不上會標 late（分鐘），太早到會標 wait。
   * 舊資料沒填停留時間：用原本前後兩站的時間差反推。
   */
  function computeDay(items, start) {
    const travelOf = function (i) { return i === 0 ? 0 : (blank(items[i].travel) ? TRAVEL_DEFAULT : num(items[i].travel)); };
    const stayOf = function (i) {
      const p = items[i];
      if (!blank(p.stay)) return num(p.stay);
      const a = hm(p.time), nx = items[i + 1], b = nx && hm(nx.time);
      if (a !== null && b !== null && b > a) return Math.max(0, b - a - travelOf(i + 1));
      return STAY_DEFAULT[p.type] != null ? STAY_DEFAULT[p.type] : 30;
    };
    let cur = hm(start);
    if (cur === null) cur = items.length && hm(items[0].time) !== null ? hm(items[0].time) : 9 * 60;
    return items.map(function (p, i) {
      const travel = travelOf(i), depart = cur;
      const arrive = i === 0 ? cur : cur + travel;
      let t = arrive, late = 0, wait = 0;
      if (bool(p.fixed) && hm(p.time) !== null) {
        t = hm(p.time);
        if (i > 0) { if (arrive > t) late = arrive - t; else wait = t - arrive; }
      }
      const stay = stayOf(i);
      cur = t + stay;
      return { p: p, time: fmtHM(t), depart: fmtHM(depart), travel: travel, stay: stay, late: late, wait: wait, end: fmtHM(cur) };
    });
  }
  /** 兩點直線距離（公里） */
  function km(a, b) {
    const la1 = num(a.lat), lo1 = num(a.lon), la2 = num(b.lat), lo2 = num(b.lon);
    if (!la1 || !lo1 || !la2 || !lo2) return null;
    const R = 6371, r = Math.PI / 180;
    const dla = (la2 - la1) * r, dlo = (lo2 - lo1) * r;
    const h = Math.sin(dla / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(dlo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  /** 沒有 AI 時的粗估：依直線距離與交通方式 */
  function estimateTravel(a, b, mode) {
    const d = km(a, b);
    if (d === null) return null;
    if (mode === '走路') return Math.max(5, Math.round(d * 1.3 / 4.5 * 60));
    if (mode === '開車') return Math.max(5, Math.round(d * 1.3 / 35 * 60 + 5));
    return Math.max(10, Math.round(d * 1.3 / 22 * 60 + 10));
  }


  /* ---------- 自動排順：找繞最少路的順序 ---------- */
  function hasGeo(p) { return !!(num(p.lat) && num(p.lon)); }
  function pathKm(list) {
    let s = 0;
    for (let i = 1; i < list.length; i++) { const d = km(list[i - 1], list[i]); if (d !== null) s += d; }
    return s;
  }
  function segCost(seg, prev, next) {
    let s = 0;
    if (prev) { const d = km(prev, seg[0]); if (d !== null) s += d; }
    for (let i = 1; i < seg.length; i++) s += km(seg[i - 1], seg[i]) || 0;
    if (next) { const d = km(seg[seg.length - 1], next); if (d !== null) s += d; }
    return s;
  }
  function bestPerm(seg, prev, next) {
    if (seg.length < 2) return seg.slice();
    let best = seg.slice(), bestC = segCost(seg, prev, next);
    if (seg.length <= 7) {            // 7 站以內：全部排列都試一次（最多 5040 種）
      const a = seg.slice(), c = new Array(a.length).fill(0);
      let i = 0;
      while (i < a.length) {
        if (c[i] < i) {
          const k = i % 2 ? c[i] : 0, tmp = a[k]; a[k] = a[i]; a[i] = tmp;
          const cost = segCost(a, prev, next);
          if (cost < bestC - 1e-9) { bestC = cost; best = a.slice(); }
          c[i]++; i = 0;
        } else { c[i] = 0; i++; }
      }
      return best;
    }
    // 站很多：最近的先去，再用 2-opt 修正交叉的路線
    const left = seg.slice(), route = [];
    let cur = prev || left.shift();
    if (!prev) route.push(cur);
    while (left.length) {
      let bi = 0, bd = Infinity;
      left.forEach(function (p, i) { const d = km(cur, p); if (d !== null && d < bd) { bd = d; bi = i; } });
      cur = left.splice(bi, 1)[0]; route.push(cur);
    }
    let improved = true, guard = 0;
    while (improved && guard++ < 50) {
      improved = false;
      for (let i = 0; i < route.length - 1; i++) for (let j = i + 1; j < route.length; j++) {
        const t = route.slice(0, i).concat(route.slice(i, j + 1).reverse(), route.slice(j + 1));
        if (segCost(t, prev, next) < segCost(route, prev, next) - 1e-9) { route.splice(0, route.length); Array.prototype.push.apply(route, t); improved = true; }
      }
    }
    return segCost(route, prev, next) < bestC ? route : best;
  }
  /**
   * 不動的站：第一站（出發點）、固定時間的站、沒有座標的站、最後一站是住宿的。
   * 其他站在「不動的站」之間重新排列，讓直線距離總和最短。
   */
  function optimizeOrder(items) {
    const n = items.length;
    const anchor = items.map(function (p, i) { return i === 0 || bool(p.fixed) || !hasGeo(p) || (i === n - 1 && p.type === '住宿'); });
    const out = items.slice();
    let i = 0;
    while (i < n) {
      if (anchor[i]) { i++; continue; }
      let j = i;
      while (j < n && !anchor[j]) j++;
      const best = bestPerm(items.slice(i, j), out[i - 1] && hasGeo(out[i - 1]) ? out[i - 1] : null, j < n && hasGeo(items[j]) ? items[j] : null);
      best.forEach(function (p, k) { out[i + k] = p; });
      i = j;
    }
    return {
      items: out, before: pathKm(items), after: pathKm(out),
      changed: out.some(function (p, k) { return p !== items[k]; }),
      anchored: items.filter(function (p, i) { return anchor[i]; }), movable: anchor.filter(function (a) { return !a; }).length
    };
  }

  const api = { optimizeOrder, pathKm, hasGeo, MODES, STAY_DEFAULT, TRAVEL_DEFAULT, hm, fmtHM, durText, sortDay, computeDay, km, estimateTravel, weatherText, rulerSteps, toCsv, routePlaces, clockIn, CURRENCIES, TIMEZONES, EXPENSE_CATS, PLAN_TYPES, WEEK, todayIn, parseDate, daysBetween, tripDays, md, money, num, bool, normalize, balances, settle };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TH = api;
})(this);
