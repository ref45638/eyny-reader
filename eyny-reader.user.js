// ==UserScript==
// @name         EYNY 小說擷取
// @namespace    https://ref45638.github.io/eyny-reader/
// @version      1.0.0
// @description  在 EYNY 文章頁加一顆「擷取小說」按鈕：自動翻頁抓樓主正文，直接送上 EYNY 小說閱讀器的書架。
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

  var VERSION = "1.0.0";
  var DEFAULT_READER_URL = "https://ref45638.github.io/eyny-reader/";
  var KEY_PENDING = "pendingImport";
  var KEY_READER = "readerUrl";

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
    post({ type: "eyny-userscript-hello", version: VERSION });

    gmGet(KEY_PENDING, "").then(function (raw) {
      if (!raw) return;
      var payload;
      try { payload = JSON.parse(raw); } catch (e) { gmDelete(KEY_PENDING); return; }
      var acked = false, tries = 0;
      function onAck(e) {
        var d = e.data;
        if (e.origin !== location.origin || !d || d.type !== "eyny-reader-import-ack") return;
        if (String(d.importId) !== String(payload.importId)) return;
        acked = true;
        window.removeEventListener("message", onAck);
        gmDelete(KEY_PENDING);
      }
      window.addEventListener("message", onAck);
      /* the reader ignores repeats of the same importId, so retrying
         until it answers is safe */
      (function send() {
        if (acked || tries++ >= 8) return;
        post({ type: "eyny-reader-import", from: "userscript", payload: payload });
        setTimeout(send, 800);
      })();
    });
  }

  /* =================== EYNY thread page =================== */
  function initEyny() {
    if (typeof GM_registerMenuCommand === "function") {
      GM_registerMenuCommand("設定閱讀器網址", setReaderUrl);
    }
    if (!document.getElementById("postlist") && !document.querySelector(".t_f")) return;
    if (document.getElementById("eynyReaderGo")) return;
    var b = document.createElement("button");
    b.id = "eynyReaderGo";
    b.type = "button";
    b.textContent = "📖 擷取小說";
    b.style.cssText =
      "position:fixed;right:16px;bottom:calc(20px + env(safe-area-inset-bottom, 0px));" +
      "z-index:2147483646;background:#b3402a;color:#fdf3ec;border:0;border-radius:999px;" +
      "padding:12px 18px;min-height:46px;font:700 15px/1.2 sans-serif;cursor:pointer;" +
      "box-shadow:0 6px 18px rgba(0,0,0,.3)";
    b.addEventListener("click", function () {
      if (b.disabled) return;
      b.disabled = true;
      b.style.opacity = ".6";
      extract().then(function () {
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
  function openOverlay() {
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
    head.textContent = "擷取小說中";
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
      });
    } catch (err) {
      fail("擷取中斷了（" + ((err && err.message) || "網路錯誤") + "）。請重新整理頁面後再按一次。");
    }
  }

  /* ---------- hand-off to the reader ---------- */
  async function handOff(payload) {
    var readerUrl = (await gmGet(KEY_READER, DEFAULT_READER_URL)) || DEFAULT_READER_URL;
    /* only reader pages in @match run this script and can pick the
       book up from script storage */
    if (readerUrl.indexOf(DEFAULT_READER_URL) === 0) {
      try {
        setStatus("擷取完成（共 " + payload.posts.length + " 樓），正在送到閱讀器…");
        await gmSet(KEY_PENDING, JSON.stringify(payload));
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
      setStatus("擷取完成（共 " + payload.posts.length + " 樓）。\n按下面按鈕複製擷取資料並前往閱讀器。");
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
