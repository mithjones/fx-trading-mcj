/* mcj-review.js — Trading review tab for the MCJ Trading Suite.
   =============================================================
   Blocks 1 and 2 are the MCJ Trading Review dashboard's OWN code, carried
   over unchanged. That is deliberate: these are the calculations Mith has
   been reading all year, and retyping them would risk the figures drifting
   silently. They are asserted against the dashboard's own output in
   tests/review-port.mjs.

   What is new here:
     • block 0 — a `dash` + `d3` shim, so that code runs outside the
       Dashboard artifact type (the Suite loads nothing from a CDN)
     • block 3 — notes saved to the MO Tracker sheet through the Apps
       Script, instead of the artifact's private store
     • block 4 — Suite glue: fetch, mount, controls, tab wiring

   In:  <mo_script_url>?action=review  → tz + Review_Notes
        the Suite's own `data` / `tkData` / `wlData` / `setupDefs` arrays
   Out: POST action=reviewSave, one row at a time.                          */

(function (root) {
'use strict';

/* ======================================================================
   BLOCK 0 — dash + d3 shim
   ====================================================================== */
/* mcj-dash-shim.js — runs the Trading Review dashboard's own code outside the
   Dashboard artifact type.

   The dashboard was written against two things it does not ship:
     • `dash`  — the artifact type's data graph (loader / calc / data / draw /
                 params / onData)
     • `d3`    — v7, of which it uses 15 functions

   Rather than reimplement 70 calculation functions (and risk the figures
   drifting from what Mith has been reading all year), this supplies both so
   the original code runs unchanged. The only thing replaced is where the rows
   come from: TradeZella calls become the pre-synced JSON, and the MO sheet
   becomes the Suite's own local arrays.

   Exposes window.MCJDash = { install, setRows, params, setParams, redraw,
                              data, ready }.                                  */


  /* ── the nine d3 helpers the calculations use ─────────────────────────── */

  function num(v) { var n = +v; return isFinite(n) ? n : null; }

  var mini = {
    sum: function (xs, f) {
      var t = 0;
      (xs || []).forEach(function (x, i) { var v = num(f ? f(x, i) : x); if (v != null) t += v; });
      return t;
    },
    mean: function (xs, f) {
      var vs = [];
      (xs || []).forEach(function (x, i) { var v = num(f ? f(x, i) : x); if (v != null) vs.push(v); });
      return vs.length ? vs.reduce(function (a, b) { return a + b; }, 0) / vs.length : undefined;
    },
    median: function (xs, f) {
      var vs = [];
      (xs || []).forEach(function (x, i) { var v = num(f ? f(x, i) : x); if (v != null) vs.push(v); });
      if (!vs.length) return undefined;
      vs.sort(function (a, b) { return a - b; });
      var m = vs.length >> 1;
      return vs.length % 2 ? vs[m] : (vs[m - 1] + vs[m]) / 2;
    },
    min: function (xs, f) {
      var r;
      (xs || []).forEach(function (x, i) { var v = num(f ? f(x, i) : x); if (v != null && (r === undefined || v < r)) r = v; });
      return r;
    },
    max: function (xs, f) {
      var r;
      (xs || []).forEach(function (x, i) { var v = num(f ? f(x, i) : x); if (v != null && (r === undefined || v > r)) r = v; });
      return r;
    },
    extent: function (xs, f) { return [mini.min(xs, f), mini.max(xs, f)]; },
    group: function (xs, f) {
      var m = new Map();
      (xs || []).forEach(function (x) {
        var k = f(x);
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(x);
      });
      return m;
    },
    /* d3.format for the handful of specifiers this page uses:
       ',', ',.0f', '.2f', '+.2f', '.1f', '.0%' … */
    format: function (spec) {
      var m = /^([+])?(,)?\.?(\d+)?([fp%])?$/.exec(String(spec).replace('.', '.')) ||
              /^([+])?(,)?(?:\.(\d+))?([fp%])?$/.exec(String(spec));
      var plus = spec.indexOf('+') >= 0;
      var comma = spec.indexOf(',') >= 0;
      var pct = spec.indexOf('%') >= 0;
      var dm = /\.(\d+)/.exec(spec);
      var dp = dm ? +dm[1] : (spec.indexOf('f') >= 0 ? 0 : null);
      return function (v) {
        var n = num(v);
        if (n == null) return '';
        if (pct) n *= 100;
        var s = dp == null ? String(n) : Math.abs(n).toFixed(dp);
        if (dp == null) s = String(Math.abs(n));
        if (comma) {
          var parts = s.split('.');
          parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
          s = parts.join('.');
        }
        var sign = n < 0 ? '-' : (plus ? '+' : '');
        return sign + s + (pct ? '%' : '');
      };
    },
    /* d3.utcFormat for the date patterns the page uses. */
    utcFormat: function (spec) {
      var MON = ['January','February','March','April','May','June','July',
                 'August','September','October','November','December'];
      var DAY = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
      return function (d) {
        if (!(d instanceof Date)) d = new Date(d);
        var pad = function (n) { return n < 10 ? '0' + n : String(n); };
        /* d3 supports a '-' flag meaning "no padding" (%-d, %-m, %-H).
           The period dropdown uses %-d, so without this it renders the
           directive literally. */
        return String(spec)
          .replace(/%-d/g, String(d.getUTCDate()))
          .replace(/%-m/g, String(d.getUTCMonth() + 1))
          .replace(/%-H/g, String(d.getUTCHours()))
          .replace(/%-I/g, String(((d.getUTCHours() + 11) % 12) + 1))
          .replace(/%-M/g, String(d.getUTCMinutes()))
          .replace(/%-y/g, String(d.getUTCFullYear() % 100))
          .replace(/%B/g, MON[d.getUTCMonth()])
          .replace(/%b/g, MON[d.getUTCMonth()].slice(0, 3))
          .replace(/%A/g, DAY[d.getUTCDay()])
          .replace(/%a/g, DAY[d.getUTCDay()].slice(0, 3))
          .replace(/%Y/g, d.getUTCFullYear())
          .replace(/%y/g, pad(d.getUTCFullYear() % 100))
          .replace(/%m/g, pad(d.getUTCMonth() + 1))
          .replace(/%d/g, pad(d.getUTCDate()))
          .replace(/%e/g, String(d.getUTCDate()))
          .replace(/%H/g, pad(d.getUTCHours()))
          .replace(/%M/g, pad(d.getUTCMinutes()));
      };
    }
  };

  /* Only barChart touches these, and the Suite redraws its charts in house
     style, so they exist to keep the original file parsing and running. */
  function notDrawn(name) {
    return function () {
      throw new Error('d3.' + name + ' is not available outside the Dashboard type; ' +
                      'charts are redrawn in Suite style');
    };
  }
  ['scaleBand', 'scaleLinear', 'axisBottom', 'axisLeft', 'select', 'pointer']
    .forEach(function (n) { if (!mini[n]) mini[n] = notDrawn(n); });

  /* ── the dash graph ───────────────────────────────────────────────────── */

  function makeDash(opts) {
    opts = opts || {};
    var loaders = {};        // id -> {fn, description}
    var calcs   = {};        // id -> {inputs, fn, title}
    var draws   = {};        // name -> fn(el)
    var rows    = {};        // id -> array (set by setRows)
    var cache   = {};        // calc id -> {value, key}
    var params  = Object.assign({ mode: 'week', period: null, v: 'review' }, opts.params || {});
    var listeners = [];
    var onDataFns = [];

    function dataOf(id) {
      if (Object.prototype.hasOwnProperty.call(rows, id)) {
        var r = rows[id];
        return { status: 'ok', data: r, columns: (r && r.length) ? Object.keys(r[0]) : [], refreshing: false, truncated: false };
      }
      if (calcs[id]) {
        var c = calcs[id];
        var key = JSON.stringify(params) + '|' + c.inputs.join(',');
        if (cache[id] && cache[id].key === key) return cache[id].value;
        var args = c.inputs.map(function (i) {
          var d = dataOf(i);
          return d.status === 'ok' ? d.data : (Object.prototype.hasOwnProperty.call(rows, i) ? rows[i] : []);
        });
        var out;
        try { out = c.fn.apply(null, args); }
        catch (err) {
          var bad = { status: 'error', data: null, message: String(err && err.message || err) };
          cache[id] = { key: key, value: bad };
          return bad;
        }
        var good = { status: 'ok', data: out, columns: [], refreshing: false, truncated: false };
        cache[id] = { key: key, value: good };
        return good;
      }
      if (loaders[id]) return { status: 'loading', data: [], columns: [] };
      return { status: 'missing', data: [], columns: [] };
    }

    var dash = {
      loader: function (id, def) { loaders[id] = def; },
      calc:   function (id, def) { calcs[id] = def; },
      draw:   function (name, fn) { draws[name] = fn; },
      data:   dataOf,
      colors: ['#1a6b48', '#c9a227', '#2b6cb0', '#b7791f', '#718096', '#9b2c2c'],
      params: function () { return Object.assign({}, params); },
      setParams: function (p) {
        Object.assign(params, p || {});
        cache = {};
        dash.redraw();
      },
      resetParams: function () { params = { mode: 'week', period: null, v: 'review' }; cache = {}; dash.redraw(); },
      setLink: function () {},
      refresh: function () {},
      onData: function (fn) { onDataFns.push(fn); },
      /* not part of the real API — the shim's own hooks */
      _loaders: loaders, _calcs: calcs, _draws: draws,
      setRows: function (id, arr) { rows[id] = arr || []; cache = {}; },
      redraw: function () {
        onDataFns.forEach(function (fn) { try { fn(); } catch (e) { listeners.push(e); } });
        Object.keys(draws).forEach(function (name) {
          var els = (root.document ? root.document.querySelectorAll('[data-draw="' + name + '"]') : []);
          Array.prototype.forEach.call(els, function (el) {
            try { draws[name](el); } catch (e) { listeners.push(e); }
          });
        });
      },
      errors: function () { return listeners.slice(); },
      clearErrors: function () { listeners.length = 0; }
    };
    return dash;
  }

  /* ── mapping the synced JSON onto the loaders' own row shapes ─────────── */

  /* The four TradeZella loaders parsed raw TOON text into these shapes. The
     scheduled sync now does that work, so the rows are rebuilt from the JSON
     in exactly the shape the calculations already expect. */
  function rowsFromSync(tz) {
    tz = tz || {};
    var tc = tz.trade_columns || [];
    var ti = {};
    tc.forEach(function (c, i) { ti[c] = i; });
    var TRADE_COLS = ['public_uid', 'symbol', 'side', 'result', 'net_profits',
                      'entry_time', 'exit_time', 'hold_time_seconds',
                      'playbooks', 'realized_rr',
                      /* the MT5 ticket — the join key to the Worker's
                         /executions context. Absent in older sync files,
                         which is why every consumer treats it as optional. */
                      'external_trade_id'];

    var trades = (tz.trades || []).map(function (r) {
      var o = {};
      TRADE_COLS.forEach(function (c) {
        var v = ti[c] === undefined ? '' : r[ti[c]];
        o[c] = v == null ? '' : v;
      });
      return o;
    });

    var dc = tz.tagday_columns || [];
    var di = {};
    dc.forEach(function (c, i) { di[c] = i; });
    var tagdays = (tz.tagdays || []).map(function (r) {
      return {
        tag:    r[di.tag],
        date:   r[di.date],
        trades: r[di.trades],
        wins:   r[di.wins],
        pl:     r[di.pl]
      };
    });

    var tags = (tz.tags || []).map(function (t) {
      return { tag: t.name, category: t.category };
    });

    /* tagcats used to be one row per trade per category. The sync now
       pipe-joins them onto the trade itself, so expand them back out. */
    var tagcats = [];
    (tz.trades || []).forEach(function (r) {
      var uid = r[ti.public_uid];
      var joined = ti.tagged_categories === undefined ? '' : (r[ti.tagged_categories] || '');
      String(joined).split('|').forEach(function (c) {
        if (c) tagcats.push({ public_uid: uid, category: c });
      });
    });

    /* TradeZella's own daily P&L series, added to the sync so the Suite can
       show a figure that ties to what TradeZella reports. It is NOT the sum
       of each trade's net P&L: TradeZella marks positions to market daily,
       so a multi-day trade's profit is spread across the days it was open.
       Absent in sync files written before this was added — hence the []. */
    var daily = (tz.daily_pl || []).map(function (r) {
      return Array.isArray(r)
        ? { date: r[0], pl: +r[1] || 0, trades: +r[2] || 0 }
        : { date: r.date, pl: +r.pl || 0, trades: +r.trades || 0 };
    });

    return { trades: trades, tagdays: tagdays, tags: tags, tagcats: tagcats,
             tzdaily: daily };
  }

  var MCJDash = {
    d3: mini,
    makeDash: makeDash,
    rowsFromSync: rowsFromSync
  };

/* this tab's own dash instance and d3 stand-in */
var dash = MCJDash.makeDash({});
var d3 = MCJDash.d3;

/* ======================================================================
   BLOCK 1 — dashboard helpers (ORIGINAL CODE, unchanged)
   ====================================================================== */

// ---------- shared helpers ----------
window.MCJ = (function () {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  const parse = (s) => new Date(s.slice(0, 10) + 'T00:00:00Z');
  const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
  const weekStart = (s) => { const d = parse(s); return addDays(s, -((d.getUTCDay() + 6) % 7)); };
  const monthEnd = (m) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)); return ymd(d); };
  const range = (mode, p) => mode === 'month' ? { start: p + '-01', end: monthEnd(p) } : { start: p, end: addDays(p, 6) };
  const prevPeriod = (mode, p) => {
    if (mode === 'week') return addDays(p, -7);
    const y = +p.slice(0, 4), m = +p.slice(5, 7);
    return m === 1 ? (y - 1) + '-12' : y + '-' + pad(m - 1);
  };
  const periodOf = (mode, s) => mode === 'month' ? s.slice(0, 7) : weekStart(s);
  const todayMelb = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date());
  const session = (h) => h >= 8 && h < 13 ? 'Asia 8am–1pm' : h >= 13 && h < 16 ? 'Pre-London 1–4pm' : h >= 16 && h < 19 ? 'London 4–7pm' : h >= 19 && h < 21 ? 'London/NY 7–9pm' : h >= 21 ? 'NY 9pm–12am' : 'Late 12–8am';
  const pairName = (s) => s && s.length === 6 ? s.slice(0, 3) + '/' + s.slice(3) : s;
  const trades = (rows) => (rows || []).filter((r) => r.result === 'win' || r.result === 'loss' || r.result === 'be').map((r) => {
    const t = String(r.entry_time || '');
    const rr = r.realized_rr === '' || r.realized_rr == null ? null : +r.realized_rr;
    const x = String(r.exit_time || r.entry_time || '');
    return { uid: r.public_uid, date: x.slice(0, 10), entryDate: t.slice(0, 10), hour: +t.slice(11, 13), pair: r.symbol, side: r.side, win: r.result === 'win', pl: +r.net_profits || 0, rr: isFinite(rr) ? rr : null, hold: +r.hold_time_seconds || 0, strategy: r.playbooks || 'No strategy',
      /* the MT5 ticket, which is how a trade joins to its checklist context.
         Blank on sync files written before external_trade_id was added. */
      ticket: r.external_trade_id || '' };
  });
  const stats = (list) => {
    const n = list.length, w = list.filter((t) => t.win), l = list.filter((t) => !t.win);
    const gw = d3.sum(w, (t) => t.pl), gl = -d3.sum(l, (t) => t.pl);
    const rs = list.filter((t) => t.rr != null);
    return {
      trades: n, wins: w.length, wr: n ? w.length / n : null, pl: d3.sum(list, (t) => t.pl),
      avgWin: w.length ? gw / w.length : null, avgLoss: l.length ? -gl / l.length : null,
      pf: gl > 0 ? gw / gl : null, avgR: rs.length ? d3.mean(rs, (t) => t.rr) : null,
      exp: n ? d3.sum(list, (t) => t.pl) / n : null, runners: list.filter((t) => t.rr != null && t.rr >= 3).length,
      quick: n ? list.filter((t) => t.hold < 4 * 3600).length / n : null,
      best: n ? d3.max(list, (t) => t.pl) : null, worst: n ? d3.min(list, (t) => t.pl) : null,
    };
  };
  const sel = (q) => {
    const p = q || dash.params();
    const mode = p.mode === 'month' ? 'month' : 'week';
    let period = String(p.period || (mode === 'month' ? todayMelb().slice(0, 7) : weekStart(todayMelb())));
    period = mode === 'month' ? period.slice(0, 7) : weekStart(period.length === 7 ? period + '-01' : period);
    return { mode, period, ...range(mode, period) };
  };
  const label = (mode, p) => {
    if (mode === 'month') return d3.utcFormat('%B %Y')(parse(p + '-01'));
    const e = addDays(p, 6), f = d3.utcFormat('%-d %b');
    return f(parse(p)) + ' – ' + f(parse(e)) + ' ' + e.slice(0, 4);
  };
  const keyOf = (mode, p) => (mode === 'month' ? 'm_' : 'w_') + p;
  const sheetRows = (values) => { const v = values || []; const h = v[0] || []; return v.slice(1).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? '']))); };
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const sheetDate = (r) => r.week && DAYS.indexOf(r.day) >= 0 ? addDays(r.week, DAYS.indexOf(r.day)) : null;
  const money = (v) => v == null ? '—' : (v < 0 ? '−A$' : 'A$') + d3.format(',.0f')(Math.abs(v));
  const pct = (v) => v == null ? '—' : d3.format('.0%')(v);
  const keys = (mode) => {
    const today = todayMelb(), out = [];
    if (mode === 'month') { for (let m = 1; m <= +today.slice(5, 7); m++) out.push('2026-' + pad(m)); }
    else { for (let w = weekStart('2026-01-01'); w <= today; w = addDays(w, 7)) out.push(w); }
    return out;
  };
  const CAT_ORDER = ['Trade Entry Mistakes', 'State of Mind / Emotional Factors', 'Trade Exit Mistakes', 'Trading Edge - 4H', 'Trading Edge - 1D', 'Zone Selection', 'Refinements - Direction', 'Refinements - Zone', 'Refinements - Trade Management', 'Optimal Trade Entry Timing', 'Trade Rating'];
  const DEFAULT_PINS = ['2. against trend / market structure (4h)', '2. against trend / market structure (1d)', '1. incorrect market structure read / trend direction', '1. fomo', '2. cut too late - went into profit and then loss'];
  const shortTag = (s) => String(s).replace(/^\d+\.\s*/, '');
  const catRank = (c) => { const i = CAT_ORDER.indexOf(c); return i < 0 ? 99 : i; };
  return { pad, ymd, parse, addDays, weekStart, range, prevPeriod, periodOf, todayMelb, session, pairName, trades, stats, sel, label, keyOf, sheetRows, sheetDate, DAYS, money, pct, keys, CAT_ORDER, DEFAULT_PINS, shortTag, catRank };
})();

// default period: the current Monday–Sunday week in Melbourne
if (!dash.params().period) {
  dash.setParams({ mode: 'week', period: MCJ.weekStart(MCJ.todayMelb()) });
}
window.MCJ.go = (mode, period) => {
  period = String(period || '');
  if (mode === 'month') period = period.slice(0, 7);
  else period = MCJ.weekStart(period.length === 7 ? period + '-01' : period);
  if (!/^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$/.test(period)) return;
  dash.setParams({ mode, period });
};

// ---------- loaders ----------


dash.loader('trades', {
  description: 'Reads TradeZella’s trade list text into rows, fetching every page of 2026.',
  fn: async ({ answer, call, args }) => {
    const csvLine = (line) => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
    const parse = (txt) => {
      const text = typeof txt === 'string' ? txt : JSON.stringify(txt);
      if (/^\s*\{?\s*"?error/i.test(text) && !/trades\[/.test(text)) throw new Error(text.slice(0, 300));
      const lines = text.split('\n');
      const hi = lines.findIndex((l) => /^trades\[\d+\]\{/.test(l.trim()));
      if (hi < 0) return { rows: [], pages: 1 };
      const cols = lines[hi].trim().replace(/^trades\[\d+\]\{/, '').replace(/\}:\s*$/, '').split(',');
      const rows = [];
      for (const l of lines.slice(hi + 1)) {
        if (!l.startsWith('  ')) continue;
        const v = csvLine(l.trim());
        rows.push(Object.fromEntries(cols.map((c, i) => [c, v[i] ?? ''])));
      }
      const m = text.match(/Page\s+(\d+)\s+of\s+(\d+)/);
      return { rows, pages: m ? +m[2] : 1 };
    };
    const first = parse(answer);
    let rows = first.rows;
    for (let p = 2; p <= Math.min(first.pages, 10); p++) {
      const next = parse(await call('list_trades', { ...args, page: p }));
      rows = rows.concat(next.rows);
    }
    const columns = ['public_uid', 'symbol', 'side', 'result', 'net_profits', 'entry_time', 'exit_time', 'hold_time_seconds', 'playbooks', 'realized_rr'];
    return { columns, rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? '']))), truncated: first.pages > 10 };
  },
});

dash.loader('tagdays', {
  description: 'Asks TradeZella for the tag report day by day, one month of 2026 at a time (a month whose answer comes back cut short is split in half until it fits), and returns one row per tag per close day.',
  fn: async ({ answer, call, args }) => {
    const csvLine = (line) => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
    const parse = (a) => {
      const text = typeof a === 'string' ? a : JSON.stringify(a);
      if (/"error"/.test(text) && !/Date,/.test(text)) throw new Error(text.slice(0, 300));
      const rows = []; let tag = null;
      for (let line of text.split('\n')) {
        line = line.trim(); if (!line) continue;
        if (line.startsWith('"') && line.endsWith('"')) line = line.slice(1, -1);
        if (line.startsWith('# tag=')) { tag = line.slice(6); continue; }
        if (line.startsWith('#') || line.startsWith('Date,') || !tag) continue;
        const v = csvLine(line);
        rows.push({ tag, date: v[0], trades: +v[1] || 0, wins: +v[2] || 0, pl: +v[3] || 0 });
      }
      return { rows, cut: /Output truncated/i.test(text) };
    };
    const ymd = (d) => d.toISOString().slice(0, 10);
    const addD = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
    let short = false;
    const run = async (s, e, first) => {
      const a = first ? answer : await call('run_report', { ...args, filters: JSON.stringify({ start_date: s, end_date: e }) });
      const p = parse(a);
      if (!p.cut) return p.rows;
      if (s === e) { short = true; return p.rows; }
      const days = Math.round((new Date(e + 'T00:00:00Z') - new Date(s + 'T00:00:00Z')) / 864e5);
      const mid = addD(s, Math.floor(days / 2));
      const [x, y] = await Promise.all([run(s, mid), run(addD(mid, 1), e)]);
      return x.concat(y);
    };
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date());
    const jobs = [];
    for (let m = 1; m <= 12; m++) {
      const s = '2026-' + String(m).padStart(2, '0') + '-01'; if (s > today) break;
      jobs.push(run(s, ymd(new Date(Date.UTC(2026, m, 0))), m === 1));
    }
    const parts = await Promise.all(jobs);
    return { columns: ['tag', 'date', 'trades', 'wins', 'pl'], rows: parts.flat(), truncated: short };
  },
});

dash.loader('tagcats', {
  description: 'Reads your TradeZella tag categories, then asks for the 2026 trades carrying any tag in each category, and returns one row per trade per category (used to find untagged trades).',
  fn: async ({ answer, call }) => {
    const csvLine = (line) => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
    const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
    const lines = text.split('\n');
    const ci = lines.findIndex((l) => l.trim() === '## Categories'), ti = lines.findIndex((l) => l.trim() === '## Tags');
    if (ci < 0 || ti < 0) throw new Error('Tag list not found in TradeZella’s answer');
    const cats = lines.slice(ci + 2, ti).filter((l) => l.trim()).map((l) => { const v = csvLine(l); return { title: v[1], slug: v[2] }; });
    const tags = lines.slice(ti + 2).filter((l) => l.trim() && !l.startsWith('#')).map((l) => { const v = csvLine(l); return { name: v[1], cat: v[4] }; });
    const uidsOf = (a) => {
      const t = typeof a === 'string' ? a : JSON.stringify(a);
      if (/"error"/.test(t) && !/trades\[/.test(t)) throw new Error(t.slice(0, 300));
      const ls = t.split('\n'); const hi = ls.findIndex((l) => /^trades\[\d+\]\{/.test(l.trim()));
      const uids = hi < 0 ? [] : ls.slice(hi + 1).filter((l) => l.startsWith('  ')).map((l) => csvLine(l.trim())[0]);
      const m = t.match(/Page\s+(\d+)\s+of\s+(\d+)/);
      return { uids, pages: m ? +m[2] : 1 };
    };
    const jobs = cats.map(async (c) => {
      const names = tags.filter((t) => t.cat === c.title).map((t) => t.name);
      if (!names.length) return [];
      const a = { filters: JSON.stringify({ start_date: '2026-01-01', end_date: '2026-12-31', tags: [{ context: c.slug, tags: names }] }), per_page: 100, sort_by: 'open_date', sort_direction: 'asc' };
      const first = uidsOf(await call('list_trades', { ...a, page: 1 }));
      let uids = first.uids;
      for (let p = 2; p <= Math.min(first.pages, 5); p++) uids = uids.concat(uidsOf(await call('list_trades', { ...a, page: p })).uids);
      return uids.map((u) => ({ public_uid: u, category: c.title }));
    });
    return { columns: ['public_uid', 'category'], rows: (await Promise.all(jobs)).flat() };
  },
});

dash.loader('tags', {
  description: 'Reads the tag list section of TradeZella’s tag listing into rows of tag and category.',
  fn: ({ answer }) => {
    const csvLine = (line) => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
    const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
    const lines = text.split('\n'); const i = lines.findIndex((l) => l.trim() === '## Tags');
    if (i < 0) throw new Error('Tag list not found in TradeZella’s answer');
    const rows = [];
    for (const l of lines.slice(i + 2)) { if (!l.trim() || l.startsWith('#')) continue; const v = csvLine(l); rows.push({ tag: v[1], category: v[4] }); }
    return { columns: ['tag', 'category'], rows };
  },
});

const sheetLoader = ({ answer }) => {
  const a = typeof answer === 'string' ? JSON.parse(answer) : answer;
  if (a && a.error) throw new Error(a.error.message || String(a.error));
  const v = (a && a.values) || []; const h = v[0] || [];
  return { columns: h, rows: v.slice(1).filter((r) => r.some((c) => c !== '')).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? '']))) };
};
dash.loader('mo_entries', { description: 'Turns the sheet’s first row into column names.', fn: sheetLoader });
dash.loader('mo_watchlist', { description: 'Turns the sheet’s first row into column names.', fn: sheetLoader });
dash.loader('mo_taken', { description: 'Turns the sheet’s first row into column names.', fn: sheetLoader });
dash.loader('setups', { description: 'Turns the sheet’s first row into column names.', fn: sheetLoader });

// ---------- calculations ----------
dash.calc('periods', {
  inputs: ['trades'], title: 'Every week or month of 2026',
  description: 'Trades from TradeZella grouped by Monday–Sunday week or calendar month (Melbourne close date).',
  fn: (trades) => {
    const { mode } = MCJ.sel(dash.params()); const list = MCJ.trades(trades);
    const today = MCJ.todayMelb(); const keys = [];
    if (mode === 'month') { for (let m = 1; m <= +today.slice(5, 7); m++) keys.push('2026-' + MCJ.pad(m)); }
    else { for (let w = MCJ.weekStart('2026-01-01'); w <= today; w = MCJ.addDays(w, 7)) keys.push(w); }
    return keys.map((k) => { const s = MCJ.stats(list.filter((t) => MCJ.periodOf(mode, t.date) === k)); return { period: k, label: MCJ.label(mode, k), trades: s.trades, wins: s.wins, wr: s.wr, pl: s.pl }; });
  },
});

dash.calc('kpi', {
  inputs: ['trades'], title: 'Headline figures for the selected period',
  description: 'This period, the previous one, and the average of the four before this one.',
  fn: (trades) => {
    const { mode, period } = MCJ.sel(dash.params()); const list = MCJ.trades(trades);
    const of = (p) => MCJ.stats(list.filter((t) => MCJ.periodOf(mode, t.date) === p));
    const prevs = []; let p = period; for (let i = 0; i < 4; i++) { p = MCJ.prevPeriod(mode, p); prevs.push(of(p)); }
    const cur = of(period), prev = prevs[0];
    const avg = (k) => { const v = prevs.map((s) => s[k]).filter((x) => x != null); return v.length ? d3.mean(v) : null; };
    return ['pl', 'trades', 'wr', 'avgWin', 'avgLoss', 'pf', 'avgR', 'exp', 'runners', 'quick', 'best', 'worst']
      .map((k) => ({ metric: k, cur: cur[k], prev: prev[k], avg4: avg(k) }));
  },
});

/* Grade bands are the Suite's own, from the Grade legend on the Legends tab:
   A+ >= 80, A 65-79, B 50-64, No trade < 50. Read off that legend rather
   than guessed, because a band that disagrees with the checklist would make
   this whole section quietly wrong. */
const GRADE_BANDS = [
  { key: 'ap', label: 'A+ (\u2265 80)', min: 80, max: Infinity },
  { key: 'a',  label: 'A (65\u201379)',  min: 65, max: 79.999 },
  { key: 'b',  label: 'B (50\u201364)',  min: 50, max: 64.999 },
  { key: 'no', label: 'No trade (< 50)', min: -Infinity, max: 49.999 }
];
const PREP_BANDS = [
  { label: 'Full checklist', test: (d, m) => m && d >= m },
  { label: 'Most of it',     test: (d, m) => m && d >= m * 0.7 && d < m },
  { label: 'Under 70%',      test: (d, m) => m && d < m * 0.7 }
];

function bullBear(v) {
  const s = String(v || '').toLowerCase();
  if (!s) return null;
  if (s.indexOf('bull') >= 0) return 'bull';
  if (s.indexOf('bear') >= 0) return 'bear';
  if (s.indexOf('neutral') >= 0 || s.indexOf('range') >= 0) return 'neutral';
  return null;
}

function agreeLabel(c) {
  const d = bullBear(c.d1struct), h = bullBear(c.h4struct);
  if (!d || !h) return null;
  if (d === 'neutral' || h === 'neutral') return 'One side neutral';
  return d === h ? 'D1 and H4 agreed' : 'D1 and H4 conflicted';
}

/* One bucket's figures. Kept identical in shape to the KPI rows so the
   tables read the same way as the rest of the page. */
function bucketStats(rows) {
  const n = rows.length;
  const wins = rows.filter((r) => r.win).length;
  const pl = d3.sum(rows, (r) => r.pl);
  const rs = rows.filter((r) => r.rr != null).map((r) => r.rr);
  return {
    trades: n,
    win: n ? wins / n : null,
    pl: pl,
    avgR: rs.length ? d3.mean(rs) : null,
    exp: n ? pl / n : null
  };
}

dash.calc('setupq', {
  inputs: ['trades', 'exec'],
  title: 'Setup quality against outcome',
  description: 'Joins each closed trade in the period to the checklist context captured when it was opened. The join key is the MT5 ticket: TradeZella carries it as external_trade_id, the Worker as ticket.',
  fn: (trades, execRows) => {
    const { start, end } = MCJ.sel(dash.params());
    const byTicket = {};
    (execRows || []).forEach((t) => {
      const k = String(t.ticket || '').trim();
      if (k && t.context && Object.keys(t.context).length) byTicket[k] = t.context;
    });

    const all = MCJ.trades(trades).filter((t) => t.date >= start && t.date <= end);
    const joined = [], missing = [];
    all.forEach((t) => {
      const c = byTicket[String(t.ticket || '').trim()];
      if (c) joined.push(Object.assign({}, t, { ctx: c }));
      else missing.push(t);
    });

    const group = (rows, labelOf) => {
      const out = new Map();
      rows.forEach((r) => {
        const l = labelOf(r);
        if (l == null) return;
        if (!out.has(l)) out.set(l, []);
        out.get(l).push(r);
      });
      return out;
    };
    const toRows = (map, order) => {
      const keys = order ? order.filter((k) => map.has(k)) : [...map.keys()].sort();
      return keys.map((k) => Object.assign({ label: k }, bucketStats(map.get(k))));
    };

    const score = (r) => {
      const v = r.ctx.checklist_score;
      return (v === 0 || v) && isFinite(+v) ? +v : null;
    };

    const gradeRows = toRows(group(joined, (r) => {
      const v = score(r);
      if (v == null) return null;
      const b = GRADE_BANDS.find((g) => v >= g.min && v <= g.max);
      return b ? b.label : null;
    }), GRADE_BANDS.map((g) => g.label));

    const agreeRows = toRows(group(joined, (r) => agreeLabel(r.ctx)),
      ['D1 and H4 agreed', 'D1 and H4 conflicted', 'One side neutral']);

    const prepRows = toRows(group(joined, (r) => {
      const done = +r.ctx.prep_done, max = +r.ctx.prep_max;
      if (!isFinite(done) || !isFinite(max) || !max) return null;
      const b = PREP_BANDS.find((p) => p.test(done, max));
      return b ? b.label : null;
    }), PREP_BANDS.map((p) => p.label));

    const orderRows = toRows(group(joined, (r) => r.ctx.order_type || null));

    return {
      covered: joined.length,
      total: all.length,
      ungraded: missing.length,
      grade: gradeRows,
      agree: agreeRows,
      prep: prepRows,
      order: orderRows,
      rows: joined.map((r) => ({
        uid: r.uid,
        grade: (() => {
          const v = score(r);
          if (v == null) return null;
          const b = GRADE_BANDS.find((g) => v >= g.min && v <= g.max);
          return b ? b.label.split(' ')[0] : null;
        })(),
        d1: r.ctx.d1struct || null,
        h4: r.ctx.h4struct || null,
        prep: (+r.ctx.prep_max) ? (r.ctx.prep_done + '/' + r.ctx.prep_max) : null,
        order: r.ctx.order_type || null
      }))
    };
  }
});

dash.calc('tzpl', {
  inputs: ['tzdaily'], title: 'Net P&L on TradeZella\u2019s basis',
  description: 'TradeZella marks open positions to market each day, so a multi-day trade\u2019s profit is split across the days it was open. Summing its daily series over the period reproduces the figure TradeZella itself reports, which differs from summing each trade\u2019s total into the period it closed.',
  fn: (daily) => {
    const { start, end } = MCJ.sel(dash.params());
    const rows = (daily || []).filter((r) => r.date >= start && r.date <= end);
    if (!rows.length) return null;
    return {
      pl: rows.reduce((s, r) => s + (+r.pl || 0), 0),
      days: rows.length,
      trades: rows.reduce((s, r) => s + (+r.trades || 0), 0)
    };
  }
});

dash.calc('tradelist', {
  inputs: ['trades'], title: 'Every trade in this period',
  description: 'The closed trades counted in this period, newest first. A trade belongs to the period it CLOSED in, which is why one opened late in a month can appear in the next.',
  fn: (trades) => {
    const { start, end } = MCJ.sel(dash.params());
    return MCJ.trades(trades)
      .filter((t) => t.date >= start && t.date <= end)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .map((t) => ({
        date: t.date, opened: t.entryDate, pair: MCJ.pairName(t.pair), side: t.side,
        result: t.win ? 'Win' : 'Loss', pl: t.pl, rr: t.rr,
        strategy: t.strategy, carried: t.entryDate < start
      }));
  }
});

dash.calc('daily', {
  inputs: ['trades'], title: 'P&L inside the selected period',
  description: 'By day for a week, by week for a month.',
  fn: (trades) => {
    const { mode, period, start, end } = MCJ.sel(dash.params()); const list = MCJ.trades(trades).filter((t) => t.date >= start && t.date <= end);
    if (mode === 'week') return MCJ.DAYS.map((d, i) => { const day = MCJ.addDays(period, i); const s = MCJ.stats(list.filter((t) => t.date === day)); return { label: d, date: day, trades: s.trades, pl: s.pl }; });
    const out = []; for (let w = MCJ.weekStart(start); w <= end; w = MCJ.addDays(w, 7)) { const s = MCJ.stats(list.filter((t) => MCJ.weekStart(t.date) === w)); out.push({ label: d3.utcFormat('%-d %b')(MCJ.parse(w)), date: w, trades: s.trades, pl: s.pl }); }
    return out;
  },
});

dash.calc('breakdown', {
  inputs: ['trades'], title: 'Selected period by strategy, session, pair and direction',
  description: 'Session is the Melbourne entry time.',
  fn: (trades) => {
    const { start, end } = MCJ.sel(dash.params()); const list = MCJ.trades(trades).filter((t) => t.date >= start && t.date <= end);
    const dims = { strategy: (t) => t.strategy, session: (t) => MCJ.session(t.hour), pair: (t) => t.pair, side: (t) => t.side === 'long' ? 'Long' : 'Short' };
    const out = [];
    for (const [dim, f] of Object.entries(dims)) for (const [key, g] of d3.group(list, f)) { const s = MCJ.stats(g); out.push({ dim, key, trades: s.trades, wins: s.wins, wr: s.wr, avgR: s.avgR, pl: s.pl }); }
    return out.sort((a, b) => b.trades - a.trades || b.pl - a.pl);
  },
});

dash.calc('tagtable', {
  inputs: ['tagdays', 'tags'], title: 'Tags in the selected period',
  description: 'TradeZella tag counts for this period and the previous one (by close date), grouped by tag category in TradeZella order. Archived tags are left out.',
  fn: (tagdays, tags) => {
    const { mode, period } = MCJ.sel(dash.params()); const prevP = MCJ.prevPeriod(mode, period);
    const sum = (p) => { const m = new Map(); for (const r of tagdays) { if (MCJ.periodOf(mode, r.date) !== p) continue; const o = m.get(r.tag) || { trades: 0, wins: 0, pl: 0 }; o.trades += +r.trades || 0; o.wins += +r.wins || 0; o.pl += +r.pl || 0; m.set(r.tag, o); } return m; };
    const cur = sum(period), prev = sum(prevP);
    const cats = d3.group(tags.filter((t) => !String(t.tag).startsWith('arch')), (t) => t.tag);
    const out = [];
    for (const [tag, o] of cur) for (const c of (cats.get(tag) || [])) {
      const p = prev.get(tag);
      out.push({ cat: c.category, tag, trades: o.trades, wins: o.wins, wr: o.trades ? o.wins / o.trades : null, pl: o.pl, prevTrades: p ? p.trades : 0 });
    }
    return out.sort((a, b) => MCJ.catRank(a.cat) - MCJ.catRank(b.cat) || String(a.tag).localeCompare(String(b.tag), undefined, { numeric: true }));
  },
});

dash.calc('mo', {
  inputs: ['mo_entries', 'mo_watchlist', 'trades'], title: 'Missed opportunities and watchlist vs trades taken',
  description: 'MOs and watchlist rows from the MO Tracker sheet; trades from TradeZella. A trade is planned when its pair was on that day’s watchlist.',
  fn: (entries, watchlist, trades) => {
    const { start, end } = MCJ.sel(dash.params()); const inP = (d) => d && d >= start && d <= end;
    const mos = entries.filter((r) => inP(MCJ.sheetDate(r)));
    const watch = new Set(watchlist.filter((r) => inP(MCJ.sheetDate(r))).map((r) => MCJ.sheetDate(r) + '|' + r.pair));
    const list = MCJ.trades(trades).filter((t) => t.date >= start && t.date <= end);
    const planned = list.filter((t) => watch.has(t.entryDate + '|' + MCJ.pairName(t.pair))), off = list.filter((t) => !watch.has(t.entryDate + '|' + MCJ.pairName(t.pair)));
    const ps = MCJ.stats(planned), os = MCJ.stats(off);
    return [
      { metric: 'mos', value: mos.length },
      { metric: 'perTaken', value: list.length ? mos.length / list.length : null },
      { metric: 'prep', value: mos.length ? mos.filter((r) => watch.has(MCJ.sheetDate(r) + '|' + r.pair)).length / mos.length : null },
      { metric: 'watched', value: watch.size },
      { metric: 'planned', value: ps.trades }, { metric: 'plannedWr', value: ps.wr }, { metric: 'plannedPl', value: ps.pl },
      { metric: 'offplan', value: os.trades }, { metric: 'offplanWr', value: os.wr }, { metric: 'offplanPl', value: os.pl },
    ];
  },
});

dash.calc('mobreak', {
  inputs: ['mo_entries'], title: 'Missed opportunities by session, pair and setup',
  description: 'MO Tracker rows in the selected period.',
  fn: (entries) => {
    const { start, end } = MCJ.sel(dash.params());
    const mos = entries.filter((r) => { const d = MCJ.sheetDate(r); return d && d >= start && d <= end; });
    const out = [];
    for (const [dim, f] of [['session', (r) => r.sessionName || '—'], ['pair', (r) => r.pair || '—'], ['setup', (r) => r.setupCode || '—']])
      for (const [key, g] of d3.group(mos, f)) out.push({ dim, key, count: g.length, share: g.length / mos.length });
    return out.sort((a, b) => b.count - a.count);
  },
});

dash.calc('trendtable', {
  inputs: ['trades', 'mo_entries', 'mo_watchlist', 'tagdays', 'tagcats', 'pins', 'mo_taken'], title: 'Every week or month of 2026, side by side',
  description: 'Week rows are Monday–Sunday (Week 1 starts Mon 29 Dec 2025); month rows are calendar months. Trades from TradeZella by Melbourne close date; pinned tag columns count trades carrying that tag; untagged = trades with no tag in any category; MOs and watchlist from the MO Tracker sheet. 4-period win rate = wins ÷ trades over this row and the 3 before it.',
  fn: (trades, entries, watchlist, tagdays, tagcats, pins, takenRows) => {
    const { mode } = MCJ.sel(dash.params()); const list = MCJ.trades(trades);
    const keys = MCJ.keys(mode);
    const watch = new Set(watchlist.map((r) => MCJ.sheetDate(r) + '|' + r.pair));
    const saved = pins.find((x) => x.id === 'pins'); const P = saved && Array.isArray(saved.tags) ? saved.tags : MCJ.DEFAULT_PINS;
    const tagged = new Set(tagcats.map((r) => r.public_uid));
    const tagCount = new Map(); for (const r of tagdays) { const k = MCJ.periodOf(mode, r.date) + '|' + r.tag; tagCount.set(k, (tagCount.get(k) || 0) + (+r.trades || 0)); }
    let cum = 0; const rows = [];
    keys.forEach((k, i) => {
      const g = list.filter((t) => MCJ.periodOf(mode, t.date) === k); const s = MCJ.stats(g); cum += s.pl;
      const mos = entries.filter((r) => { const d = MCJ.sheetDate(r); return d && MCJ.periodOf(mode, d) === k; });
      const last4 = rows.slice(-3).concat([{ trades: s.trades, wins: s.wins }]);
      const t4 = d3.sum(last4, (r) => r.trades), w4 = d3.sum(last4, (r) => r.wins);
      rows.push({
        period: k, label: mode === 'month' ? d3.utcFormat('%B')(MCJ.parse(k + '-01')) : 'Wk ' + (i + 1) + ' · ' + d3.utcFormat('%-d %b')(MCJ.parse(k)),
        trades: s.trades, wins: s.wins, wr: s.wr, wr4: t4 ? w4 / t4 : null, pl: s.pl, cum, pf: s.pf, avgR: s.avgR, exp: s.exp,
        runners: s.runners, quick: s.quick, mos: mos.length,
        prep: mos.length ? mos.filter((r) => watch.has(MCJ.sheetDate(r) + '|' + r.pair)).length / mos.length : null,
        offplan: g.filter((t) => !watch.has(t.entryDate + '|' + MCJ.pairName(t.pair))).length,
        untagged: g.filter((t) => !tagged.has(t.uid)).length,
        capture: (() => { const tk = takenRows.filter((r) => { const d = MCJ.sheetDate(r); return d && MCJ.periodOf(mode, d) === k; }).length; return mos.length ? tk / (tk + mos.length) : null; })(),
        hes: mos.filter((r) => r.reasonCode === 'HESITATE').length,
        topRm: (Object.entries(mos.reduce((a, r) => { if (r.remedy) a[r.remedy] = (a[r.remedy] || 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1])[0] || ['—'])[0],
        ...Object.fromEntries(P.map((tag, j) => ['pin' + (j + 1), tagCount.get(k + '|' + tag) || 0])),
      });
    });
    return rows;
  },
});

dash.calc('bysetup', {
  inputs: ['mo_entries', 'mo_taken', 'trades', 'setups'], title: 'Missed vs taken, by setup',
  description: 'MOs and trades taken from the MO Tracker sheet, grouped by setup code; TradeZella trades in the period matched to a code through the strategy named on the Setups tab (exact name, else its version number; older 5m versions 3.0 and 4.0 count as 5M, per the Suite spec). STP, LMT and 5M are combined across zone and breakout. Legacy NR, OTHER and trades with no strategy are grouped as Not recorded. Capture % is blank where no MOs were logged.',
  fn: (entries, taken, trades, setups) => {
    const { start, end } = MCJ.sel(dash.params()); const inP = (d) => d && d >= start && d <= end;
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const groupOf = (code) => { code = String(code || ''); if (!code || code === 'OTHER' || /-NR$/.test(code)) return 'NR'; const en = code.split('-')[1]; return ['STP', 'LMT', '5M'].includes(en) ? en : code; };
    const ORDER = ['ZNE-FADE', 'ZNE-15M', 'BRK-FADE', 'BRK-15M', 'STP', 'LMT', '5M', 'NR'];
    const sByCode = new Map(setups.map((s) => [s.code, s]));
    const label = (k) => {
      if (k === 'NR') return 'Not recorded (legacy, OTHER, no strategy)';
      if (k === 'OTHERSTRAT') return 'Other strategies (not in the code list)';
      if (['STP', 'LMT', '5M'].includes(k)) { const s = sByCode.get('ZNE-' + k); return k + ' (zone + breakout) · ' + ((s && s.tzShort) || ''); }
      const s = sByCode.get(k); return k + ' · ' + ((s && s.tzShort) || 'new strategy');
    };
    const byName = new Map(), byVer = new Map();
    for (const s of setups) {
      if (!s.tzStrategy) continue;
      const g = groupOf(s.code); byName.set(norm(s.tzStrategy), g);
      const v = String(s.tzShort || '').match(/(\d+\.\d+)/); if (v) byVer.set(v[1], g);
      if (/limit/i.test(s.tzShort || '')) byVer.set('limit', g);
    }
    const stratGroup = (title) => {
      if (!title) return 'NR';
      if (byName.has(norm(title))) return byName.get(norm(title));
      const v = String(title).match(/\((\d+\.\d+)\)/);
      if (v && byVer.has(v[1])) return byVer.get(v[1]);
      if (v && (v[1] === '3.0' || v[1] === '4.0')) return '5M';
      if (/limit entry/i.test(title)) return byVer.get('limit') || 'LMT';
      return 'OTHERSTRAT';
    };
    const rows = new Map(); const get = (k) => { if (!rows.has(k)) rows.set(k, { key: k, mos: 0, taken: 0, tzTrades: 0, tzWins: 0, pl: 0, reasons: {} }); return rows.get(k); };
    ORDER.forEach(get);
    for (const r of entries) { if (!inP(MCJ.sheetDate(r))) continue; const o = get(groupOf(r.setupCode)); o.mos++; const rs = r.reasonCode || 'blank'; o.reasons[rs] = (o.reasons[rs] || 0) + 1; }
    for (const r of taken) { if (!inP(MCJ.sheetDate(r))) continue; get(groupOf(r.setupCode)).taken++; }
    for (const t of MCJ.trades(trades)) { if (t.date < start || t.date > end) continue; const o = get(stratGroup(t.strategy === 'No strategy' ? '' : t.strategy)); o.tzTrades++; if (t.win) o.tzWins++; o.pl += t.pl; }
    return [...rows.values()].map((o) => ({
      key: o.key, label: label(o.key), mos: o.mos, taken: o.taken,
      capture: o.mos && o.key !== 'NR' ? o.taken / (o.taken + o.mos) : null,
      tzTrades: o.tzTrades, wr: o.tzTrades ? o.tzWins / o.tzTrades : null, pl: o.pl,
      topReason: (Object.entries(o.reasons).sort((a, b) => b[1] - a[1])[0] || ['—'])[0],
    }));
  },
});

dash.calc('remedies', {
  inputs: ['mo_entries'], title: 'Remedies by period',
  description: 'MOs with a remedy, counted for the selected period, the previous one, and averaged over the 4 periods before. VALID-SKIP is listed last.',
  fn: (entries) => {
    const { mode, period } = MCJ.sel(dash.params()); const prevs = []; let p = period; for (let i = 0; i < 4; i++) { p = MCJ.prevPeriod(mode, p); prevs.push(p); }
    const cnt = new Map();
    for (const r of entries) {
      if (!r.remedy) continue; const d = MCJ.sheetDate(r); if (!d) continue; const per = MCJ.periodOf(mode, d);
      const o = cnt.get(r.remedy) || { rm: r.remedy, cur: 0, prev: 0, sum4: 0 };
      if (per === period) o.cur++; if (per === prevs[0]) o.prev++; if (prevs.includes(per)) o.sum4++; cnt.set(r.remedy, o);
    }
    return [...cnt.values()].filter((o) => o.cur || o.sum4).map((o) => ({ rm: o.rm, cur: o.cur, prev: o.prev, avg4: o.sum4 / 4 }))
      .sort((a, b) => (a.rm === 'VALID-SKIP') - (b.rm === 'VALID-SKIP') || b.cur - a.cur || b.avg4 - a.avg4);
  },
});

dash.calc('remkpi', {
  inputs: ['mo_entries'], title: 'Hesitation, pips short and no-retest figures',
  description: 'MOs in the selected period: hesitations and their most common cause, pips short on MISSED-SHORT MOs, NO-RETEST MOs and how many retraced less than half, and how many MOs carry a remedy.',
  fn: (entries) => {
    const { start, end } = MCJ.sel(dash.params());
    const rows = entries.filter((r) => { const d = MCJ.sheetDate(r); return d && d >= start && d <= end; });
    const hes = rows.filter((r) => r.reasonCode === 'HESITATE');
    const cz = {}; hes.forEach((r) => { if (r.hesitationCause) cz[r.hesitationCause] = (cz[r.hesitationCause] || 0) + 1; });
    const top = Object.entries(cz).sort((a, b) => b[1] - a[1])[0];
    const pips = rows.filter((r) => r.reasonCode === 'MISSED-SHORT' && r.pipsShort !== '' && isFinite(+r.pipsShort)).map((r) => +r.pipsShort);
    const nr = rows.filter((r) => r.reasonCode === 'NO-RETEST');
    return [
      { metric: 'hes', value: hes.length }, { metric: 'hesTop', value: top ? top[0] : '—' },
      { metric: 'pipsAvg', value: pips.length ? d3.mean(pips) : null }, { metric: 'pipsMed', value: pips.length ? d3.median(pips) : null },
      { metric: 'noret', value: nr.length }, { metric: 'noretLT50', value: nr.filter((r) => r.retraceDepth === 'LT50').length },
      { metric: 'withRm', value: rows.filter((r) => r.remedy).length }, { metric: 'mos', value: rows.length },
    ];
  },
});

dash.calc('nextsess', {
  inputs: ['mo_entries', 'tagdays'], title: 'Waiting for the next session vs sweep stop-outs',
  description: 'MOs with reason HESITATE and cause NEXT-SESSION, against trades carrying the TradeZella tag "5. stopped out by next-session sweep" (by close date), for the selected period and for 2026.',
  fn: (entries, tagdays) => {
    const { start, end } = MCJ.sel(dash.params()); const y0 = '2026-01-01', y1 = '2026-12-31';
    const inR = (d, a, b) => d && d >= a && d <= b;
    const isW = (r) => r.reasonCode === 'HESITATE' && r.hesitationCause === 'NEXT-SESSION';
    const SWEEP = '5. stopped out by next-session sweep';
    const sw = (a, b) => d3.sum(tagdays.filter((r) => r.tag === SWEEP && inR(r.date, a, b)), (r) => +r.trades || 0);
    return [
      { metric: 'waitedP', value: entries.filter((r) => isW(r) && inR(MCJ.sheetDate(r), start, end)).length },
      { metric: 'sweptP', value: sw(start, end) },
      { metric: 'waitedY', value: entries.filter((r) => isW(r) && inR(MCJ.sheetDate(r), y0, y1)).length },
      { metric: 'sweptY', value: sw(y0, y1) },
    ];
  },
});

dash.calc('tagmatrix', {
  inputs: ['tagdays', 'tags', 'trades', 'tagcats'], title: 'Every tag, week by week (or month by month)',
  description: 'Trades carrying each TradeZella tag in each Monday–Sunday week or calendar month of 2026, by close date, with 2026 totals. "Trades closed" and "Untagged trades" come from the trade list; untagged = a trade with no tag in any category. Archived tags are left out.',
  fn: (tagdays, tags, trades, tagcats) => {
    const { mode } = MCJ.sel(dash.params()); const keys = new Set(MCJ.keys(mode));
    const catOf = d3.group(tags.filter((t) => !String(t.tag).startsWith('arch')), (t) => t.tag);
    const acc = new Map();
    const add = (cat, tag, period, o) => { const k = cat + '|' + tag + '|' + period; const a = acc.get(k) || { cat, tag, period, trades: 0, wins: 0, pl: 0 }; a.trades += o.trades; a.wins += o.wins; a.pl += o.pl; acc.set(k, a); };
    for (const r of tagdays) {
      const p = MCJ.periodOf(mode, r.date); if (!keys.has(p)) continue;
      const o = { trades: +r.trades || 0, wins: +r.wins || 0, pl: +r.pl || 0 };
      for (const c of (catOf.get(r.tag) || [])) { add(c.category, r.tag, p, o); add(c.category, r.tag, 'total', o); }
    }
    const tagged = new Set(tagcats.map((r) => r.public_uid));
    for (const t of MCJ.trades(trades)) {
      const p = MCJ.periodOf(mode, t.date); if (!keys.has(p)) continue;
      const o = { trades: 1, wins: t.win ? 1 : 0, pl: t.pl };
      add('_all', 'Trades closed', p, o); add('_all', 'Trades closed', 'total', o);
      if (!tagged.has(t.uid)) { add('_untagged', 'Untagged trades', p, o); add('_untagged', 'Untagged trades', 'total', o); }
    }
    return [...acc.values()];
  },
});


/* ======================================================================
   BLOCK 2 — dashboard drawings (ORIGINAL CODE, unchanged)
   ====================================================================== */


// ---------- drawings ----------
const fmt = {
  pl: MCJ.money, trades: (v) => v == null ? '—' : d3.format(',')(v), wr: MCJ.pct, avgWin: MCJ.money, avgLoss: MCJ.money,
  pf: (v) => v == null ? '—' : d3.format('.2f')(v), avgR: (v) => v == null ? '—' : d3.format('+.2f')(v) + 'R', exp: MCJ.money,
  runners: (v) => v == null ? '—' : String(v), quick: MCJ.pct, best: MCJ.money, worst: MCJ.money,
};
const KPI = [['pl', 'Net P&L', 1], ['trades', 'Trades', 0], ['wr', 'Win rate', 1], ['avgWin', 'Avg win', 1], ['avgLoss', 'Avg loss', 1], ['pf', 'Profit factor', 1],
  ['avgR', 'Avg realised R', 1], ['exp', 'Expectancy per trade', 1], ['runners', 'Runners ≥3R', 1], ['quick', 'Closed within 4 hours', -1], ['best', 'Best trade', 1], ['worst', 'Worst trade', 1]];
const kpiRow = (k) => { const d = dash.data('kpi'); return d.status === 'ok' ? d.data.find((r) => r.metric === k) : null; };

const txt = (name, k, f) => dash.draw(name, (el) => {
  const r = kpiRow(k); el.textContent = r ? f(r.cur) : '—';
  if (dash.data('kpi').status !== 'loading') el.classList.remove('dash-skeleton');
});
txt('t-pl', 'pl', MCJ.money); txt('t-n', 'trades', fmt.trades); txt('t-wr', 'wr', MCJ.pct);
dash.draw('t-mo', (el) => { const d = dash.data('mo'); const r = d.status === 'ok' ? d.data.find((x) => x.metric === 'mos') : null; el.textContent = r ? String(r.value) : '—'; if (d.status !== 'loading') el.classList.remove('dash-skeleton'); });

dash.draw('period', (sel) => {
  const d = dash.data('periods'); const s = MCJ.sel(dash.params());
  const rows = d.status === 'ok' ? d.data.slice().reverse() : [];
  sel.replaceChildren(...rows.map((r) => new Option(r.label + (r.trades ? ' · ' + r.trades + ' trades' : ''), r.period)));
  if (!rows.some((r) => r.period === s.period)) sel.prepend(new Option(MCJ.label(s.mode, s.period), s.period));
  sel.value = s.period;
  sel.onchange = () => window.MCJnotes.leave(() => MCJ.go(s.mode, sel.value));
});

dash.draw('kpis', (el) => {
  const d = dash.data('kpi');
  if (d.status === 'error') { el.textContent = 'Trades from TradeZella didn’t load.'; return; }
  const cards = KPI.map(([k, label, dir]) => {
    const r = d.status === 'ok' ? d.data.find((x) => x.metric === k) : null;
    const card = document.createElement('div'); card.className = 'rv-kpi';
    const l = document.createElement('div'); l.className = 'l'; l.textContent = label;
    const v = document.createElement('div'); v.className = 'v'; v.textContent = r ? fmt[k](r.cur) : '—';
    v.dataset.source = 'kpi'; v.dataset.field = 'cur'; v.dataset.where = 'metric=' + k;
    const c = document.createElement('div'); c.className = 'c';
    if (r && r.prev != null && r.cur != null && dir) {
      const delta = r.cur - r.prev; const good = delta === 0 ? null : (delta > 0) === (dir > 0);
      const s = document.createElement('span'); s.className = good == null ? '' : good ? 'rv-good' : 'rv-bad';
      s.textContent = (delta > 0 ? '▲ ' : delta < 0 ? '▼ ' : '') + 'prev ';
      const pv = document.createElement('span'); pv.textContent = fmt[k](r.prev); pv.dataset.source = 'kpi'; pv.dataset.field = 'prev'; pv.dataset.where = 'metric=' + k;
      s.append(pv); c.append(s);
    } else if (r) { const pv = document.createElement('span'); pv.textContent = 'prev ' + fmt[k](r.prev); c.append(pv); }
    if (r && r.avg4 != null) { const a = document.createElement('span'); a.textContent = ' · avg '; const av = document.createElement('span'); av.textContent = fmt[k](r.avg4); av.dataset.source = 'kpi'; av.dataset.field = 'avg4'; av.dataset.where = 'metric=' + k; c.append(a, av); }
    card.append(l, v, c); return card;
  });
  el.replaceChildren(...cards);
});

function barChart(el, rows, opts) {
  /* Rewritten for the Suite. The original used d3 scales and axes, which the
     Dashboard artifact type supplies and the Suite does not — the Suite loads
     nothing from a CDN. Same inputs ({key, short, long, pl, trades}), same
     shape of chart: one bar per period, zero line, money ticks. */
  var W = el.clientWidth || 640, H = 220, m = { t: 10, r: 8, b: 26, l: 56 };
  el.replaceChildren();
  if (!rows.length) { el.textContent = 'No trades in this period.'; return; }

  var vals = rows.map(function (r) { return +r.pl || 0; });
  /* A period with no closed trades still has one row per day, all zero. The
     axis would then collapse onto a made-up +/-1 domain and print the same
     tick several times, so say there is nothing instead of drawing a lie. */
  if (!vals.some(function (v) { return v !== 0; })) {
    el.textContent = 'No trades in this period.';
    return;
  }
  var lo = Math.min.apply(null, vals.concat([0]));
  var hi = Math.max.apply(null, vals.concat([0]));
  if (lo === hi) { lo -= 1; hi += 1; }
  /* round the domain outwards to a tidy step, the way d3's .nice() does */
  var span = hi - lo;
  var step = Math.pow(10, Math.floor(Math.log(span / 4) / Math.LN10));
  [1, 2, 2.5, 5, 10].some(function (f) { if (span / (step * f) <= 4.5) { step = step * f; return true; } return false; });
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;

  var innerW = W - m.l - m.r, innerH = H - m.t - m.b;
  var y = function (v) { return m.t + innerH * (hi - v) / (hi - lo); };
  var bw = innerW / rows.length;
  var pad = Math.min(bw * 0.2, 6);

  var NS = 'http://www.w3.org/2000/svg';
  var svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', opts.aria || 'Net P&L');
  svg.setAttribute('class', 'rv-chart');

  var mk = function (tag, attrs, text) {
    var n = document.createElementNS(NS, tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    svg.appendChild(n);
    return n;
  };

  /* horizontal ticks */
  for (var v = lo; v <= hi + 1e-9; v += step) {
    var yy = y(v);
    mk('line', { x1: m.l, x2: W - m.r, y1: yy, y2: yy, class: v === 0 ? 'rv-zero' : 'rv-grid' });
    mk('text', { x: m.l - 6, y: yy + 4, 'text-anchor': 'end', class: 'rv-tick' }, MCJ.money(v));
  }

  /* bars */
  var every = Math.ceil(rows.length / Math.max(1, Math.floor(innerW / 46)));
  rows.forEach(function (r, i) {
    var pl = +r.pl || 0;
    var x0 = m.l + i * bw + pad / 2;
    var top = y(Math.max(0, pl));
    var h = Math.max(1, Math.abs(y(pl) - y(0)));
    var rect = mk('rect', {
      x: x0, y: top, width: Math.max(1, bw - pad), height: h,
      class: pl < 0 ? 'rv-bar neg' : 'rv-bar pos'
    });
    var t = document.createElementNS(NS, 'title');
    t.textContent = (r.long || r.short || r.key) + ' \u00b7 ' + MCJ.money(pl)
                  + (r.trades != null ? ' \u00b7 ' + r.trades + ' trade' + (r.trades === 1 ? '' : 's') : '');
    rect.appendChild(t);
    if (i % every === 0) {
      mk('text', { x: x0 + (bw - pad) / 2, y: H - 8, 'text-anchor': 'middle', class: 'rv-tick' },
         r.short || r.key);
    }
  });

  el.appendChild(svg);
}

dash.draw('daily', (el) => {
  const d = dash.data('daily');
  if (d.status === 'error') { el.textContent = 'Didn’t load.'; return; }
  if (d.status !== 'ok') { el.textContent = '—'; return; }
  barChart(el, d.data.map((r) => ({ key: r.date, short: r.label, long: r.label + ' ' + r.date, pl: r.pl, trades: r.trades })), { aria: 'Net P&L by day or week in the selected period' });
});

dash.draw('trend', (el) => {
  const d = dash.data('periods'); const s = MCJ.sel(dash.params());
  if (d.status === 'error') { el.textContent = 'Didn’t load.'; return; }
  if (d.status !== 'ok') { el.textContent = '—'; return; }
  const f = s.mode === 'month' ? d3.utcFormat('%b') : d3.utcFormat('%-d/%-m');
  barChart(el, d.data.map((r) => ({ key: r.period, short: f(MCJ.parse(s.mode === 'month' ? r.period + '-01' : r.period)), long: r.label, pl: r.pl, trades: r.trades })),
    { aria: 'Net P&L for every period of 2026', hi: s.period, click: (r) => window.MCJnotes.leave(() => MCJ.go(s.mode, r.key)) });
});

const cell = (tr, v, cls) => { const td = document.createElement('td'); td.textContent = v; if (cls) td.className = cls; tr.append(td); };
const emptyRow = (tb, n, msg) => { const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = n; td.className = 'rv-empty'; td.textContent = msg; tr.append(td); tb.replaceChildren(tr); };

dash.draw('tags', (tb) => {
  const d = dash.data('tagtable'); const cat = tb.dataset.cat; const short = tb.dataset.short === '1'; const n = short ? 4 : 5;
  if (d.status === 'error') return emptyRow(tb, n, 'Tags from TradeZella didn’t load.');
  if (d.status !== 'ok') return emptyRow(tb, n, '—');
  const rows = d.data.filter((r) => r.cat === cat);
  if (!rows.length) return emptyRow(tb, n, 'No trades tagged in this category.');
  tb.replaceChildren(...rows.map((r) => {
    const tr = document.createElement('tr'); tr.dataset.key = encodeURIComponent(r.cat) + ',' + encodeURIComponent(r.tag);
    cell(tr, r.tag); cell(tr, String(r.trades)); cell(tr, MCJ.pct(r.wr)); cell(tr, MCJ.money(r.pl), r.pl < 0 ? 'rv-bad' : r.pl > 0 ? 'rv-good' : '');
    if (!short) cell(tr, String(r.prevTrades));
    return tr;
  }));
});

dash.draw('bd', (tb) => {
  const d = dash.data('breakdown'); const dim = tb.dataset.dim;
  if (d.status === 'error') return emptyRow(tb, 5, 'Didn’t load.');
  if (d.status !== 'ok') return emptyRow(tb, 5, '—');
  const rows = d.data.filter((r) => r.dim === dim);
  if (!rows.length) return emptyRow(tb, 5, 'No trades in this period.');
  tb.replaceChildren(...rows.map((r) => {
    const tr = document.createElement('tr'); tr.dataset.key = encodeURIComponent(r.dim) + ',' + encodeURIComponent(r.key);
    cell(tr, r.key); cell(tr, String(r.trades)); cell(tr, MCJ.pct(r.wr)); cell(tr, r.avgR == null ? '—' : d3.format('+.2f')(r.avgR)); cell(tr, MCJ.money(r.pl), r.pl < 0 ? 'rv-bad' : r.pl > 0 ? 'rv-good' : '');
    return tr;
  }));
});

const moFmt = { mos: String, perTaken: (v) => v == null ? '—' : d3.format('.1f')(v), prep: MCJ.pct, watched: String, planned: String, plannedWr: MCJ.pct, plannedPl: MCJ.money, offplan: String, offplanWr: MCJ.pct, offplanPl: MCJ.money };
dash.draw('mo-v', (el) => {
  const d = dash.data('mo'); const k = el.dataset.k;
  if (d.status === 'error') { el.textContent = '!'; return; }
  const r = d.status === 'ok' ? d.data.find((x) => x.metric === k) : null;
  el.textContent = r && r.value != null ? moFmt[k](r.value) : '—';
});

dash.draw('mo-empty', (el) => {
  /* The MO figures come from this browser's own tracker, not the sheet, so
     an empty period looks identical to "nothing loaded". Say which. */
  const d = dash.data('mo');
  const raw = dash.data('mo_entries');
  const n = d.status === 'ok' ? (d.data.find((x) => x.metric === 'mos') || {}).value : null;
  if (d.status !== 'ok') { el.hidden = true; return; }
  if (n) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = (raw.status === 'ok' && raw.data && raw.data.length)
    ? 'No missed opportunities logged in this period. (' + raw.data.length +
      ' logged in other periods.)'
    : 'No missed opportunities logged on this device yet. MOs come from your own MO Tracker, not from TradeZella.';
});

dash.draw('mob', (tb) => {
  const d = dash.data('mobreak'); const dim = tb.dataset.dim;
  if (d.status === 'error') return emptyRow(tb, 3, 'MO Tracker sheet didn’t load.');
  if (d.status !== 'ok') return emptyRow(tb, 3, '—');
  const rows = d.data.filter((r) => r.dim === dim).slice(0, 8);
  if (!rows.length) return emptyRow(tb, 3, 'No MOs logged in this period.');
  tb.replaceChildren(...rows.map((r) => { const tr = document.createElement('tr'); tr.dataset.key = encodeURIComponent(r.dim) + ',' + encodeURIComponent(r.key); cell(tr, r.key); cell(tr, String(r.count)); cell(tr, MCJ.pct(r.share)); return tr; }));
});

dash.draw('trendtbl', (tb) => {
  const d = dash.data('trendtable'); const s = MCJ.sel(dash.params());
  if (d.status === 'error') return emptyRow(tb, 14, 'Trades from TradeZella didn’t load.');
  if (d.status !== 'ok') return emptyRow(tb, 14, '—');
  const num = (v, f) => v == null ? '—' : f(v);
  const r2 = (v) => d3.format('+.2f')(v);
  // arrow: dir 1 = higher is better, -1 = lower is better
  const withArrow = (tr, v, prev, f, dir, cls) => {
    const td = document.createElement('td'); td.textContent = num(v, f); if (cls) td.className = cls;
    if (v != null && prev != null && v !== prev) {
      const a = document.createElement('span'); const up = v > prev; const good = up === (dir > 0);
      a.className = 'ar ' + (good ? 'rv-good' : 'rv-bad'); a.textContent = up ? '▲' : '▼'; td.append(a);
    }
    tr.append(td);
  };
  let prev = null;
  tb.replaceChildren(...d.data.map((r) => {
    const tr = document.createElement('tr'); tr.dataset.key = encodeURIComponent(r.period);
    tr.className = (r.period === s.period ? 'rv-cur ' : '') + (r.trades ? '' : 'rv-none');
    const p = prev && prev.trades ? prev : null; const has = r.trades > 0;
    cell(tr, r.label); cell(tr, String(r.trades));
    withArrow(tr, has ? r.wr : null, p && p.wr, MCJ.pct, 1);
    withArrow(tr, r.wr4, prev && prev.wr4, MCJ.pct, 1);
    cell(tr, has ? MCJ.money(r.pl) : '—', r.pl < 0 ? 'rv-bad' : r.pl > 0 ? 'rv-good' : '');
    cell(tr, MCJ.money(r.cum), r.cum < 0 ? 'rv-bad' : 'rv-good');
    withArrow(tr, has ? r.pf : null, p && p.pf, (v) => d3.format('.2f')(v), 1);
    withArrow(tr, has ? r.avgR : null, p && p.avgR, r2, 1);
    withArrow(tr, has ? r.exp : null, p && p.exp, MCJ.money, 1);
    cell(tr, has ? String(r.runners) : '—');
    withArrow(tr, has ? r.quick : null, p && p.quick, MCJ.pct, -1);
    cell(tr, String(r.mos));
    withArrow(tr, r.capture, prev && prev.capture, MCJ.pct, 1);
    cell(tr, r.mos ? String(r.hes) : '—');
    cell(tr, r.topRm || '—');
    withArrow(tr, r.prep, prev && prev.prep, MCJ.pct, 1);
    cell(tr, has ? String(r.offplan) : '—');
    const pc = (v, warn) => { const td = document.createElement('td'); td.className = 'rv-pinc' + (warn && v > 0 ? ' rv-bad' : ''); td.textContent = v ? String(v) : (has ? '0' : '—'); tr.append(td); };
    pc(r.untagged, true);
    for (let j = 1; r['pin' + j] !== undefined; j++) pc(r['pin' + j], false);
    tr.onclick = () => window.MCJnotes.leave(() => { MCJ.go(s.mode, r.period); if (window.MCJtab) window.MCJtab('review'); });
    prev = r; return tr;
  }));
});

const pinList = () => { const pd = dash.data('pins'); const saved = pd.status === 'ok' ? pd.data.find((x) => x.id === 'pins') : null; return saved && Array.isArray(saved.tags) ? saved.tags : MCJ.DEFAULT_PINS; };
const tagSort = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

/* One bucket table. Shared by all four cuts so they cannot drift apart. */
function setupqTable(rows, firstHeading) {
  const tbl = document.createElement('table');
  tbl.className = 'rv-t';
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  [firstHeading, 'Trades', 'Win %', 'Net P&L', 'Avg R', 'Expectancy'].forEach((h) => {
    const th = document.createElement('th'); th.textContent = h; htr.append(th);
  });
  thead.append(htr);
  const tb = document.createElement('tbody');
  rows.forEach((r) => {
    const tr = document.createElement('tr');
    const cells = [
      r.label,
      String(r.trades),
      r.win == null ? '\u2014' : Math.round(r.win * 100) + '%',
      MCJ.money(r.pl),
      r.avgR == null ? '\u2014' : (r.avgR > 0 ? '+' : '') + r.avgR.toFixed(2),
      r.exp == null ? '\u2014' : MCJ.money(r.exp)
    ];
    cells.forEach((v, i) => {
      const td = document.createElement('td');
      td.textContent = v;
      if (i === 3 || i === 5) td.className = r.pl < 0 ? 'rv-bad' : 'rv-good';
      tr.append(td);
    });
    /* A bucket of one or two trades is not evidence. Say so on the row
       rather than letting it read like a finding. */
    if (r.trades < 3) tr.title = 'Only ' + r.trades + ' trade' + (r.trades === 1 ? '' : 's') +
      ' \u2014 too few to read anything into';
    tb.append(tr);
  });
  tbl.append(thead, tb);
  return tbl;
}

dash.draw('setupq', (el) => {
  const d = dash.data('setupq');
  el.replaceChildren();
  if (d.status !== 'ok' || !d.data) { el.textContent = '\u2014'; return; }
  const s = d.data;

  const cov = document.createElement('p');
  cov.className = 'rv-cov';
  if (!s.total) {
    cov.textContent = 'No trades closed in this period.';
    el.append(cov);
    return;
  }
  if (!s.covered) {
    cov.textContent = 'None of this period\u2019s ' + s.total + ' trades has checklist context. ' +
      'Context is captured when a trade is opened from the checklist, and is stored ' +
      'against its MT5 ticket \u2014 trades opened another way have none.';
    el.append(cov);
    return;
  }
  cov.innerHTML = '';
  cov.append(document.createTextNode('Context captured for '));
  const b = document.createElement('b');
  b.textContent = s.covered + ' of ' + s.total;
  cov.append(b, document.createTextNode(
    ' closed trades this period. The ' + s.ungraded + ' without are left out of every table below.'));
  el.append(cov);

  const grid = document.createElement('div');
  grid.className = 'rv-sq-grid';
  [['By grade', 'Your own grade at entry. A+ \u2265 80, A 65\u201379, B 50\u201364.', s.grade, 'Grade'],
   ['By D1 / H4 agreement', 'Structure at entry, from the checklist.', s.agree, 'At entry'],
   ['By prep score', 'How much of the checklist was finished.', s.prep, 'Prep'],
   ['By order type', 'How the entry was placed.', s.order, 'Order type']
  ].forEach(([title, sub, rows, head]) => {
    if (!rows || !rows.length) return;
    const box = document.createElement('div');
    const h = document.createElement('h3'); h.textContent = title;
    const p = document.createElement('p'); p.className = 'rv-sq-sub'; p.textContent = sub;
    const wrap = document.createElement('div'); wrap.className = 'rv-tw';
    wrap.append(setupqTable(rows, head));
    box.append(h, p, wrap);
    grid.append(box);
  });
  el.append(grid);
});

dash.draw('tzpl', (el) => {
  const d = dash.data('tzpl');
  if (d.status !== 'ok' || !d.data) { el.hidden = true; return; }
  const kd = dash.data('kpi');
  const own = kd.status === 'ok' ? (kd.data.find((x) => x.metric === 'pl') || {}).cur : null;
  el.hidden = false;
  const same = own != null && Math.abs(own - d.data.pl) < 0.005;
  el.textContent = same
    ? 'TradeZella reports the same figure for this period.'
    : 'TradeZella reports ' + MCJ.money(d.data.pl) + ' for this period. It marks open '
      + 'positions to market daily, so a multi-day trade is split across the days it was '
      + 'open; the figure above gives each trade\u2019s whole result to the period it closed in.';
  el.className = same ? 'rv-why' : 'rv-why rv-tzpl';
});

dash.draw('tradelist', (el) => {
  const d = dash.data('tradelist');
  if (d.status !== 'ok') { el.textContent = '\u2014'; return; }
  const rows = d.data || [];
  el.replaceChildren();
  if (!rows.length) { el.textContent = 'No trades closed in this period.'; return; }
  const tbl = document.createElement('table');
  tbl.className = 'rv-t';
  /* Setup columns come from the same join the section above uses, so a row
     either has all of them or none. */
  const sq = dash.data('setupq');
  const ctxBy = {};
  if (sq.status === 'ok' && sq.data) (sq.data.rows || []).forEach((r) => { ctxBy[r.uid] = r; });
  const anyCtx = Object.keys(ctxBy).length > 0;
  const head = ['Closed', 'Opened', 'Pair', 'Side']
    .concat(anyCtx ? ['Grade', 'D1 / H4', 'Prep', 'Order type'] : [])
    .concat(['Result', 'Net P&L', 'R', 'Strategy']);
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  head.forEach((h) => { const th = document.createElement('th'); th.textContent = h; htr.append(th); });
  thead.append(htr);
  const tb = document.createElement('tbody');
  rows.forEach((r) => {
    const tr = document.createElement('tr');
    const c = ctxBy[r.uid];
    const dash2 = '\u2014';
    const cells = [r.date, r.opened, r.pair, r.side === 'long' ? 'Long' : 'Short']
      .concat(anyCtx ? [
        (c && c.grade) || dash2,
        c && (c.d1 || c.h4) ? ((c.d1 || '?') + ' / ' + (c.h4 || '?')) : dash2,
        (c && c.prep) || dash2,
        (c && c.order) || dash2
      ] : [])
      .concat([
        r.result,
        MCJ.money(r.pl),
        r.rr == null ? dash2 : (r.rr > 0 ? '+' : '') + r.rr.toFixed(2) + 'R',
        r.strategy || dash2
      ]);
    const plAt = cells.length - 3, resAt = cells.length - 4;
    cells.forEach((v, i) => {
      const td = document.createElement('td');
      td.textContent = v;
      if (i === plAt) td.className = r.pl < 0 ? 'rv-bad' : 'rv-good';
      if (i === resAt) td.className = r.result === 'Win' ? 'rv-good' : 'rv-bad';
      tr.append(td);
    });
    if (anyCtx && !c) tr.classList.add('rv-none');
    /* A trade opened before this period started: the reason a month can show
       one fewer trade than a date filter on the broker side. */
    if (r.carried) tr.title = 'Opened ' + r.opened + ', before this period';
    tb.append(tr);
  });
  tbl.append(thead, tb);
  el.append(tbl);
});

dash.draw('trendhead', (thead) => {
  const P = pinList();
  const base = [['label', 'Period'], ['trades', 'Trades'], ['wr', 'Win %'], ['wr4', '4-period win %'], ['pl', 'Net P&L'], ['cum', 'Cumulative'], ['pf', 'Profit factor'], ['avgR', 'Avg R'], ['exp', 'Expectancy'], ['runners', 'Runners ≥3R'], ['quick', 'Closed <4h'], ['mos', 'MOs'], ['capture', 'Capture %'], ['hes', 'Hesitations'], ['topRm', 'Top remedy'], ['prep', 'Prep rate'], ['offplan', 'Off-plan trades'], ['untagged', 'Untagged']];
  const tr = document.createElement('tr');
  for (const [f, l] of base) { const th = document.createElement('th'); th.dataset.field = f; th.textContent = l; if (f === 'untagged') th.className = 'rv-pin'; tr.append(th); }
  P.forEach((tag, j) => { const th = document.createElement('th'); th.dataset.field = 'pin' + (j + 1); th.className = 'rv-pin'; th.textContent = MCJ.shortTag(tag); th.title = tag; tr.append(th); });
  thead.replaceChildren(tr);
});

window.MCJpins = {
  async toggle(tag, cur) {
    const next = cur.includes(tag) ? cur.filter((t) => t !== tag) : cur.concat([tag]).slice(0, 8);
    let ok = true;
    try { const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]); await user.id(); await db.doc('data/review/settings/pins').set({ tags: next }); } catch (e) { ok = false; }
    document.querySelectorAll('#pin-msg').forEach((p) => { p.hidden = ok; });
  },
};

dash.draw('tagmatrix', (el) => {
  const d = dash.data('tagmatrix'), s = MCJ.sel(dash.params());
  if (d.status === 'error') { el.textContent = 'Tags from TradeZella didn’t load. ' + (d.message || ''); return; }
  if (d.status !== 'ok') { el.textContent = '—'; return; }
  const keys = MCJ.keys(s.mode), P = pinList();
  const by = new Map(d.data.map((r) => [r.cat + '|' + r.tag + '|' + r.period, r]));
  const rowsOf = d3.group(d.data, (r) => r.cat, (r) => r.tag);
  const table = document.createElement('table');
  const head = document.createElement('tr');
  const h0 = document.createElement('th'); h0.textContent = 'Tag'; head.append(h0);
  keys.forEach((k, i) => {
    const th = document.createElement('th'); if (k === s.period) th.className = 'cur';
    if (s.mode === 'month') th.textContent = d3.utcFormat('%b')(MCJ.parse(k + '-01'));
    else { th.append('Wk ' + (i + 1)); th.append(document.createElement('br')); th.append(d3.utcFormat('%-d %b')(MCJ.parse(k))); }
    th.title = MCJ.label(s.mode, k); th.onclick = () => window.MCJnotes.leave(() => MCJ.go(s.mode, k)); head.append(th);
  });
  for (const l of ['2026 trades', 'Win %', 'Net P&L']) { const th = document.createElement('th'); th.className = 'tot'; th.textContent = l; th.style.cursor = 'default'; head.append(th); }
  const thead = document.createElement('thead'); thead.append(head); table.append(thead);
  const tb = document.createElement('tbody');
  const cellFor = (r, k) => {
    const td = document.createElement('td'); if (k === s.period) td.className = 'cur';
    if (r && (r.trades || r.pl)) {
      const sp = document.createElement('span'); sp.className = 'c ' + (r.pl > 0 ? 'cg' : r.pl < 0 ? 'cr' : 'cn'); sp.textContent = r.trades ? String(r.trades) : '·';
      td.title = MCJ.label(s.mode, k) + ': ' + r.trades + ' trades · ' + (r.trades ? MCJ.pct(r.wins / r.trades) + ' win' : 'no closes') + ' · ' + MCJ.money(r.pl);
      td.append(sp);
    }
    return td;
  };
  const addRow = (cat, tag, label, cls, star) => {
    const tr = document.createElement('tr'); if (cls) tr.className = cls;
    const first = document.createElement('td'); first.title = tag;
    if (star) { const on = P.includes(tag); const b = document.createElement('button'); b.type = 'button'; b.className = 'rv-star'; b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', (on ? 'Unpin ' : 'Pin ') + tag); b.textContent = on ? '★' : '☆'; b.onclick = () => window.MCJpins.toggle(tag, P); first.append(b); }
    first.append(label); tr.append(first);
    for (const k of keys) tr.append(cellFor(by.get(cat + '|' + tag + '|' + k), k));
    const t = by.get(cat + '|' + tag + '|total') || { trades: 0, wins: 0, pl: 0 };
    const a = document.createElement('td'); a.className = 'tot'; a.textContent = String(t.trades); tr.append(a);
    const w = document.createElement('td'); w.textContent = t.trades ? MCJ.pct(t.wins / t.trades) : '—'; tr.append(w);
    const p = document.createElement('td'); p.textContent = MCJ.money(t.pl); p.className = t.pl < 0 ? 'rv-bad' : t.pl > 0 ? 'rv-good' : ''; tr.append(p);
    tb.append(tr);
  };
  addRow('_all', 'Trades closed', 'Trades closed', 'sum', false);
  addRow('_untagged', 'Untagged trades', 'Untagged trades', 'sum', false);
  const cats = [...rowsOf.keys()].filter((c) => !c.startsWith('_')).sort((a, b) => MCJ.catRank(a) - MCJ.catRank(b) || a.localeCompare(b));
  for (const cat of cats) {
    const ctr = document.createElement('tr'); ctr.className = 'cat'; const ctd = document.createElement('td'); ctd.colSpan = keys.length + 4; ctd.textContent = cat; ctr.append(ctd); tb.append(ctr);
    for (const tag of [...rowsOf.get(cat).keys()].sort(tagSort)) addRow(cat, tag, MCJ.shortTag(tag), '', true);
  }
  table.append(tb); el.replaceChildren(table);
  const cur = table.querySelector('th.cur');
  el.scrollLeft = cur ? Math.max(0, cur.offsetLeft - el.clientWidth / 2) : el.scrollWidth;
});

dash.draw('bysetup', (tb) => {
  const d = dash.data('bysetup');
  if (d.status === 'error') return emptyRow(tb, 8, 'Didn’t load.');
  if (d.status !== 'ok') return emptyRow(tb, 8, '—');
  const main = ['ZNE-FADE', 'ZNE-15M', 'BRK-FADE', 'BRK-15M'];
  const rows = d.data.filter((r) => main.includes(r.key) || r.mos || r.taken || r.tzTrades);
  tb.replaceChildren(...rows.map((r) => {
    const tr = document.createElement('tr'); tr.dataset.key = encodeURIComponent(r.key);
    if (r.key === 'NR' || r.key === 'OTHERSTRAT') tr.style.color = 'var(--color-fg-muted)';
    cell(tr, r.label); cell(tr, String(r.mos)); cell(tr, String(r.taken));
    cell(tr, r.capture == null ? '—' : MCJ.pct(r.capture));
    cell(tr, String(r.tzTrades)); cell(tr, MCJ.pct(r.wr));
    cell(tr, r.tzTrades ? MCJ.money(r.pl) : '—', r.pl < 0 ? 'rv-bad' : r.pl > 0 ? 'rv-good' : '');
    cell(tr, r.topReason);
    return tr;
  }));
});

dash.draw('remedies', (tb) => {
  const d = dash.data('remedies');
  if (d.status === 'error') return emptyRow(tb, 4, 'Didn’t load.');
  if (d.status !== 'ok') return emptyRow(tb, 4, '—');
  if (!d.data.length) return emptyRow(tb, 4, 'No MOs with a remedy in this period or the 4 before it yet.');
  tb.replaceChildren(...d.data.map((r) => {
    const tr = document.createElement('tr'); tr.dataset.key = encodeURIComponent(r.rm);
    cell(tr, r.rm === 'VALID-SKIP' ? 'VALID-SKIP (not a miss)' : r.rm); cell(tr, String(r.cur)); cell(tr, String(r.prev)); cell(tr, d3.format('.1f')(r.avg4));
    return tr;
  }));
});

dash.draw('kv', (el) => {
  const d = dash.data(el.dataset.source); const k = String(el.dataset.where || '').split('=')[1];
  if (d.status === 'error') { el.textContent = '!'; return; }
  const r = d.status === 'ok' ? d.data.find((x) => x.metric === k) : null;
  el.textContent = !r || r.value == null ? '—' : el.dataset.fmt === 'pips' ? d3.format('.1f')(r.value) : String(r.value);
});

dash.draw('tzsent', (el) => {
  const d = dash.data('reviews'); const s = MCJ.sel(dash.params()); const key = MCJ.keyOf(s.mode, s.period);
  const r = d.status === 'ok' ? d.data.find((x) => x.id === key) : null;
  el.replaceChildren();
  if (!r || !r.tzSentAt) { delete el.dataset.where; delete el.dataset.field; el.textContent = d.status === 'ok' ? 'Not sent to TradeZella yet' : ''; return; }
  el.dataset.where = 'id=' + key; el.dataset.field = 'tzSentAt';
  const when = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(r.tzSentAt));
  const a = document.createElement('span'); a.className = 'ok'; a.textContent = '✓ Sent to TradeZella · ' + when; el.append(a);
  if (r.savedAt && r.savedAt > r.tzSentAt) { const c = document.createElement('span'); c.className = 'chg'; c.textContent = ' · changed since last send'; el.append(c); }
});

dash.draw('prevgoals', (el) => {
  const d = dash.data('reviews'); const s = MCJ.sel(dash.params());
  const key = MCJ.keyOf(s.mode, MCJ.prevPeriod(s.mode, s.period));
  if (d.status !== 'ok') { el.textContent = '—'; return; }
  const r = d.data.find((x) => x.id === key);
  if (r) { el.dataset.source = 'reviews'; el.dataset.where = 'id=' + key; el.dataset.field = 'goals'; }
  else { delete el.dataset.source; delete el.dataset.where; delete el.dataset.field; }
  el.textContent = r && r.goals ? r.goals : 'No goals were saved for the previous period.';
});


/* ======================================================================
   BLOCK 3 — notes, saved to the MO Tracker sheet
   ----------------------------------------------------------------------
   The dashboard kept comments in the artifact's own private store via
   claude.use('db'). In the Suite they live in the Review_Notes tab, written
   one row at a time through the Apps Script, so the scheduled sync can pick
   queued rows up and push them to TradeZella.
   ====================================================================== */

var RV_SAVE_URL = null;          // set by the glue from mo_script_url

window.MCJnotes = (function () {
  var loadedKey = null, dirty = false, saving = false;

  var fields = function () {
    return [].slice.call(document.querySelectorAll('#panel-review textarea[data-note]'));
  };
  var show = function (msg) {
    [].forEach.call(document.querySelectorAll('#panel-review [data-msg]'), function (s) {
      s.hidden = s.dataset.msg !== msg;
    });
  };
  var tzShow = function (m) {
    [].forEach.call(document.querySelectorAll('#panel-review [data-tzmsg]'), function (x) {
      x.hidden = x.dataset.tzmsg !== m;
    });
  };
  var curKey = function () {
    var s = MCJ.sel(dash.params());
    return MCJ.keyOf(s.mode, s.period);
  };
  var rowFor = function (key) {
    var d = dash.data('reviews');
    if (d.status !== 'ok' || !d.data) return null;
    for (var i = 0; i < d.data.length; i++) if (d.data[i].id === key) return d.data[i];
    return null;
  };

  /* Fill the boxes for the selected period. Never clobber what the user is
     typing: if the period hasn't changed, leave the text alone. */
  function fill(force) {
    var key = curKey();
    if (!force && key === loadedKey) return;
    var rec = rowFor(key) || {};
    fields().forEach(function (t) {
      t.value = rec[t.dataset.note] == null ? '' : String(rec[t.dataset.note]);
    });
    loadedKey = key;
    dirty = false;
    show(rec.saved_at ? 'saved' : null);
    paintSendState(rec);
  }

  /* The five states from the spec's save/send table. */
  function paintSendState(rec) {
    rec = rec || rowFor(curKey()) || {};
    var saved = rec.saved_at || '';
    var req   = rec.tz_send_requested_at || '';
    var sent  = rec.tz_sent_at || '';
    var chip  = document.getElementById('rv-sendstate');
    if (!chip) return;
    var text, tone;
    if (dirty)                               { text = 'Unsaved changes'; tone = 'amber'; }
    else if (!req && !sent)                  { text = 'Not sent to TradeZella yet'; tone = 'grey'; }
    else if (req && (!sent || sent < req))   { text = 'Queued for TradeZella, sends on next sync'; tone = 'amber'; }
    else if (sent && saved && saved > sent)  { text = 'Changed since last send'; tone = 'amber'; }
    else if (sent)                           { text = '\u2713 Sent to TradeZella \u00b7 ' + sent.slice(0, 10); tone = 'green'; }
    else                                     { text = 'Not sent to TradeZella yet'; tone = 'grey'; }
    chip.textContent = text;
    chip.className = 'rv-chip ' + tone;
  }

  function collect() {
    var out = {};
    fields().forEach(function (t) { out[t.dataset.note] = t.value; });
    return out;
  }

  function anyText(f) {
    for (var k in f) if (f[k] && String(f[k]).trim()) return true;
    return false;
  }

  function post(payload) {
    if (!RV_SAVE_URL) return Promise.reject(new Error('No Google Sheets URL set'));
    /* Same no-cors pattern as syncToSheet: the write is confirmed by the
       GET that follows, not by this response. */
    return fetch(RV_SAVE_URL, {
      method: 'POST', mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
  }

  function save(extra) {
    if (saving) return Promise.resolve(false);
    saving = true;
    var s = MCJ.sel(dash.params());
    var key = curKey();
    var payload = {
      action: 'reviewSave', key: key, mode: s.mode, period: s.period,
      fields: collect()
    };
    if (extra && extra.requestSend) payload.requestSend = true;
    show('saving');
    return post(payload)
      .then(function () { return MCJReview.reload(); })
      .then(function () {
        dirty = false; saving = false;
        loadedKey = null; fill(true);
        show('saved');
        return true;
      })
      .catch(function () { saving = false; show('failed'); return false; });
  }

  /* Leaving the period with unsaved text: save first, then move. */
  function leave(next) {
    if (!dirty) { next(); return; }
    save().then(function () { next(); });
  }

  function send() {
    var f = collect();
    if (!anyText(f)) { tzShow('empty'); return Promise.resolve(false); }
    tzShow('sending');
    return save({ requestSend: true }).then(function (okSaved) {
      tzShow(okSaved ? null : 'failed');
      paintSendState();
      return okSaved;
    });
  }

  function markDirty() {
    dirty = true;
    show('dirty');
    paintSendState();
  }

  return { fill: fill, save: save, leave: leave, send: send,
           markDirty: markDirty, paintSendState: paintSendState,
           isDirty: function () { return dirty; },
           _setUrl: function (u) { RV_SAVE_URL = u; } };
})();

/* Review / Trend / Tags. Same rule as the dashboard: Review shows every
   .rv-sec except the two that belong to the other tabs, plus the save bar;
   Trend and Tags each show only their own section. #review is the wrapper
   around all of them, not a section, so it is never hidden. */
window.MCJtab = function (name) {
  var host = document.getElementById('panel-review');
  if (!host) return;
  [].forEach.call(host.querySelectorAll('[data-tab]'), function (b) {
    b.setAttribute('aria-selected', String(b.dataset.tab === name));
  });
  var own = { trend: 'trend', tags: 'tags-tab' };
  [].forEach.call(host.querySelectorAll('#review > .rv-sec, #save-bar'), function (sec) {
    sec.hidden = name === 'review'
      ? (sec.id === 'trend' || sec.id === 'tags-tab')
      : sec.id !== own[name];
  });
  if (dash.params().v !== name) dash.setParams({ v: name });
};

/* Block 2 defines its own MCJpins that writes through claude.use('db') —
   the artifact's private store, which does not exist in the Suite. This
   replaces it (it must come after block 2, not before) so pinning a tag
   saves to the _settings row of Review_Notes, which the Apps Script and
   the Trend table already understand. */
window.MCJpins = {
  toggle: function (tag, cur) {
    cur = cur || [];
    var next = cur.indexOf(tag) >= 0
      ? cur.filter(function (t) { return t !== tag; })
      : cur.concat([tag]).slice(0, 8);
    return (RV_SAVE_URL
      ? fetch(RV_SAVE_URL, {
          method: 'POST', mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'reviewSave', key: '_settings', pins: next })
        })
      : Promise.reject(new Error('no url')))
      .then(function () { return MCJReview.reload(); })
      .then(function () {
        [].forEach.call(document.querySelectorAll('#pin-msg'), function (p) { p.hidden = true; });
        return true;
      })
      .catch(function () {
        [].forEach.call(document.querySelectorAll('#pin-msg'), function (p) { p.hidden = false; });
        return false;
      });
  }
};

/* ======================================================================
   BLOCK 4 — Suite glue
   ====================================================================== */

var RV_MARKUP = "<div class=\"rv\" id=\"review\">\n  <header id=\"top\">\n    <h1 class=\"rv-title\">MCJ Trading Review</h1>\n    <p class=\"rv-take\">Net P&amp;L <b data-draw=\"t-pl\" data-source=\"kpi\" data-field=\"cur\" data-where=\"metric=pl\" class=\"dash-skeleton\">\u2014</b> from <b data-draw=\"t-n\" data-source=\"kpi\" data-field=\"cur\" data-where=\"metric=trades\" class=\"dash-skeleton\">\u2014</b> trades, win rate <b data-draw=\"t-wr\" data-source=\"kpi\" data-field=\"cur\" data-where=\"metric=wr\" class=\"dash-skeleton\">\u2014</b>, and <b data-draw=\"t-mo\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=mos\" class=\"dash-skeleton\">\u2014</b> missed opportunities logged.</p>\n  </header>\n\n  <div class=\"rv-tabrow\">\n  <div class=\"rv-tabs\" role=\"tablist\" id=\"tabs\">\n    <button type=\"button\" role=\"tab\" data-tab=\"review\" aria-selected=\"true\">Review</button>\n    <button type=\"button\" role=\"tab\" data-tab=\"trend\" aria-selected=\"false\">Trend</button>\n    <button type=\"button\" role=\"tab\" data-tab=\"tags\" aria-selected=\"false\">Tags</button>\n  </div>\n  <span class=\"rv-chip grey\" id=\"rv-sync\">Loading\u2026</span>\n</div>\n\n  <div class=\"rv-bar\" id=\"period-bar\">\n    <div class=\"rv-seg\" role=\"group\" aria-label=\"View by\">\n      <button type=\"button\" data-mode=\"week\" aria-pressed=\"true\">Week</button>\n      <button type=\"button\" data-mode=\"month\" aria-pressed=\"false\">Month</button>\n    </div>\n    <button type=\"button\" class=\"rv-btn\" data-step=\"-1\" aria-label=\"Previous period\">\u2039</button>\n    <select class=\"dash-select\" data-draw=\"period\" aria-label=\"Period\" data-source=\"periods\"></select>\n    <button type=\"button\" class=\"rv-btn\" data-step=\"1\" aria-label=\"Next period\">\u203a</button>\n    <button type=\"button\" class=\"rv-btn primary\" data-today=\"1\">This week</button>\n  </div>\n\n  <section class=\"rv-sec\" id=\"trend\" hidden>\n    <h2>Trend \u2014 every week (or month) of 2026</h2>\n    <p class=\"rv-why\">Read down the columns to see whether each number is improving. \u25b2\u25bc compare with the row above; the 4-period win rate smooths out single weeks. Use Week / Month above to switch. Click a row to open that period on the Review tab.</p>\n    <div class=\"rv-tw rv-trendwrap\"><table class=\"rv-t rv-trend\" data-source=\"trendtable\" data-row-key=\"period\"><thead data-draw=\"trendhead\"></thead><tbody data-draw=\"trendtbl\"></tbody></table></div>\n  </section>\n\n  <section class=\"rv-sec\" id=\"performance\">\n    <h2>1. Performance Summary</h2>\n    <p class=\"rv-why\">Did the edge play out, and was execution efficient? Change is against the previous period; avg is the 4 periods before.</p>\n    <div class=\"rv-kpis\" data-draw=\"kpis\" data-source=\"kpi\" data-fetchpriority=\"high\"></div>\n    <p class=\"rv-why\" data-draw=\"tzpl\" data-source=\"tzpl\" hidden></p>\n    <div class=\"rv-grid2\">\n      <div>\n        <h3 id=\"daily-title\">P&amp;L by day (week) or by week (month)</h3>\n        <div class=\"rv-chart\" id=\"daily-chart\" data-draw=\"daily\" data-source=\"daily\"></div>\n      </div>\n      <div>\n        <h3 id=\"trend-title\">Net P&amp;L, every period in 2026</h3>\n        <div class=\"rv-chart\" id=\"trend-chart\" data-draw=\"trend\" data-source=\"periods\"></div>\n      </div>\n    </div>\n    <div class=\"rv-note\"><label for=\"n-perf\">Did the edge play out? Execution comments</label><textarea id=\"n-perf\" data-note=\"perf\"></textarea></div>\n  </section>\n\n  <section class=\"rv-sec\" id=\"tradelist\">\n    <h2>Trades this period</h2>\n    <p class=\"rv-why\">Every trade counted in the figures above, newest first. A trade belongs to the period it <b>closed</b> in \u2014 so one opened late in a month shows up in the next, which is why a date filter on TradeZella can show a different count.</p>\n    <div class=\"rv-tw\" data-draw=\"tradelist\" data-source=\"tradelist\"></div>\n  </section>\n\n  <section class=\"rv-sec\" id=\"setupq\">\n    <h2>Setup quality vs outcome</h2>\n    <p class=\"rv-why\">What you judged at entry, against what the trade actually did. Built from the checklist context captured when each trade was opened, joined on the MT5 ticket.</p>\n    <div data-draw=\"setupq\" data-source=\"setupq\"></div>\n  </section>\n\n  <section class=\"rv-sec\" id=\"quality\">\n    <h2>2. Trade Quality Assessment</h2>\n    <p class=\"rv-why\">Isolates process errors from strategy issues. Counts are trades carrying each tag; \"prev\" is the previous period.</p>\n    <div class=\"rv-tagblock\" id=\"cat-entry\"><h3>Trade Entry Mistakes</h3><div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">Tag</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th><th data-field=\"prevTrades\">Prev</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Trade Entry Mistakes\"></tbody></table></div>\n      <div class=\"rv-note\"><label for=\"n-entry\">Refinements / changes</label><textarea id=\"n-entry\" data-note=\"entry\"></textarea></div></div>\n    <div class=\"rv-tagblock\" id=\"cat-zone\"><h3>Zone Selection</h3><div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">Tag</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th><th data-field=\"prevTrades\">Prev</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Zone Selection\"></tbody></table></div>\n      <div class=\"rv-note\"><label for=\"n-zone\">Refinements / changes</label><textarea id=\"n-zone\" data-note=\"zone\"></textarea></div></div>\n    <div class=\"rv-tagblock\" id=\"cat-exit\"><h3>Trade Exit Mistakes</h3><div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">Tag</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th><th data-field=\"prevTrades\">Prev</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Trade Exit Mistakes\"></tbody></table></div>\n      <div class=\"rv-note\"><label for=\"n-exit\">Refinements / changes</label><textarea id=\"n-exit\" data-note=\"exit\"></textarea></div></div>\n    <div class=\"rv-tagblock\" id=\"cat-edge\"><h3>Trading Edge \u2014 4H and 1D</h3>\n      <div class=\"rv-grid2\">\n        <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">4H</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th><th data-field=\"prevTrades\">Prev</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Trading Edge - 4H\"></tbody></table></div>\n        <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">1D</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th><th data-field=\"prevTrades\">Prev</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Trading Edge - 1D\"></tbody></table></div>\n      </div>\n      <div class=\"rv-note\"><label for=\"n-edge\">Refinements / changes</label><textarea id=\"n-edge\" data-note=\"edge\"></textarea></div></div>\n    <div class=\"rv-tagblock\" id=\"cat-refine\"><h3>Refinements \u2014 direction, zone, trade management</h3>\n      <div class=\"rv-grid2\">\n        <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">Direction</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Refinements - Direction\" data-short=\"1\"></tbody></table></div>\n        <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">Zone</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Refinements - Zone\" data-short=\"1\"></tbody></table></div>\n        <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">Trade management</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Refinements - Trade Management\" data-short=\"1\"></tbody></table></div>\n      </div>\n      <div class=\"rv-note\"><label for=\"n-refine\">Refinements / changes</label><textarea id=\"n-refine\" data-note=\"refine\"></textarea></div></div>\n    <div class=\"rv-tagblock\" id=\"cat-timing\"><h3>Entry timing and trade rating</h3>\n      <div class=\"rv-grid2\">\n        <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">Timing</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Optimal Trade Entry Timing\" data-short=\"1\"></tbody></table></div>\n        <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">Rating</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"Trade Rating\" data-short=\"1\"></tbody></table></div>\n      </div>\n      <div class=\"rv-note\"><label for=\"n-session\">Trade session assessment / rating comments</label><textarea id=\"n-session\" data-note=\"session\"></textarea></div></div>\n  </section>\n\n  <section class=\"rv-sec\" id=\"psychology\">\n    <h2>3. Psychological Review</h2>\n    <p class=\"rv-why\">Psychology is often the root of underperformance.</p>\n    <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"tagtable\" data-row-key=\"cat,tag\"><thead><tr><th data-field=\"tag\">State of mind</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th><th data-field=\"prevTrades\">Prev</th></tr></thead><tbody data-draw=\"tags\" data-cat=\"State of Mind / Emotional Factors\"></tbody></table></div>\n    <div class=\"rv-note\"><label for=\"n-emotion\">What emotional patterns emerged (fear, greed, hesitation, frustration)?</label><textarea id=\"n-emotion\" data-note=\"emotion\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-impulse\">Were there moments of impulsivity or rule-breaking?</label><textarea id=\"n-impulse\" data-note=\"impulse\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-external\">Did any external factors (fatigue, stress, life) affect your focus?</label><textarea id=\"n-external\" data-note=\"external\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-volume\">Were you overtrading or undertrading?</label><textarea id=\"n-volume\" data-note=\"volume\"></textarea></div>\n  </section>\n\n  <section class=\"rv-sec\" id=\"strategy\">\n    <h2>4. Strategy Effectiveness</h2>\n    <p class=\"rv-why\">Strategy tuning beats gut trading long-term. Sessions are Melbourne entry time.</p>\n    <div class=\"rv-grid2\">\n      <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"breakdown\" data-row-key=\"dim,key\"><thead><tr><th data-field=\"key\">Strategy</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"avgR\">Avg R</th><th data-field=\"pl\">Net P&amp;L</th></tr></thead><tbody data-draw=\"bd\" data-dim=\"strategy\"></tbody></table></div>\n      <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"breakdown\" data-row-key=\"dim,key\"><thead><tr><th data-field=\"key\">Session</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"avgR\">Avg R</th><th data-field=\"pl\">Net P&amp;L</th></tr></thead><tbody data-draw=\"bd\" data-dim=\"session\"></tbody></table></div>\n      <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"breakdown\" data-row-key=\"dim,key\"><thead><tr><th data-field=\"key\">Pair</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"avgR\">Avg R</th><th data-field=\"pl\">Net P&amp;L</th></tr></thead><tbody data-draw=\"bd\" data-dim=\"pair\"></tbody></table></div>\n      <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"breakdown\" data-row-key=\"dim,key\"><thead><tr><th data-field=\"key\">Direction</th><th data-field=\"trades\">Trades</th><th data-field=\"wr\">Win %</th><th data-field=\"avgR\">Avg R</th><th data-field=\"pl\">Net P&amp;L</th></tr></thead><tbody data-draw=\"bd\" data-dim=\"side\"></tbody></table></div>\n    </div>\n    <div class=\"rv-note\"><label for=\"n-setups\">Which setups worked best? Which failed?</label><textarea id=\"n-setups\" data-note=\"setups\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-conditions\">Were certain timeframes or market conditions more favourable?</label><textarea id=\"n-conditions\" data-note=\"conditions\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-analysis\">Was your analysis aligned with market structure and sentiment?</label><textarea id=\"n-analysis\" data-note=\"analysis\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-adapt\">Did you adapt to volatility, news events, or changing conditions?</label><textarea id=\"n-adapt\" data-note=\"adapt\"></textarea></div>\n  </section>\n\n  <section class=\"rv-sec\" id=\"missed\">\n    <h2>5. Missed Opportunities and Watchlist</h2>\n    <p class=\"rv-why\">From your MO Tracker sheet. A trade counts as planned when its pair was on the watchlist that day.</p>\n    <p class=\"rv-why\" data-draw=\"mo-empty\" hidden></p>\n    <div class=\"rv-funnel\">\n      <div class=\"rv-kpi\"><div class=\"l\">MOs logged</div><div class=\"v\" data-draw=\"mo-v\" data-k=\"mos\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=mos\">\u2014</div></div>\n      <div class=\"rv-kpi\"><div class=\"l\">MOs per trade taken</div><div class=\"v\" data-draw=\"mo-v\" data-k=\"perTaken\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=perTaken\">\u2014</div></div>\n      <div class=\"rv-kpi\"><div class=\"l\">Prep rate (MOs on watchlist)</div><div class=\"v\" data-draw=\"mo-v\" data-k=\"prep\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=prep\">\u2014</div></div>\n      <div class=\"rv-kpi\"><div class=\"l\">Pairs watchlisted (pair-days)</div><div class=\"v\" data-draw=\"mo-v\" data-k=\"watched\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=watched\">\u2014</div></div>\n      <div class=\"rv-kpi\"><div class=\"l\">Planned trades (on watchlist)</div><div class=\"v\" data-draw=\"mo-v\" data-k=\"planned\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=planned\">\u2014</div><div class=\"c\">win rate <span data-draw=\"mo-v\" data-k=\"plannedWr\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=plannedWr\">\u2014</span> \u00b7 P&amp;L <span data-draw=\"mo-v\" data-k=\"plannedPl\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=plannedPl\">\u2014</span></div></div>\n      <div class=\"rv-kpi\"><div class=\"l\">Off-plan trades (not on watchlist)</div><div class=\"v\" data-draw=\"mo-v\" data-k=\"offplan\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=offplan\">\u2014</div><div class=\"c\">win rate <span data-draw=\"mo-v\" data-k=\"offplanWr\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=offplanWr\">\u2014</span> \u00b7 P&amp;L <span data-draw=\"mo-v\" data-k=\"offplanPl\" data-source=\"mo\" data-field=\"value\" data-where=\"metric=offplanPl\">\u2014</span></div></div>\n    </div>\n    <div class=\"rv-grid2\">\n      <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"mobreak\" data-row-key=\"dim,key\"><thead><tr><th data-field=\"key\">Session missed</th><th data-field=\"count\">MOs</th><th data-field=\"share\">Share</th></tr></thead><tbody data-draw=\"mob\" data-dim=\"session\"></tbody></table></div>\n      <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"mobreak\" data-row-key=\"dim,key\"><thead><tr><th data-field=\"key\">Pair missed</th><th data-field=\"count\">MOs</th><th data-field=\"share\">Share</th></tr></thead><tbody data-draw=\"mob\" data-dim=\"pair\"></tbody></table></div>\n    </div>\n    <div class=\"rv-tagblock\" id=\"by-setup\"><h3>Missed vs taken, by setup</h3>\n      <p class=\"rv-why\">MOs and trades taken come from the Suite. TradeZella trades, win % and P&amp;L come from the strategy each code maps to on the Setups tab. Capture % = taken \u00f7 (taken + missed). STP, LMT and 5M strategies cover both zone and breakout, so they're shown combined.</p>\n      <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"bysetup\" data-row-key=\"key\"><thead><tr><th data-field=\"label\">Setup</th><th data-field=\"mos\">MOs</th><th data-field=\"taken\">Taken</th><th data-field=\"capture\">Capture %</th><th data-field=\"tzTrades\">TradeZella trades</th><th data-field=\"wr\">Win %</th><th data-field=\"pl\">Net P&amp;L</th><th data-field=\"topReason\">Top reason missed</th></tr></thead><tbody data-draw=\"bysetup\"></tbody></table></div>\n    </div>\n    <div class=\"rv-tagblock\" id=\"remedies\"><h3>Remedies</h3>\n      <p class=\"rv-why\">From MOs logged with a remedy (Suite update, Dec 2026 onward). Prev = previous period; avg = the 4 periods before.</p>\n      <div class=\"rv-grid2\">\n        <div class=\"rv-tw\"><table class=\"rv-t\" data-source=\"remedies\" data-row-key=\"rm\"><thead><tr><th data-field=\"rm\">Remedy</th><th data-field=\"cur\">This period</th><th data-field=\"prev\">Prev</th><th data-field=\"avg4\">4-period avg</th></tr></thead><tbody data-draw=\"remedies\"></tbody></table></div>\n        <div class=\"rv-funnel\">\n          <div class=\"rv-kpi\"><div class=\"l\">Hesitations</div><div class=\"v\" data-draw=\"kv\" data-source=\"remkpi\" data-field=\"value\" data-where=\"metric=hes\">\u2014</div><div class=\"c\">top cause <span data-draw=\"kv\" data-source=\"remkpi\" data-field=\"value\" data-where=\"metric=hesTop\">\u2014</span></div></div>\n          <div class=\"rv-kpi\"><div class=\"l\">Avg pips short</div><div class=\"v\" data-draw=\"kv\" data-fmt=\"pips\" data-source=\"remkpi\" data-field=\"value\" data-where=\"metric=pipsAvg\">\u2014</div><div class=\"c\">median <span data-draw=\"kv\" data-fmt=\"pips\" data-source=\"remkpi\" data-field=\"value\" data-where=\"metric=pipsMed\">\u2014</span></div></div>\n          <div class=\"rv-kpi\"><div class=\"l\">No-retest misses</div><div class=\"v\" data-draw=\"kv\" data-source=\"remkpi\" data-field=\"value\" data-where=\"metric=noret\">\u2014</div><div class=\"c\">less than half retraced <span data-draw=\"kv\" data-source=\"remkpi\" data-field=\"value\" data-where=\"metric=noretLT50\">\u2014</span></div></div>\n          <div class=\"rv-kpi\"><div class=\"l\">MOs with a remedy</div><div class=\"v\" data-draw=\"kv\" data-source=\"remkpi\" data-field=\"value\" data-where=\"metric=withRm\">\u2014</div><div class=\"c\">of <span data-draw=\"kv\" data-source=\"remkpi\" data-field=\"value\" data-where=\"metric=mos\">\u2014</span> MOs logged</div></div>\n        </div>\n      </div>\n    </div>\n    <div class=\"rv-tagblock\" id=\"next-session\"><h3>Waiting for New York: did it pay?</h3>\n      <p class=\"rv-why\">MOs missed while waiting for the next session (hesitation cause NEXT-SESSION) vs taken trades tagged \"5. stopped out by next-session sweep\" in TradeZella. More waits than sweeps means waiting is costing you.</p>\n      <div class=\"rv-funnel\">\n        <div class=\"rv-kpi\"><div class=\"l\">Waited and missed \u00b7 this period</div><div class=\"v\" data-draw=\"kv\" data-source=\"nextsess\" data-field=\"value\" data-where=\"metric=waitedP\">\u2014</div></div>\n        <div class=\"rv-kpi\"><div class=\"l\">Took it and got swept \u00b7 this period</div><div class=\"v\" data-draw=\"kv\" data-source=\"nextsess\" data-field=\"value\" data-where=\"metric=sweptP\">\u2014</div></div>\n        <div class=\"rv-kpi\"><div class=\"l\">Waited and missed \u00b7 2026</div><div class=\"v\" data-draw=\"kv\" data-source=\"nextsess\" data-field=\"value\" data-where=\"metric=waitedY\">\u2014</div></div>\n        <div class=\"rv-kpi\"><div class=\"l\">Took it and got swept \u00b7 2026</div><div class=\"v\" data-draw=\"kv\" data-source=\"nextsess\" data-field=\"value\" data-where=\"metric=sweptY\">\u2014</div></div>\n      </div>\n    </div>\n    <div class=\"rv-note\"><label for=\"n-mo\">What was missed, why, at what time, and how can it be picked up next time?</label><textarea id=\"n-mo\" data-note=\"mo\"></textarea></div>\n  </section>\n\n  <section class=\"rv-sec\" id=\"lessons\">\n    <h2>6. Key Lessons &amp; Adjustments</h2>\n    <p class=\"rv-why\">Without conscious learning, you're just accumulating chart time \u2014 not experience.</p>\n    <div id=\"prev-goals-box\"><h3>Goals you set last period</h3><p class=\"rv-prev\" data-draw=\"prevgoals\" data-source=\"reviews\">\u2014</p></div>\n    <div class=\"rv-note\"><label for=\"n-pos\">Top 1\u20132 positives</label><textarea id=\"n-pos\" data-note=\"positives\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-les\">Top 1\u20132 lessons</label><textarea id=\"n-les\" data-note=\"lessons\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-avoid\">Specific mistakes to avoid next period</label><textarea id=\"n-avoid\" data-note=\"avoid\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-chg\">Changes to rules, setups, or journaling habits</label><textarea id=\"n-chg\" data-note=\"changes\"></textarea></div>\n    <div class=\"rv-note\"><label for=\"n-goals\">Goals for the coming period</label><textarea id=\"n-goals\" data-note=\"goals\"></textarea></div>\n  </section>\n\n  <section class=\"rv-sec\" id=\"tags-tab\" hidden>\n    <h2>Tags \u2014 every tag, week by week</h2>\n    <p class=\"rv-why\">Grouped in your TradeZella order. Each number is the trades carrying that tag, counted in the week (or month) the trade closed. Green = those trades made money, red = they lost; hover for win % and P&amp;L. \u2605 pins a tag as a column in the Trend table on the Review tab. Click a column heading to select that period.</p>\n    <p class=\"rv-bad\" id=\"pin-msg\" hidden>That pin wasn\u2019t saved.</p>\n    <div class=\"rv-mx\" id=\"tag-matrix\" data-draw=\"tagmatrix\" data-source=\"tagmatrix\"></div>\n  </section>\n\n  <div class=\"rv-save\" id=\"save-bar\">\n    <span class=\"rv-chip grey\" id=\"rv-sendstate\"></span>\n    <!-- the dashboard's own sent-line is replaced by #rv-sendstate above,\n         which covers all five save/send states from the spec -->\n    <span class=\"rv-tz\" data-tzmsg=\"sending\" hidden>Sending to TradeZella\u2026</span>\n    <span class=\"rv-tz rv-bad\" data-tzmsg=\"empty\" hidden>Nothing to send yet: add a comment first.</span>\n    <span class=\"rv-tz rv-bad\" data-tzmsg=\"nomcp\" hidden>TradeZella isn\u2019t available in this view. Open the dashboard in Claude and try again.</span>\n    <span class=\"rv-tz rv-bad\" data-tzmsg=\"failed\" hidden>Couldn\u2019t send to TradeZella. Your notes are still saved here; try again.</span>\n    <span class=\"rv-good\" data-msg=\"saved\" hidden>Notes saved.</span>\n    <span class=\"rv-bad\" data-msg=\"failed\" hidden>That wasn\u2019t saved.</span>\n    <span data-msg=\"dirty\" hidden>Unsaved changes</span>\n    <button type=\"button\" class=\"rv-btn\" id=\"save-notes\">Save notes</button>\n    <button type=\"button\" class=\"rv-btn primary\" id=\"send-tz\">Send to TradeZella</button>\n  </div>\n</div>";

var RV = {
  url: null,
  mounted: false,
  raw: null,          // the whole ?action=review response
  loading: false,
  error: null
};

/* The MO Tracker's Apps Script, under 'mo_script_url' — the same key
   loadSetupsFromSheet and handlePull use. NOT 'fx_sync_webapp_url', which
   is the separate FX Tracker script writing to the FXState tab: that one
   has no Review_Notes and no ?action=review. */
function rvSyncUrl() {
  try { return localStorage.getItem('mo_script_url') || ''; } catch (e) { return ''; }
}

/* ---- the MO sections read the Suite's own arrays, not the sheet ------- */

/* The Suite keeps MO rows under short keys ({w, d, p, si, st, rs, ...}),
   while the dashboard's calculations were written against the Entries tab's
   column names ({week, day, pair, setupCode, reasonCode, ...}) because they
   used to read the sheet. Feeding the raw arrays makes MCJ.sheetDate() return
   null for every row, so every MO silently drops out and the period shows 0.
   This is the same mapping writeMOFull/writeTKFull/writeWLFull use when the
   Suite syncs, so the tab sees exactly what the sheet would hold. */

var RV_SESSION_NAMES = ['Pre Open - Tokyo', 'Tokyo Open', 'Mid Session Tokyo',
  'Pre Open - London', 'London Open', 'Mid Session London',
  'Pre Open - New York', 'NY Open', 'Ldn Fade / NY Reversal'];

function rvSessionName(si) { return RV_SESSION_NAMES[si] || ''; }

function rvMapMO(e) {
  return {
    week: e.w, day: e.d, pair: e.p,
    sessionIndex: e.si, sessionName: rvSessionName(e.si),
    setupCode: e.st || '', direction: e.dr || '', reasonCode: e.rs || '',
    tradeEntry: e.te || '', d1Alignment: e.d1 || '', h4Alignment: e.h4 || '',
    priceAction: e.pa || '', sessionTiming: e.stv || '', timestamp: e.ts || 0,
    where: e.wh || '', entry: e.en || '', note: e.nt || '',
    legacySetupCode: e.st0 || '', remapped: e.mig ? 1 : '',
    remedy: e.rm || '', hesitationCause: e.cz || '',
    pipsShort: (e.sp === 0 || e.sp) ? e.sp : '',
    retraceDepth: e.rt || '', remedyNote: e.rmn || ''
  };
}

function rvMapTK(e) {
  return {
    week: e.w, day: e.d, pair: e.p,
    sessionIndex: e.si, sessionName: rvSessionName(e.si),
    setupCode: e.st || '', direction: e.dr || '', outcome: e.oc || '',
    timestamp: e.ts || 0, where: e.wh || '', entry: e.en || '', note: e.nt || '',
    legacySetupCode: e.st0 || '', remapped: e.mig ? 1 : '', auto: e.auto ? 1 : ''
  };
}

function rvMapWL(e) {
  return {
    week: e.w, day: e.d, pair: e.p,
    sessionGroup: e.grp || '', direction: e.dr || '', timestamp: e.ts || 0
  };
}

function rvMoRows() {
  var arr = function (n) {
    var v = root[n];
    return Array.isArray(v) ? v : [];
  };
  return {
    mo_entries:   arr('data').map(rvMapMO),
    mo_taken:     arr('tkData').map(rvMapTK),
    mo_watchlist: arr('wlData').map(rvMapWL),
    /* setupDefs already carries the sheet's own column names. */
    setups:       arr('setupDefs')
  };
}

function rvFeed() {
  var tz = RV.raw && RV.raw.tz ? RV.raw.tz : null;
  if (tz) {
    var rows = MCJDash.rowsFromSync(tz);
    Object.keys(rows).forEach(function (k) { dash.setRows(k, rows[k]); });
  } else {
    ['trades', 'tagdays', 'tags', 'tagcats'].forEach(function (k) { dash.setRows(k, []); });
  }
  var mo = rvMoRows();
  Object.keys(mo).forEach(function (k) { dash.setRows(k, mo[k]); });

  /* Review_Notes rows, keyed the way MCJnotes looks them up. */
  var notes = (RV.raw && RV.raw.notes) ? RV.raw.notes : [];
  dash.setRows('reviews', notes.map(function (n) {
    var o = {};
    for (var k in n) o[k] = n[k];
    o.id = n.key;
    return o;
  }));

  var settings = notes.filter(function (n) { return n.key === '_settings'; })[0];
  var pins = [];
  if (settings && settings.pins) {
    try { pins = JSON.parse(settings.pins) || []; } catch (e) { pins = []; }
  }
  dash.setRows('pins', pins.map(function (t) { return { tag: t }; }));
}

/* ---- Executions context ----------------------------------------------
   The Worker holds what the checklist captured at entry, keyed by MT5
   ticket. TradeZella carries the same ticket as external_trade_id, so the
   two join exactly. These two constants must match mcj-live-risk.js, which
   talks to the same Worker; tests/review-port.mjs asserts they do rather
   than trusting this comment. */
var RV_WORKER  = 'https://fx-proxy.mwwakista.workers.dev';
var RV_API_KEY = 'mcj-trading-secret-8271-kj';

var RV_EXEC = { from: null, to: null, rows: [], state: 'idle', error: null };

function rvFetchExec(from, to) {
  if (RV_EXEC.state === 'loading' && RV_EXEC.from === from && RV_EXEC.to === to) return Promise.resolve();
  if (RV_EXEC.state === 'ok' && RV_EXEC.from === from && RV_EXEC.to === to) return Promise.resolve();
  RV_EXEC = { from: from, to: to, rows: [], state: 'loading', error: null };
  var url = RV_WORKER + '/executions?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to);
  return fetch(url, { headers: { 'Content-Type': 'application/json', 'X-MCJ-Key': RV_API_KEY } })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (d) {
      RV_EXEC.rows = Array.isArray(d && d.trades) ? d.trades : [];
      RV_EXEC.state = 'ok';
      dash.setRows('exec', RV_EXEC.rows);
      dash.redraw();
    })
    .catch(function (e) {
      RV_EXEC.state = 'error';
      RV_EXEC.error = e.message || String(e);
      dash.setRows('exec', []);
      dash.redraw();
    });
}

/* The context window follows the period being viewed, but a trade's context
   was captured when it OPENED, which can be before the period starts. Reach
   back far enough to catch a trade carried in. */
function rvExecWindow() {
  var s = MCJ.sel(dash.params());
  var from = MCJ.addDays(s.start, -120);
  return { from: from, to: s.end };
}

/* ---- sync badge ------------------------------------------------------- */
function rvBadge() {
  var el = document.getElementById('rv-sync');
  if (!el) return;
  if (RV.error) {
    el.textContent = 'TradeZella data unavailable';
    el.className = 'rv-chip red';
    el.title = String(RV.error);
    return;
  }
  var f = RV.raw && RV.raw.tzFile;
  if (!f) {
    el.textContent = 'No TradeZella data yet';
    el.className = 'rv-chip red';
    return;
  }
  var when = new Date(f.created);
  var mins = Math.round((Date.now() - when.getTime()) / 60000);
  var rel = mins < 60 ? mins + ' min ago'
          : mins < 1440 ? Math.round(mins / 60) + ' h ago'
          : Math.round(mins / 1440) + ' d ago';
  /* The sync runs 9:40am Melbourne, Tue–Sat. Amber once a run has been
     missed by more than two hours. */
  var stale = mins > (26 * 60);
  el.textContent = 'TradeZella synced ' + rel;
  el.className = 'rv-chip ' + (stale ? 'amber' : 'green');
  var c = (RV.raw.tz && RV.raw.tz.counts) || {};
  el.title = (c.trades || 0) + ' trades \u00b7 ' + (c.tagdays || 0) + ' tag-days'
           + (RV.raw.tz && RV.raw.tz.synced_at ? '\nsynced_at ' + RV.raw.tz.synced_at : '');
}

/* ---- controls --------------------------------------------------------- */
function rvWire(host) {
  host.addEventListener('click', function (ev) {
    var b = ev.target.closest ? ev.target.closest('[data-tab],[data-mode],[data-step],[data-today]') : null;
    if (!b || !host.contains(b)) return;

    if (b.hasAttribute('data-tab')) { MCJnotes.leave(function () { MCJtab(b.dataset.tab); }); return; }

    if (b.hasAttribute('data-mode')) {
      var mode = b.dataset.mode;
      MCJnotes.leave(function () {
        var p = dash.params();
        if (p.mode === mode) return;
        var period = mode === 'week' ? MCJ.weekStart(MCJ.todayMelb())
                                     : MCJ.todayMelb().slice(0, 7);
        dash.setParams({ mode: mode, period: period });
        rvPaintControls();
      });
      return;
    }

    if (b.hasAttribute('data-step')) {
      var n = +b.dataset.step;
      MCJnotes.leave(function () {
        var s = MCJ.sel(dash.params());
        var list = dash.data('periods');
        var keys = (list.status === 'ok' ? list.data : []).map(function (r) { return r.period; });
        var i = keys.indexOf(s.period);
        if (i < 0) return;
        var j = i + n;
        if (j < 0 || j >= keys.length) return;
        dash.setParams({ period: keys[j] });
        rvPaintControls();
      });
      return;
    }

    if (b.hasAttribute('data-today')) {
      MCJnotes.leave(function () {
        dash.setParams({ mode: 'week', period: MCJ.weekStart(MCJ.todayMelb()) });
        rvPaintControls();
      });
    }
  });

  host.addEventListener('change', function (ev) {
    var sel = ev.target;
    if (!sel || sel.tagName !== 'SELECT' || !sel.hasAttribute('data-draw')) return;
    var v = sel.value;
    MCJnotes.leave(function () { dash.setParams({ period: v }); rvPaintControls(); });
  });

  host.addEventListener('input', function (ev) {
    if (ev.target && ev.target.matches && ev.target.matches('textarea[data-note]')) MCJnotes.markDirty();
  });

  var save = host.querySelector('#save-notes');
  if (save) save.addEventListener('click', function () { MCJnotes.save(); });
  var send = host.querySelector('#send-tz');
  if (send) send.addEventListener('click', function () { MCJnotes.send(); });
}

function rvPaintControls() {
  var host = document.getElementById('panel-review');
  if (!host) return;
  var w = rvExecWindow();
  rvFetchExec(w.from, w.to);
  var p = dash.params();
  [].forEach.call(host.querySelectorAll('[data-mode]'), function (b) {
    b.setAttribute('aria-pressed', String(b.dataset.mode === p.mode));
  });
  var today = host.querySelector('[data-today]');
  if (today) today.textContent = p.mode === 'week' ? 'This week' : 'This month';
  MCJnotes.fill();
  rvBadge();
}

/* ---- load ------------------------------------------------------------- */
function rvLoad() {
  RV.url = rvSyncUrl();
  MCJnotes._setUrl(RV.url);
  if (!RV.url) {
    RV.error = 'No MO Tracker script URL set. Add it on the MO Tracker > Admin tab.';
    return Promise.resolve(false);
  }
  RV.loading = true;
  var u = RV.url + (RV.url.indexOf('?') >= 0 ? '&' : '?') + 'action=review&t=' + Date.now();
  return fetch(u)
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (j) {
      if (!j || j.ok !== true) throw new Error((j && (j.message || j.tzError)) || 'Bad response');
      RV.raw = j;
      RV.error = j.tzError || null;
      RV.loading = false;
      rvFeed();
      return true;
    })
    .catch(function (e) {
      RV.loading = false;
      RV.error = e.message || String(e);
      return false;
    });
}

/* ---- public ----------------------------------------------------------- */
/* ---- top-level app, not an FX sub-tab ------------------------------- */

/* Mith asked for Trading review in the black top row beside FX Trading /
   MO Tracker / Journal / Executions. Done the same way mcj-live-risk.js adds
   Executions: inject the button and panel at runtime and wrap suiteSwitch,
   so the Suite's own markup stays untouched and the two modules chain
   instead of fighting over it. */
function rvInjectApp() {
  var sw = document.getElementById('suite-switch');
  if (!sw || document.getElementById('ss-review')) return;

  var btn = document.createElement('button');
  btn.id = 'ss-review';
  btn.textContent = 'Trading review';
  btn.onclick = function () { suiteSwitch('review'); };

  /* After Executions when it is already there, otherwise after Journal —
     mcj-live-risk.js loads after this file and inserts itself after Journal,
     which lands it before this button either way. */
  var anchorEl = document.getElementById('ss-exec') || document.getElementById('ss-journal');
  if (anchorEl && anchorEl.nextSibling) sw.insertBefore(btn, anchorEl.nextSibling);
  else sw.appendChild(btn);

  var app = document.getElementById('review-app');
  if (!app) {
    app = document.createElement('div');
    app.id = 'review-app';
    var host = document.createElement('div');
    host.id = 'panel-review';
    app.appendChild(host);
    var jApp = document.getElementById('journal-app');
    if (jApp && jApp.parentNode) jApp.parentNode.insertBefore(app, jApp.nextSibling);
    else document.body.appendChild(app);
  }

  var orig = window.suiteSwitch;
  window.suiteSwitch = function (which) {
    if (typeof orig === 'function') {
      try { orig.apply(this, arguments); } catch (e) { console.warn('suiteSwitch:', e); }
    }
    var a = document.getElementById('review-app');
    var b = document.getElementById('ss-review');
    if (a) a.classList.toggle('on', which === 'review');
    if (b) b.classList.toggle('on', which === 'review');
    if (which === 'review') {
      var h = document.getElementById('panel-review');
      if (!RV.mounted) MCJReview.mount(h);
      else MCJReview.refresh();
    }
  };
}

var MCJReview = {
  mount: function (host) {
    if (!host) return;
    if (!RV.mounted) {
      host.innerHTML = RV_MARKUP;
      RV.mounted = true;
      rvWire(host);
      var p = dash.params();
      if (!p.period) dash.setParams({ mode: 'week', period: MCJ.weekStart(MCJ.todayMelb()) });
    }
    rvLoad().then(function () {
      dash.redraw();
      rvPaintControls();
      MCJnotes.fill(true);
    });
    dash.setRows('exec', []);
  },
  reload: function () { return rvLoad().then(function () { dash.redraw(); rvBadge(); }); },
  refresh: function () {
    /* Called when the tab is reopened: MO arrays may have changed. */
    rvFeed();
    dash.redraw();
    rvPaintControls();
  },
  state: function () { return RV; },
  _dash: function () { return dash; }
};

root.MCJReview = MCJReview;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', rvInjectApp);
} else {
  rvInjectApp();
}
root.MCJDash = MCJDash;

})(typeof window !== 'undefined' ? window : globalThis);
