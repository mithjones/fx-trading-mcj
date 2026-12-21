/* ══════════════════════════════════════════════════════════════════════
   MCJ FX Brief — shared renderer

   Read-only view of the daily fundamental brief written by the scheduled
   Claude task into the "MCJ FX Brief" Google Sheet, served by the
   MCJ_FX_Brief_Reader Apps Script.

   ONE module, mounted by BOTH the Suite tab and the pop-out window. They
   are not two implementations: a chip colour or a key-box wording changed
   here changes in both. The alternative — a copy in each — is what put two
   definitions of renderExpanded in the Suite and let a font change sit dead
   for weeks.

   Nothing here writes. The brief is authored elsewhere; this only displays.
══════════════════════════════════════════════════════════════════════ */
(function (root) {
  "use strict";

  var URL_KEY   = "fxb_url";
  var CACHE_KEY = "fxb_cache";

  /* The deployed reader. Stored in localStorage so a redeploy is a paste in
     Settings rather than a code edit — the /exec URL is stable, but the
     script can be redeployed to a new one. */
  var DEFAULT_URL =
    "https://script.google.com/macros/s/AKfycbwBPq8a5pkFTuvG1SXArCFl9FWQbA34ewtf2PQFhzKhfZM1PgSi2jfVQkS7n1acDBSN/exec";

  /* Fixed display order. Anything the brief covers that is not in this list
     is appended in the order it arrived, rather than dropped — a new pair
     must never vanish silently. */
  var PAIR_ORDER = ["GBP/USD", "USD/CAD", "EUR/CAD", "NZD/JPY",
                    "NZD/CAD", "GBP/NZD", "USD/CHF", "XAU/USD"];

  /* ── Small helpers ──────────────────────────────────────────────────── */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    /* textContent, never innerHTML: every value here comes from a Sheet the
       scheduled task writes, and a stray "<" in a note must render as a "<",
       not as markup. */
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function fxbUrl() {
    try {
      var v = localStorage.getItem(URL_KEY);
      if (v && v.trim()) return v.trim();
    } catch (e) { /* private mode */ }
    return DEFAULT_URL;
  }

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      return (c && c.payload && c.payload.days) ? c : null;
    } catch (e) { return null; }
  }

  function writeCache(payload) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ payload: payload, at: Date.now() }));
    } catch (e) { /* quota or private mode: the view still works, just not offline */ }
  }

  /* ── Dates ──────────────────────────────────────────────────────────── */

  var DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
             "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  /* "2026-12-18" -> "Fri 18 Dec". Parsed as UTC parts and formatted from
     those parts, never through local time: new Date("2026-12-18") is
     midnight UTC, which in Melbourne is already the 18th but in New York is
     still the 17th. The string is a label, so it is built from the string. */
  function parseYmd(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    if (!m) return null;
    return { y: +m[1], m: +m[2], d: +m[3] };
  }

  function fmtDate(s) {
    var p = parseYmd(s);
    if (!p) return String(s || "");
    var dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
    return DOW[dow] + " " + p.d + " " + MON[p.m - 1];
  }

  function fmtShort(s) {
    var p = parseYmd(s);
    if (!p) return String(s || "");
    var dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
    return DOW[dow] + " " + p.d;
  }

  /* Today in AEDT, as a YYYY-MM-DD string. The brief's dates are Melbourne
     trading days, so "is this today's brief" must be asked in Melbourne,
     not in whatever zone the browser happens to be in. */
  function todayAedt() {
    try {
      var parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Australia/Melbourne",
        year: "numeric", month: "2-digit", day: "2-digit"
      }).format(new Date());
      if (/^\d{4}-\d{2}-\d{2}$/.test(parts)) return parts;
    } catch (e) { /* older engine */ }
    return new Date().toISOString().slice(0, 10);
  }

  function daysBetween(a, b) {
    var pa = parseYmd(a), pb = parseYmd(b);
    if (!pa || !pb) return null;
    return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
  }

  /* ── Vocabulary ─────────────────────────────────────────────────────── */

  /* The Sheet holds whatever the scheduled task wrote on the day. Briefs
     written before 21 Dec 2026 use the old terms ("Drop risk", "Faded",
     "USD drop"); later ones use the new ones. Both map to the same display
     label here, so older days re-read in today's words and the Sheet needs
     no migration. Anything unrecognised is shown verbatim rather than
     dropped — the writer is prose and will eventually say something new. */

  function norm(v) { return String(v == null ? "" : v).trim().toLowerCase(); }

  function labelFlag(value) {
    var v = norm(value);
    if (v === "drop risk"   || v === "overbought") return "Overbought";
    if (v === "bounce risk" || v === "oversold")   return "Oversold";
    if (v === "clear" || v === "neither" || v === "normal") return "Neither";
    return value;
  }

  /* Reaction is stated in the direction it happened, so it can be read
     against the Bias chip without translating. With a Neutral bias there
     is no reference direction to name, so it stays undirected. */
  function labelReaction(value, bias) {
    var v = norm(value), b = norm(bias);
    var dir = b === "bullish" ? "Bullish" : b === "bearish" ? "Bearish" : "";
    if (v === "held")  return dir ? dir + " move held"  : "Move held";
    if (v === "faded") return dir ? dir + " move faded" : "Move faded";
    if (v === "reversed") {
      if (b === "bullish") return "Turned bearish instead";
      if (b === "bearish") return "Turned bullish instead";
      return "Turned the other way";
    }
    if (v === "unconfirmed") return "No clear read";
    return value;
  }

  function labelPullback(value) {
    var raw = String(value == null ? "" : value).trim();
    var m = raw.match(/^(.+?)\s+(drop|bounce)$/i);
    if (!m) return raw;
    return m[1] + (m[2].toLowerCase() === "drop" ? " overbought" : " oversold");
  }

  /* True when the market did not back a directional bias — old vocabulary
     ("faded", "reversed") and new ("Bearish move faded", "Turned bullish
     instead") alike. */
  function notBacked(reaction) {
    var v = norm(reaction);
    return v.indexOf("faded") >= 0 || v.indexOf("reversed") >= 0 || v.indexOf("turned") >= 0;
  }

  /* ── Chips ──────────────────────────────────────────────────────────── */

  /* Chip colour is decided by the VALUE, and an unrecognised value falls
     back to neutral rather than disappearing. The brief is written in prose
     by a scheduled task; it will eventually say something not in this list,
     and that must look plain rather than broken. */
  function chipTone(kind, value) {
    var v = String(value == null ? "" : value).trim().toLowerCase();
    if (!v || v === "—" || v === "-") return null;      /* no chip at all */

    if (kind === "expected") {
      if (v === "expected") return "grey";
      if (v === "risk mood") return "blue";
      if (v === "surprise" || v === "miss" || v === "beat") return "amber";
      return "grey";
    }
    if (kind === "flag") {
      if (v === "drop risk"   || v === "overbought") return "amber";
      if (v === "bounce risk" || v === "oversold")   return "blue";
      if (v === "clear" || v === "neither" || v === "normal") return "grey";
      return "grey";
    }
    if (kind === "bias" || kind === "call") {
      if (v === "bullish") return "green";
      if (v === "bearish") return "red";
      return "grey";
    }
    if (kind === "reaction") {
      /* "held" must be tested before the rest: "Bearish move held" also
         contains no other keyword, but ordering keeps it explicit. */
      if (v.indexOf("held") >= 0) return "green";
      if (v.indexOf("faded") >= 0 || v.indexOf("reversed") >= 0 ||
          v.indexOf("turned") >= 0) return "amber";
      return "grey";
    }
    if (kind === "pullback") {
      if (v.indexOf("drop") >= 0 || v.indexOf("overbought") >= 0) return "amber";
      if (v.indexOf("bounce") >= 0 || v.indexOf("oversold") >= 0) return "blue";
      return null;
    }
    if (kind === "result") {
      if (v === "correct") return "green";
      if (v === "wrong") return "red";
      if (v === "mixed") return "amber";
      return "grey";
    }
    return "grey";
  }

  function chip(kind, value) {
    var tone = chipTone(kind, value);
    if (tone === null) return el("span", "fxb-dash", value == null || value === "" ? "—" : value);
    return el("span", "fxb-chip fxb-" + tone, value);
  }

  /* ── Table builder ──────────────────────────────────────────────────── */

  function table(headers, rows) {
    var t = el("table", "fxb-tbl");
    var thead = el("thead"), htr = el("tr");
    headers.forEach(function (h) { htr.appendChild(el("th", null, h)); });
    thead.appendChild(htr);
    t.appendChild(thead);
    var tb = el("tbody");
    rows.forEach(function (cells) {
      var tr = el("tr");
      cells.forEach(function (c) {
        var td = el("td");
        if (c instanceof Node) td.appendChild(c);
        else td.textContent = (c === undefined || c === null || c === "") ? "—" : String(c);
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    return t;
  }

  function section(title) {
    var s = el("section", "fxb-sec");
    s.appendChild(el("h3", "fxb-h", title));
    return s;
  }

  function keyBox(lines) {
    var k = el("div", "fxb-key");
    lines.forEach(function (ln) {
      var p = el("p", "fxb-key-line");
      if (ln.term) {
        p.appendChild(el("b", null, ln.term));
        p.appendChild(document.createTextNode(" " + ln.text));
      } else {
        p.textContent = ln.text;
      }
      k.appendChild(p);
    });
    return k;
  }

  function orderPairs(rows) {
    var known = [], extra = [];
    PAIR_ORDER.forEach(function (p) {
      rows.forEach(function (r) { if (r.pair === p) known.push(r); });
    });
    rows.forEach(function (r) {
      if (PAIR_ORDER.indexOf(r.pair) < 0) extra.push(r);
    });
    return known.concat(extra);
  }

  /* ── The view ───────────────────────────────────────────────────────── */

  function FXBrief(host) {
    this.host = host;
    this.payload = null;
    this.selected = null;
    this.error = null;
    this.fromCache = false;
  }

  FXBrief.prototype.mount = function () {
    var self = this;
    var cached = readCache();
    if (cached) {
      self.payload = cached.payload;
      self.fromCache = true;
      self.pickDefaultDate();
      self.render();
    } else {
      self.host.innerHTML = "";
      self.host.appendChild(el("div", "fxb-loading", "Loading the brief…"));
    }
    return self.refresh();
  };

  FXBrief.prototype.pickDefaultDate = function () {
    var d = (this.payload && this.payload.dates) || [];
    /* Newest selected by default — dates arrive oldest first. */
    this.selected = d.length ? d[d.length - 1] : null;
  };

  FXBrief.prototype.refresh = function () {
    var self = this;
    var url = fxbUrl();
    if (!url) {
      self.error = "No reader URL set. Add it in Settings.";
      self.render();
      return Promise.resolve(null);
    }
    return fetch(url + (url.indexOf("?") >= 0 ? "&" : "?") + "days=10")
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (p) {
        if (!p || p.ok !== true) throw new Error((p && p.error) || "The reader returned an error");
        self.payload = p;
        self.error = null;
        self.fromCache = false;
        writeCache(p);
        /* Keep the user's chosen date across a refresh when it still exists;
           jumping them back to today mid-read would be rude. */
        if (!self.selected || (p.dates || []).indexOf(self.selected) < 0) self.pickDefaultDate();
        self.render();
        return p;
      })
      .catch(function (e) {
        self.error = String((e && e.message) || e);
        /* A cached brief is better than an error page: show the old one and
           say plainly that it is old. */
        self.render();
        return null;
      });
  };

  FXBrief.prototype.selectDate = function (d) {
    this.selected = d;
    this.render();
  };

  FXBrief.prototype.render = function () {
    var self = this, h = self.host;
    h.innerHTML = "";

    var p = self.payload;
    var dates = (p && p.dates) || [];

    /* ── No data at all ── */
    if (!p || !dates.length) {
      h.appendChild(self.header(null));
      var empty = el("div", "fxb-empty");
      if (self.error) {
        empty.appendChild(el("p", "fxb-err", "Could not load the brief: " + self.error));
        empty.appendChild(el("p", "fxb-sub", "Check the reader URL in Settings, then press Refresh."));
      } else {
        empty.appendChild(el("p", null,
          "No brief yet. The first one runs on the next weekday at 9:20am AEDT."));
      }
      h.appendChild(empty);
      return;
    }

    var date = self.selected || dates[dates.length - 1];
    var day  = (p.days && p.days[date]) || {};
    var meta = day.day || {};

    h.appendChild(self.header(meta, date));
    h.appendChild(self.dateStrip(dates, date));

    if (self.error) {
      var warn = el("div", "fxb-stale-row");
      warn.appendChild(el("span", "fxb-chip fxb-amber", "Offline"));
      warn.appendChild(el("span", "fxb-sub",
        " Showing the last brief that loaded. " + self.error));
      h.appendChild(warn);
    }

    h.appendChild(self.overnight(day.overnight || []));
    h.appendChild(self.usdTone(meta));
    h.appendChild(self.pullback(day.pullback || []));
    h.appendChild(self.pairs(day.pairs || []));
    h.appendChild(self.review(day.review || [], meta));
    h.appendChild(self.events(day.events || []));
    h.appendChild(self.sources(meta));
  };

  /* 1 · Header */
  FXBrief.prototype.header = function (meta, date) {
    var self = this;
    var bar = el("div", "fxb-top");
    var left = el("div", "fxb-top-left");
    left.appendChild(el("div", "fxb-title", "FX Brief" + (date ? " · " + fmtDate(date) : "")));

    if (meta && (meta.run_time || meta.data_as_of)) {
      var runLine = el("div", "fxb-run");
      var stale = false;
      /* "Not updated today" is judged on the BRIEF'S DATE, not on the
         run_time string — run_time is free text written by the task and
         cannot be parsed reliably. The date is the fact. */
      var gap = daysBetween(date, todayAedt());
      if (gap !== null && gap > 1) stale = true;
      if (stale) {
        runLine.className = "fxb-run fxb-run-stale";
        runLine.appendChild(el("span", "fxb-chip fxb-amber", "Not updated today"));
        runLine.appendChild(document.createTextNode(" "));
      }
      var txt = [];
      if (meta.run_time)   txt.push("Run " + meta.run_time);
      if (meta.data_as_of) txt.push("data as of " + meta.data_as_of);
      runLine.appendChild(document.createTextNode(txt.join(" · ")));
      left.appendChild(runLine);
    }
    bar.appendChild(left);

    var right = el("div", "fxb-top-right");
    var ref = el("button", "fxb-btn", "↻ Refresh");
    ref.setAttribute("data-fxb", "refresh");
    ref.onclick = function () { self.refresh(); };
    right.appendChild(ref);

    if (!this.isPopout) {
      var pop = el("button", "fxb-btn fxb-btn-pop", "⧉ Pop out");
      pop.setAttribute("data-fxb", "popout");
      pop.onclick = function () {
        window.open("mcj-fxbrief.html", "mcj_fxbrief",
          "width=1180,height=900,menubar=no,toolbar=no,location=no");
      };
      right.appendChild(pop);
    }
    bar.appendChild(right);
    return bar;
  };

  /* 2 · Date strip */
  FXBrief.prototype.dateStrip = function (dates, selected) {
    var self = this;
    var strip = el("div", "fxb-dates");
    /* Newest first on screen, so the most useful button is nearest the eye,
       while the payload stays oldest-first as the spec defines it. */
    dates.slice().reverse().forEach(function (d) {
      var b = el("button", "fxb-date" + (d === selected ? " on" : ""), fmtShort(d));
      b.title = fmtDate(d);
      b.setAttribute("data-date", d);
      b.onclick = function () { self.selectDate(d); };
      strip.appendChild(b);
    });
    return strip;
  };

  /* 3 · Overnight */
  FXBrief.prototype.overnight = function (rows) {
    var s = section("Overnight: central banks and data");
    if (!rows.length) { s.appendChild(el("p", "fxb-none", "Nothing recorded for this day.")); return s; }
    s.appendChild(table(["Event", "Result", "Expected?", "Currency reaction"],
      rows.map(function (r) {
        return [r.event, r.result, chip("expected", r.expected), r.currency_reaction];
      })));
    return s;
  };

  /* 4 · USD tone */
  FXBrief.prototype.usdTone = function (meta) {
    var s = section("USD tone");
    var card = el("div", "fxb-card");
    card.appendChild(el("div", "fxb-card-h", meta.usd_tone || "—"));
    if (meta.usd_note) card.appendChild(el("p", "fxb-card-t", meta.usd_note));
    s.appendChild(card);
    return s;
  };

  /* 5 · Pullback risk */
  FXBrief.prototype.pullback = function (rows) {
    var s = section("Is any currency overbought or oversold?");
    s.appendChild(keyBox([
      { term: "Overbought", text: "= it has run a long way up, so expect a dip before it goes higher." },
      { term: "Oversold", text: "= it has run a long way down, so expect a bounce before it falls further." },
      { text: "This is about when you enter. It doesn't change the bias." }
    ]));
    if (!rows.length) { s.appendChild(el("p", "fxb-none", "Nothing recorded for this day.")); return s; }
    /* No instruction in this table: the same condition means opposite
       things on opposite sides of a pair, so the action lives in the pair
       row, which knows which side the currency is on. */
    s.appendChild(table(["Ccy", "Where it is", "RSI", "Mood shifting", "State", "What this means"],
      rows.map(function (r) {
        return [r.currency, r.at_an_extreme, r.rsi, r.risk_mood_turning,
                chip("flag", labelFlag(r.flag)), r.what_it_means];
      })));
    return s;
  };

  /* 6 · Pair analysis */
  FXBrief.prototype.pairs = function (rows) {
    var s = section("Pair analysis");
    s.appendChild(keyBox([
      { term: "Bias", text: "= where the fundamentals point: Bullish (up), Bearish (down), Neutral (no edge)." },
      { term: "News check", text: "= what price did after the news, said in the direction it happened. Held means the market agrees. Faded means it moved then gave most of it back. Turned the other way means the market disagrees for now." },
      { term: "Pullback", text: "= which currency in the pair is overbought or oversold right now." }
    ]));
    if (!rows.length) { s.appendChild(el("p", "fxb-none", "Nothing recorded for this day.")); return s; }

    var ordered = orderPairs(rows);
    s.appendChild(table(["Pair", "Bias", "News check", "Pullback", "Why", "Catalyst", "What to do"],
      ordered.map(function (r) {
        return [r.pair, chip("bias", r.bias),
                chip("reaction", labelReaction(r.reaction, r.bias)),
                chip("pullback", labelPullback(r.pullback)),
                r.why, r.catalyst, r.read];
      })));

    /* The warning that matters: a directional bias the market did not back. */
    var n = 0;
    ordered.forEach(function (r) {
      var b = norm(r.bias);
      if ((b === "bullish" || b === "bearish") && notBacked(r.reaction)) n++;
    });
    if (n > 0) {
      var w = el("p", "fxb-warn");
      w.appendChild(el("span", null, "⚠ "));
      w.appendChild(document.createTextNode(
        "On " + n + " pair" + (n === 1 ? "" : "s") + " the news move didn't hold." +
        " Let D1 or H4 structure confirm before you act on the bias."));
      s.appendChild(w);
    }
    return s;
  };

  /* 7 · Review */
  FXBrief.prototype.review = function (rows, meta) {
    var title = "Yesterday's calls reviewed";
    if (meta && meta.review_score) title += " · " + meta.review_score;
    var s = section(title);
    if (!rows.length) {
      s.appendChild(el("p", "fxb-none", "Nothing to review for this day."));
      return s;
    }
    s.appendChild(table(["Pair", "Call", "Result", "Why"],
      rows.map(function (r) {
        return [r.pair, chip("call", r.call), chip("result", r.result), r.why];
      })));
    return s;
  };

  /* 8 · Coming up */
  FXBrief.prototype.events = function (rows) {
    var s = section("Coming up (AEDT)");
    if (!rows.length) { s.appendChild(el("p", "fxb-none", "Nothing scheduled for this day.")); return s; }
    s.appendChild(table(["Time", "Event", "Fcst / prev", "Pairs affected"],
      rows.map(function (r) {
        var fp = (r.forecast === undefined || r.forecast === null || r.forecast === "" ? "—" : r.forecast)
               + " / "
               + (r.previous === undefined || r.previous === null || r.previous === "" ? "—" : r.previous);
        return [r.time, r.event, fp, r.pairs_affected];
      })));
    return s;
  };

  /* 9 · Sources */
  FXBrief.prototype.sources = function (meta) {
    var d = el("div", "fxb-src");
    if (meta && meta.sources) d.textContent = "Sources: " + meta.sources;
    if (meta && meta.note) {
      d.appendChild(el("div", "fxb-src-note", meta.note));
    }
    return d;
  };

  /* ── Public surface ─────────────────────────────────────────────────── */

  var API = {
    URL_KEY: URL_KEY,
    CACHE_KEY: CACHE_KEY,
    DEFAULT_URL: DEFAULT_URL,
    PAIR_ORDER: PAIR_ORDER,
    getUrl: fxbUrl,
    setUrl: function (u) {
      try { localStorage.setItem(URL_KEY, String(u || "").trim()); } catch (e) {}
    },
    /* Exposed for tests and for the Suite's own diagnostics. */
    _chipTone: chipTone,
    _labelFlag: labelFlag,
    _labelReaction: labelReaction,
    _labelPullback: labelPullback,
    _notBacked: notBacked,
    _fmtDate: fmtDate,
    _fmtShort: fmtShort,
    _todayAedt: todayAedt,
    _orderPairs: orderPairs,
    _readCache: readCache,

    mount: function (host, opts) {
      opts = opts || {};
      var v = new FXBrief(host);
      v.isPopout = !!opts.popout;
      API.view = v;
      return v.mount().then(function () { return v; });
    }
  };

  root.MCJFXBrief = API;
})(typeof window !== "undefined" ? window : this);
