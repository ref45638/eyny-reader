// ==UserScript==
// @name         EYNY 小說擷取
// @namespace    https://ref45638.github.io/eyny-reader/
// @version      1.2.0
// @description  EYNY 文章頁加「擷取小說」按鈕，自動翻頁抓樓主正文送上閱讀器書架；版面列表頁加「爬這個版」，抓各篇開頭（簡介、第一章）到閱讀器的爬文搜尋。
// @match        *://*.eyny.com/*
// @match        https://ref45638.github.io/eyny-reader/*
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// @downloadURL  https://ref45638.github.io/eyny-reader/eyny-reader.user.js
// @updateURL    https://ref45638.github.io/eyny-reader/eyny-reader.user.js
// ==/UserScript==

/* Runs in two places:
   - EYNY thread pages: adds the 擷取小說 button, pages through the
     thread in the user's logged-in browser and keeps the original
     poster's posts. Credentials never leave the browser.
   - The reader page: hands the extracted book to the reader.
   The book travels between the two through the script manager's
   own storage (shared by every page the script runs on), so no
   clipboard step is needed. A reader URL outside the @match list
   falls back to the clipboard hand-off the bookmarklet uses. */
(function () {
  "use strict";

  var VERSION = "1.2.0";
  var DEFAULT_READER_URL = "https://ref45638.github.io/eyny-reader/";
  var KEY_PENDING = "pendingImport";   /* a book for the shelf */
  var KEY_CRAWL = "pendingCrawl";      /* crawl results for the search view */
  var KEY_KNOWN = "knownTids";         /* threads the reader already has, so re-crawls skip them */
  var KEY_READER = "readerUrl";
  var CRAWL_DELAY = 1000;              /* ms between requests: about one page a second */
  var TEXT_LEN = 3000;                 /* opening kept per thread: preface, synopsis, start of chapter 1 */

  /* ---------- storage: GM.* (Promise API: Greasemonkey 4, Userscripts
     on iOS) or GM_* (Tampermonkey, Violentmonkey) ---------- */
  function gmGet(key, def) {
    try {
      if (typeof GM !== "undefined" && GM.getValue) return Promise.resolve(GM.getValue(key, def));
      if (typeof GM_getValue === "function") return Promise.resolve(GM_getValue(key, def));
    } catch (e) { /* fall through */ }
    return Promise.resolve(def);
  }
  function gmSet(key, value) {
    try {
      if (typeof GM !== "undefined" && GM.setValue) return Promise.resolve(GM.setValue(key, value));
      if (typeof GM_setValue === "function") return Promise.resolve(GM_setValue(key, value));
    } catch (e) { return Promise.reject(e); }
    return Promise.reject(new Error("no script storage"));
  }
  function gmDelete(key) {
    try {
      if (typeof GM !== "undefined" && GM.deleteValue) return Promise.resolve(GM.deleteValue(key));
      if (typeof GM_deleteValue === "function") return Promise.resolve(GM_deleteValue(key));
    } catch (e) { /* ignore */ }
    return Promise.resolve();
  }

  if (/(^|\.)eyny\.com$/i.test(location.hostname)) initEyny();
  else initReader();

  /* =================== reader page =================== */
  function initReader() {
    if (!document.querySelector('meta[name="eyny-reader-app"]')) return;
    function post(msg) { window.postMessage(msg, location.origin); }
    gmSet(KEY_READER, location.origin + location.pathname).catch(function () {});
    gmDelete("crawlCache");   /* 1.1.0 kept snippets here; the reader is the record now */
    /* the reader answers hello (and every crawl import or clear) with
       the thread ids it already holds; crawls skip those */
    window.addEventListener("message", function (e) {
      var d = e.data;
      if (e.origin !== location.origin || !d || d.type !== "eyny-reader-known" || !Array.isArray(d.tids)) return;
      gmSet(KEY_KNOWN, JSON.stringify(d.tids.filter(function (t) { return /^\d+$/.test(String(t)); })));
    });
    post({ type: "eyny-userscript-hello", version: VERSION });
    deliver(KEY_PENDING, "eyny-reader-import");
    deliver(KEY_CRAWL, "eyny-reader-crawl");
  }
  function deliver(key, type) {
    function post(msg) { window.postMessage(msg, location.origin); }
    gmGet(key, "").then(function (raw) {
      if (!raw) return;
      var payload;
      try { payload = JSON.parse(raw); } catch (e) { gmDelete(key); return; }
      var acked = false, tries = 0;
      function onAck(e) {
        var d = e.data;
        if (e.origin !== location.origin || !d || d.type !== "eyny-reader-import-ack") return;
        if (String(d.importId) !== String(payload.importId)) return;
        acked = true;
        window.removeEventListener("message", onAck);
        gmDelete(key);
      }
      window.addEventListener("message", onAck);
      /* the reader ignores repeats of the same importId, so retrying
         until it answers is safe */
      (function send() {
        if (acked || tries++ >= 8) return;
        post({ type: type, from: "userscript", payload: payload });
        setTimeout(send, 800);
      })();
    });
  }

  /* =================== EYNY pages =================== */
  function initEyny() {
    if (typeof GM_registerMenuCommand === "function") {
      GM_registerMenuCommand("設定閱讀器網址", setReaderUrl);
    }
    if (document.getElementById("eynyReaderGo")) return;
    if (document.getElementById("postlist") || document.querySelector(".t_f")) {
      addFloatingButton("📖 擷取小說", extract);
    } else if (isListPage(document)) {
      addFloatingButton("🔍 爬這個版", crawl);
    }
  }
  function addFloatingButton(label, action) {
    var b = document.createElement("button");
    b.id = "eynyReaderGo";
    b.type = "button";
    b.textContent = label;
    b.style.cssText =
      "position:fixed;right:16px;bottom:calc(20px + env(safe-area-inset-bottom, 0px));" +
      "z-index:2147483646;background:#b3402a;color:#fdf3ec;border:0;border-radius:999px;" +
      "padding:12px 18px;min-height:46px;font:700 15px/1.2 sans-serif;cursor:pointer;" +
      "box-shadow:0 6px 18px rgba(0,0,0,.3)";
    b.addEventListener("click", function () {
      if (b.disabled) return;
      b.disabled = true;
      b.style.opacity = ".6";
      Promise.resolve(action()).then(function () {
        b.disabled = false;
        b.style.opacity = "";
      });
    });
    document.body.appendChild(b);
  }

  function setReaderUrl() {
    gmGet(KEY_READER, DEFAULT_READER_URL).then(function (cur) {
      var v = prompt("閱讀器網址（擷取完會跳到這裡）。留空就用預設網址。", cur || DEFAULT_READER_URL);
      if (v == null) return;
      v = v.trim() || DEFAULT_READER_URL;
      if (!/^https?:\/\//i.test(v)) { alert("網址要以 https:// 開頭。"); return; }
      gmSet(KEY_READER, v);
    });
  }

  /* ---------- overlay ---------- */
  var overlay, statusEl, actionBtn, cancelled;
  function openOverlay(titleText) {
    overlay = document.createElement("div");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;background:rgba(16,29,27,.72);" +
      "display:flex;align-items:center;justify-content:center;padding:20px;font-family:sans-serif";
    var card = document.createElement("div");
    card.style.cssText =
      "background:#f6efdd;color:#2c2620;border-radius:16px;padding:26px 24px;max-width:380px;" +
      "width:92vw;text-align:center;box-shadow:0 18px 50px rgba(0,0,0,.4)";
    var head = document.createElement("div");
    head.style.cssText = "font-size:19px;font-weight:700;margin-bottom:10px";
    head.textContent = titleText || "擷取小說中";
    statusEl = document.createElement("div");
    statusEl.style.cssText = "font-size:14.5px;line-height:1.8;color:#5c5344;white-space:pre-line";
    actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.style.cssText =
      "margin-top:18px;border:1.5px solid #c9b98f;background:none;color:#5c5344;" +
      "border-radius:10px;padding:10px 22px;font-size:14.5px;min-height:44px;cursor:pointer";
    card.appendChild(head);
    card.appendChild(statusEl);
    card.appendChild(actionBtn);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    cancelled = false;
    setAction("取消", function () { cancelled = true; setStatus("取消中…"); });
  }
  function setStatus(s) { statusEl.textContent = s; }
  function setAction(label, fn) { actionBtn.textContent = label; actionBtn.onclick = fn; }
  function closeOverlay() { if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay); }
  function fail(msg) { setStatus(msg); setAction("關閉", closeOverlay); }

  /* ---------- parsing (Discuz thread markup) ---------- */
  function nodeText(node) {
    var clone = node.cloneNode(true), list, i;
    list = clone.querySelectorAll("script,style,iframe,object,embed,form,button,img,.pstatus,.modact,.ignore_js_op,.attach_nopermission,.tattl");
    for (i = 0; i < list.length; i++) if (list[i].parentNode) list[i].parentNode.removeChild(list[i]);
    list = clone.querySelectorAll("br");
    for (i = 0; i < list.length; i++) list[i].parentNode.replaceChild(document.createTextNode("\n"), list[i]);
    list = clone.querySelectorAll("p,div,li,tr,h1,h2,h3,h4,blockquote");
    for (i = 0; i < list.length; i++) list[i].appendChild(document.createTextNode("\n"));
    return clone.textContent || "";
  }
  function parseDoc(doc) {
    var titleEl = doc.getElementById("thread_subject") || doc.querySelector("h1");
    var title = titleEl ? titleEl.textContent.replace(/\s+/g, " ").trim() : "";
    if (!title && doc.title) {
      title = doc.title.replace(/\s*[-|_]+\s*伊莉.*$/, "").replace(/\s*[-|_]+\s*EYNY.*$/i, "").trim();
    }
    var els = [], list = doc.getElementById("postlist"), i, el;
    if (list) {
      for (i = 0; i < list.children.length; i++) {
        el = list.children[i];
        if (el.id && el.id.indexOf("post_") === 0) els.push(el);
      }
    }
    if (!els.length) {
      var tfs = doc.querySelectorAll(".t_f");
      for (i = 0; i < tfs.length; i++) {
        el = tfs[i].closest("[id^='post_']") || tfs[i];
        if (els.indexOf(el) < 0) els.push(el);
      }
    }
    var posts = [];
    els.forEach(function (el) {
      var content = el.querySelector(".t_f, .t_fsz, .message") || (el.classList.contains("t_f") ? el : null);
      if (!content) return;
      var author = "", cands = el.querySelectorAll(".xw1, .authi a"), k;
      for (k = 0; k < cands.length; k++) {
        if (cands[k].textContent.trim()) { author = cands[k].textContent.trim(); break; }
      }
      var text = nodeText(content);
      if (text.replace(/\s/g, "").length < 10) return;
      posts.push({ author: author, text: text });
    });
    var next = doc.querySelector(".pg a.nxt, a.nxt");
    return { title: title, posts: posts, nextUrl: next ? next.getAttribute("href") : null };
  }

  /* ---------- paging ---------- */
  function fetchDoc(url) {
    return fetch(url, { credentials: "include" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    }).then(function (html) {
      return new DOMParser().parseFromString(html, "text/html");
    });
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function collectAll(threadUrl) {
    var all = [], title = "", seen = {}, page = 0, partial = "", doc = document, url = threadUrl;
    /* always start from page 1, even when run mid-thread, so early
       floors are not silently missing */
    var firstUrl = threadUrl.replace(/([?&]page=)\d+/, "$11").replace(/-(\d+)-\d+-(\d+)\.html$/, "-$1-1-$2.html");
    if (firstUrl !== threadUrl) {
      try { doc = await fetchDoc(firstUrl); url = firstUrl; } catch (e) { doc = document; }
    }
    seen[url] = true;
    while (true) {
      var data = parseDoc(doc);
      if (!title) title = data.title;
      all = all.concat(data.posts);
      page++;
      setStatus("已抓第 " + page + " 頁（共 " + all.length + " 樓）" + (data.nextUrl ? "，繼續翻頁中…" : "，整理中…"));
      if (cancelled || !data.nextUrl || page >= 200) break;
      var next = new URL(data.nextUrl, url).href;
      if (seen[next]) break;
      seen[next] = true;
      await sleep(300);
      try {
        doc = await fetchDoc(next);
        url = next;
      } catch (err) {
        partial = "第 " + (page + 1) + " 頁抓取失敗（" + ((err && err.message) || "網路錯誤") + "），先匯入已抓到的部分。";
        break;
      }
    }
    return { posts: all, title: title, partial: partial };
  }

  var LOGIN_RE = /(您需要先登入|需要登入後|登入後才能|登入後查看|請先登入|本帖隱藏的內容需要|回覆後可見|回復後可見)/;

  async function extract() {
    openOverlay();
    setStatus("開始擷取…");
    var threadUrl = location.href.split("#")[0];
    try {
      var res = await collectAll(threadUrl);
      /* original poster = author with the most text overall; the reader
         sorts the author's short notes into an appendix itself */
      var totals = {}, op = "", best = -1;
      res.posts.forEach(function (p) {
        if (!p.author) return;
        totals[p.author] = (totals[p.author] || 0) + p.text.length;
        if (totals[p.author] > best) { best = totals[p.author]; op = p.author; }
      });
      var chosen = op ? res.posts.filter(function (p) { return p.author === op; }) : res.posts;
      if (!chosen.length) chosen = res.posts;
      var seenText = {}, texts = [];
      chosen.forEach(function (p) { if (!seenText[p.text]) { seenText[p.text] = 1; texts.push(p.text); } });
      var joined = texts.join("\n").replace(/\s/g, "");
      if (cancelled && !texts.length) { closeOverlay(); return; }
      if (!texts.length || joined.length < 100 || (LOGIN_RE.test(joined) && joined.length < 600)) {
        fail("沒抓到正文——這篇可能需要登入或回覆才能看。\n請確認這個瀏覽器已登入 EYNY、原頁面看得到文章內容，再按一次。");
        return;
      }
      var note = res.partial || (cancelled ? "已停止翻頁，先匯入抓到的部分。" : "");
      await handOff({
        type: "eyny-reader-import", version: 1, importId: Date.now(),
        title: res.title || document.title, author: op, sourceUrl: threadUrl,
        posts: texts, note: note
      }, KEY_PENDING, "擷取完成（共 " + texts.length + " 樓），正在送到閱讀器…");
    } catch (err) {
      fail("擷取中斷了（" + ((err && err.message) || "網路錯誤") + "）。請重新整理頁面後再按一次。");
    }
  }

  /* =================== EYNY list page: crawl ===================
     Reads up to N list pages, then the first page of every thread for
     its opening text, one request a second, and stops on a refusal
     (403 / 429 / 503 or a challenge page) so the account is not
     hammered. Threads the reader already holds (it reports their ids)
     are not fetched again. */
  function isListPage(doc) {
    return !!(doc.getElementById("threadlisttableid") ||
      doc.querySelector("tbody[id^='normalthread_']") ||
      /[?&]mod=forumdisplay|\/forum-\d+-\d+\.html/.test(location.href));
  }
  function tidOf(href) {
    var m = String(href || "").match(/[?&]tid=(\d+)/) || String(href || "").match(/thread-(\d+)-/);
    return m ? m[1] : "";
  }
  function fidOf(href) {
    var m = String(href || "").match(/[?&]fid=(\d+)/) || String(href || "").match(/forum-(\d+)-/);
    return m ? m[1] : "";
  }
  function numOf(s) {
    var m = String(s || "").replace(/,/g, "").match(/\d+/);
    return m ? Number(m[0]) : null;
  }
  function boardOf(doc, url) {
    var h = doc.querySelector(".bm_h h1 a, .bm_h h1, #ct h1 a, #ct h1");
    var name = h ? h.textContent.replace(/\s+/g, " ").trim() : "";
    if (!name) name = (doc.title || "").split(/\s+[-|_]\s+/)[0].trim();
    return { name: name || "未命名版面", url: url, fid: fidOf(url) };
  }
  function parseList(doc, baseUrl) {
    var items = [];
    doc.querySelectorAll("tbody[id^='normalthread_']").forEach(function (row) {
      var a = row.querySelector("a.xst") || row.querySelector("th a[href*='viewthread'], th a[href*='thread-']");
      if (!a) return;
      var url = new URL(a.getAttribute("href"), baseUrl).href;
      var tid = tidOf(url) || ((row.id.match(/\d+/) || [""])[0]);
      if (!tid) return;
      var by = row.querySelector("td.by");
      var cite = by && (by.querySelector("cite a") || by.querySelector("cite"));
      var dateEl = by && (by.querySelector("em span[title]") || by.querySelector("em span") || by.querySelector("em"));
      var numTd = row.querySelector("td.num");
      var typeEl = row.querySelector("th em a");
      items.push({
        tid: tid,
        title: a.textContent.replace(/\s+/g, " ").trim(),
        url: url,
        author: cite ? cite.textContent.trim() : "",
        date: dateEl ? (dateEl.getAttribute("title") || dateEl.textContent || "").trim() : "",
        replies: numTd ? numOf((numTd.querySelector("a") || numTd).textContent) : null,
        views: numTd && numTd.querySelector("em") ? numOf(numTd.querySelector("em").textContent) : null,
        category: typeEl ? typeEl.textContent.replace(/[\[\]]/g, "").trim() : ""
      });
    });
    if (!items.length) {
      /* unfamiliar markup: any link that looks like a thread */
      var seen = {};
      doc.querySelectorAll("a[href*='viewthread'], a[href*='thread-']").forEach(function (a) {
        var url = new URL(a.getAttribute("href"), baseUrl).href;
        var tid = tidOf(url), title = a.textContent.replace(/\s+/g, " ").trim();
        if (!tid || seen[tid] || title.length < 4 || /^\d+$/.test(title)) return;
        seen[tid] = 1;
        items.push({ tid: tid, title: title, url: url, author: "", date: "", replies: null, views: null, category: "" });
      });
    }
    var next = doc.querySelector(".pg a.nxt, a.nxt");
    var nextHref = next ? next.getAttribute("href") : null;
    var pbn = doc.getElementById("autopbn");
    if (!nextHref && pbn && pbn.getAttribute("rel")) nextHref = pbn.getAttribute("rel");
    return { items: items, nextUrl: nextHref ? new URL(nextHref, baseUrl).href : null };
  }
  function isChallenge(doc) {
    return /just a moment|attention required|cloudflare/i.test(doc.title || "");
  }
  /* The opening of a thread: the original poster's posts on page 1
     (a first post that is only a synopsis is followed by chapter 1),
     paragraphs kept, up to TEXT_LEN characters. The reader works out
     the synopsis and the first chapter from it. */
  function openingOf(doc) {
    var posts = parseDoc(doc).posts, op = posts.length ? posts[0].author : "", parts = [], size = 0;
    posts.forEach(function (p, i) {
      if (size >= TEXT_LEN || (i > 0 && (!op || p.author !== op))) return;
      var t = p.text.split("\n").map(function (line) {
        return line.replace(/本帖最後由.{0,40}?編輯/g, "").replace(/[ \t\u3000\u00a0]+/g, " ").trim();
      }).filter(Boolean).join("\n");
      if (t) { parts.push(t); size += t.length; }
    });
    var text = parts.join("\n").slice(0, TEXT_LEN);
    var flat = text.replace(/\s+/g, "");
    var bodyText = (doc.body && doc.body.textContent) || "";
    var hidden = !flat || (flat.length < 200 && LOGIN_RE.test(flat)) || (!posts.length && LOGIN_RE.test(bodyText));
    return { text: hidden && flat.length < 40 ? "" : text, hidden: !!hidden };
  }
  function refusal(err) {
    var m = String((err && err.message) || "").match(/HTTP (403|429|503)/);
    return m ? m[1] : "";
  }

  async function crawl() {
    var input = prompt("要爬幾頁列表？（1～50 頁。每頁約 30～50 篇，大約每秒抓 1 篇）", "10");
    if (input == null) return;
    var maxPages = Math.max(1, Math.min(50, parseInt(input, 10) || 10));
    openOverlay("爬文中");
    var known = {};
    try {
      JSON.parse(await gmGet(KEY_KNOWN, "[]")).forEach(function (t) { known[t] = 1; });
    } catch (e) { known = {}; }
    var listUrl = location.href.split("#")[0];
    var board = boardOf(document, listUrl);
    var items = [], seenTid = {}, page = 0, doc = document, url = listUrl, stop = "";

    /* 1. list pages */
    while (true) {
      var data = parseList(doc, url);
      data.items.forEach(function (it) {
        if (!seenTid[it.tid]) { seenTid[it.tid] = 1; items.push(it); }
      });
      page++;
      setStatus("讀列表第 " + page + " / " + maxPages + " 頁，找到 " + items.length + " 篇");
      if (cancelled || !data.nextUrl || page >= maxPages) break;
      await sleep(CRAWL_DELAY);
      try {
        doc = await fetchDoc(data.nextUrl);
        url = data.nextUrl;
        if (isChallenge(doc)) { stop = "EYNY 要求驗證，先停在列表第 " + page + " 頁。"; break; }
      } catch (err) {
        stop = refusal(err)
          ? "EYNY 拒絕了請求（HTTP " + refusal(err) + "），先停在列表第 " + page + " 頁。"
          : "列表第 " + (page + 1) + " 頁讀取失敗，先用已讀到的。";
        break;
      }
    }
    if (!items.length) {
      fail("這一頁找不到文章列表。請在 EYNY 版面的文章列表頁再按一次。");
      return;
    }

    /* 2. the opening of each thread the reader does not have yet */
    var got = {};
    var todo = items.filter(function (it) { return !known[it.tid]; });
    var cached = items.length - todo.length, failed = 0, started = Date.now();
    for (var i = 0; i < todo.length && !cancelled && !stop; i++) {
      var left = todo.length - i;
      var per = i ? (Date.now() - started) / i : CRAWL_DELAY + 500;
      setStatus("抓文章開頭 " + (i + 1) + " / " + todo.length +
        (cached ? "（另有 " + cached + " 篇已抓過）" : "") +
        "\n約剩 " + Math.max(1, Math.round(left * per / 60000)) + " 分鐘，請停在這個分頁");
      try {
        var tdoc = await fetchDoc(todo[i].url);
        if (isChallenge(tdoc)) { stop = "EYNY 要求驗證，先停下來。"; break; }
        got[todo[i].tid] = openingOf(tdoc);
      } catch (err) {
        if (refusal(err)) { stop = "EYNY 拒絕了請求（HTTP " + refusal(err) + "），先停下來。"; break; }
        failed++;
      }
      if (i < todo.length - 1) await sleep(CRAWL_DELAY);
    }

    /* threads the reader already holds go without text ("known"):
       it keeps what it has and only refreshes titles and counts */
    var entries = items.map(function (it) {
      var c = got[it.tid], e = {
        tid: it.tid, title: it.title, url: it.url, author: it.author, date: it.date,
        replies: it.replies, views: it.views, category: it.category
      };
      if (c) { e.text = c.text; e.hidden = c.hidden; }
      else if (known[it.tid]) e.known = true;
      return e;
    });
    var notes = [];
    if (stop) notes.push(stop);
    else if (cancelled) notes.push("已停止，先存抓到的部分。");
    if (failed) notes.push(failed + " 篇沒抓到內容，下次爬會再試。");
    await handOff({
      type: "eyny-crawl", version: 2, importId: Date.now(),
      board: board, entries: entries, note: notes.join("")
    }, KEY_CRAWL, "爬文完成（共 " + entries.length + " 篇），正在送到閱讀器…");
  }

  /* ---------- hand-off to the reader ---------- */
  async function handOff(payload, key, message) {
    var readerUrl = (await gmGet(KEY_READER, DEFAULT_READER_URL)) || DEFAULT_READER_URL;
    /* only reader pages in @match run this script and can pick the
       payload up from script storage */
    if (readerUrl.indexOf(DEFAULT_READER_URL) === 0) {
      try {
        setStatus(message);
        await gmSet(key, JSON.stringify(payload));
        location.assign(readerUrl);
        return;
      } catch (e) { /* storage full or unavailable: use the clipboard */ }
    }
    clipboardHandOff(payload, readerUrl);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
    }
    return legacyCopy(text);
  }
  function legacyCopy(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
    return ok ? Promise.resolve() : Promise.reject(new Error("copy failed"));
  }
  function clipboardHandOff(payload, readerUrl) {
    var text = JSON.stringify(payload);
    function go() { location.assign(readerUrl.split("#")[0] + "#import-paste"); }
    setStatus("擷取完成，正在複製並前往閱讀器…");
    copyText(text).then(go).catch(function () {
      /* clipboard writes need a fresh tap after the long extraction */
      var count = (payload.posts || payload.entries || []).length;
      setStatus("完成（共 " + count + (payload.entries ? " 篇" : " 樓") + "）。\n按下面按鈕複製資料並前往閱讀器。");
      setAction("複製並前往閱讀器", function () {
        copyText(text).then(go).catch(function () {
          fail("瀏覽器擋下了自動複製。請長按下面文字框全選複製，再到閱讀器「貼文字」分頁貼上匯入。");
          var ta = document.createElement("textarea");
          ta.value = text;
          ta.style.cssText = "width:300px;max-width:78vw;height:120px;margin-top:14px;font-size:12px";
          overlay.firstChild.appendChild(ta);
          ta.focus();
          ta.select();
        });
      });
    });
  }
})();
