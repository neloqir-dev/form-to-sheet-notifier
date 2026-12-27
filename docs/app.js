// 受付フォームの画面。
// 送信先(config.js の FORM_ENDPOINT)が空なら「デモ」として動き、入力内容はどこにも送信しない。
// デモでは、スプレッドシート側と同じ判断(logic.js)をこの画面の中で行い、お店の側で起きることを表示する。
(function () {
  "use strict";

  var Logic = window.FormLogic;
  var endpoint = (window.FORM_ENDPOINT || "").trim();
  var settings = Logic.settingsWith(window.FORM_SETTINGS);
  var isDemo = !endpoint;
  var DAYS_SHOWN = 14;
  var DESK_SHOWN = 6;
  var WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
  var COL = {};
  Logic.HEADERS.forEach(function (name, index) { COL[name] = index; });

  var form = document.getElementById("form");
  var state = { date: "", party: "", time: "", pending: null, newReceipt: "", desk: { status: Logic.STATUS_NEW, kind: "", q: "", all: false } };
  var demoRows = [];

  function $(id) { return document.getElementById(id); }
  function pad(n) { return ("0" + n).slice(-2); }
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function pressed(nodes, test) {
    Array.prototype.forEach.call(nodes, function (node) { node.setAttribute("aria-pressed", String(test(node))); });
  }

  // 日本時間の「今日」と「現在時刻」
  // 送信先をつないだとき(本番)は、仕組みの説明をやめて、お店のページとして見せる
  function showAsShopPage() {
    var title = settings.shopName + " ご予約・お問い合わせ";
    document.title = title;
    $("page-title").textContent = title;
    $("page-lead").textContent = "ご希望の内容を入力して、送信してください。受付の確認メールをお送りします。";
    var description = document.querySelector('meta[name="description"]');
    if (description) description.setAttribute("content", settings.shopName + "のご予約・お問い合わせを受け付けるページです。");
    $("guest-label").hidden = true;
    $("shop-name").hidden = true;
    $("guest-title-rest").textContent = "ご予約・お問い合わせの内容";
    $("demo-footer").hidden = true;
  }

  function nowInJapan() {
    var d = new Date(Date.now() + 9 * 60 * 60 * 1000);
    var day = d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
    return { today: day, stamp: day + " " + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) };
  }
  var today = nowInJapan().today;

  function isClosed(date) { return settings.closedWeekdays.indexOf(Logic.weekday(date)) !== -1; }
  function openDays(count) {
    var days = [];
    for (var i = 1; days.length < count && i < 60; i++) { // 明日から(今日は、過ぎた時刻があるため)
      var day = Logic.addDays(today, i);
      if (!isClosed(day)) days.push(day);
    }
    return days;
  }

  // ---------- デモの表に最初から入れておく、架空の受付 ----------
  function seedDemoRows() {
    var yesterday = Logic.addDays(today, -1);
    var twoDaysAgo = Logic.addDays(today, -2);
    var days = openDays(10);
    var add = function (stamp, raw) {
      var input = Logic.normalize(raw);
      var receipt = Logic.makeReceiptNumber(input.type, stamp.slice(0, 10), demoRows);
      demoRows.push(Logic.buildRow(input, receipt, stamp));
    };

    // 予約のうまり具合を作る(毎回同じ並びになるよう、決まった順の乱数を使う)
    var seed = 20261130;
    var random = function () { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    var family = ["見本", "架空", "試験", "例題", "仮名", "標本", "模擬", "練習"];
    var given = ["花子", "次郎", "三郎", "四季", "五月", "六花", "七海", "八雲"];
    var slots = Logic.timeSlots(settings);
    var count = 0;
    days.forEach(function (day, index) {
      // 3日目は満席の日、4日目は残りわずかの日にする
      var rate = index === 2 ? 1 : index === 3 ? 0.86 : index < 6 ? 0.16 : 0.06;
      slots.forEach(function (time) {
        for (var seat = 0; seat < settings.slotCapacity; seat++) {
          if (random() >= rate) continue;
          count++;
          add((count % 2 ? twoDaysAgo : yesterday) + " " + pad(9 + (count % 10)) + ":" + pad((count * 7) % 60), {
            type: "予約", name: family[count % 8] + " " + given[(count * 3) % 8], email: "guest" + count + "@example.com",
            phone: count % 3 ? "090-0000-" + ("000" + count).slice(-4) : "", date: day, time: time,
            party: String(1 + (count % 4)), message: count % 5 === 0 ? "窓側の席を希望します" : count % 7 === 0 ? "アレルギー: えび" : ""
          });
        }
      });
    });
    add(twoDaysAgo + " 15:42", { type: "問い合わせ", name: "架空 次郎", email: "jiro@example.com", phone: "", message: "駐車場はありますか?" });
    add(yesterday + " 20:11", { type: "問い合わせ", name: "仮名 五月", email: "satsuki@example.com", phone: "090-0000-0005", message: "貸し切りは何名から可能でしょうか。" });
    // 多くは「対応済み」にしておき、未対応を少しだけ残す
    demoRows.forEach(function (row, index) { if (index % 5 !== 0) row[COL["対応状況"]] = Logic.STATUS_DONE; });
    demoRows[demoRows.length - 1][COL["対応状況"]] = Logic.STATUS_NEW; // 返事をしていない問い合わせの例
  }

  // ---------- お客様の画面:日にち・人数・時間 ----------
  var SYMBOL = { open: "◎", few: "△", full: "×", closed: "休", ended: "−" };
  var WORD = { open: "空きあり", few: "残りわずか", full: "満席", closed: "定休日", ended: "今日の受付は終了" };

  function renderDays() {
    var box = $("days");
    box.textContent = "";
    for (var i = 0; i < DAYS_SHOWN; i++) {
      var date = Logic.addDays(today, i);
      var info = Logic.dayStatus(isDemo ? demoRows : [], date, today, settings, nowInJapan().stamp);
      var p = date.split("-").map(Number);
      var wd = Logic.weekday(date);
      var button = el("button", "day day-" + info.status + (wd === 6 ? " is-sat" : wd === 0 ? " is-sun" : ""));
      button.type = "button";
      button.setAttribute("aria-pressed", String(date === state.date));
      button.appendChild(el("span", "day-week", i === 0 ? "今日" : WEEKDAYS[wd]));
      button.appendChild(el("span", "day-num", (p[2] === 1 || i === 0 ? p[1] + "/" : "") + p[2]));
      // 本番(送信先あり)では、うまり具合はこの画面では分からないので、定休日だけを示す
      var showSymbol = isDemo || info.status === "closed" || info.status === "ended";
      button.appendChild(el("span", "day-sym", showSymbol ? SYMBOL[info.status] : ""));
      button.setAttribute("aria-label", Logic.prettyDate(date) + (showSymbol ? " " + WORD[info.status] : ""));
      if (info.status === "closed" || info.status === "full" || info.status === "ended") button.disabled = true;
      else (function (d) {
        button.addEventListener("click", function () {
          state.date = d;
          state.time = "";
          renderDays();
          renderTimes();
        });
      })(date);
      box.appendChild(button);
    }
    $("legend").hidden = !isDemo;
  }

  function renderParty() {
    var box = $("party");
    box.textContent = "";
    for (var n = 1; n <= settings.maxPartySize; n++) {
      var button = el("button", "pill", n + "名");
      button.type = "button";
      button.setAttribute("aria-pressed", String(String(n) === state.party));
      (function (value) {
        button.addEventListener("click", function () { state.party = String(value); renderParty(); });
      })(n);
      box.appendChild(button);
    }
    $("party-note").textContent = (settings.maxPartySize + 1) + "名以上のご予約は、「問い合わせる」からご相談ください。";
  }

  function renderTimes() {
    var box = $("times");
    box.textContent = "";
    if (!state.date) { $("times-note").textContent = "日にちを選ぶと、空いている時間が出ます。"; return; }
    var open = 0;
    Logic.slotList(isDemo ? demoRows : [], state.date, settings, nowInJapan().stamp).forEach(function (slot) {
      var button = el("button", "pill", slot.time);
      button.type = "button";
      button.setAttribute("aria-pressed", String(slot.time === state.time));
      if (slot.left === 0) {
        button.disabled = true;
        var why = slot.past ? "受付終了" : "満席";
        button.appendChild(el("small", "", why));
        button.setAttribute("aria-label", slot.time + " " + why);
      } else {
        open++;
        if (isDemo && slot.left === 1) button.appendChild(el("small", "", "残り1組"));
        (function (time) {
          button.addEventListener("click", function () { state.time = time; renderTimes(); });
        })(slot.time);
      }
      box.appendChild(button);
    });
    $("times-note").textContent = Logic.prettyDate(state.date) + (isDemo ? "は、" + open + "の時間が空いています。" : "の時間を選んでください。");
  }

  function isReservation() { return form.elements.type.value === Logic.TYPE_RESERVATION; }

  function updateType() {
    var reservation = isReservation();
    $("reservation-fields").hidden = !reservation;
    $("message-label").textContent = reservation ? "ご要望" : "お問い合わせの内容";
    $("message-optional").hidden = !reservation;
    $("message-required").hidden = reservation;
    $("message-note").textContent = reservation ? "アレルギーや、席のご希望があればお書きください。" : "ご質問の内容をお書きください。";
  }

  function readForm() {
    var reservation = isReservation();
    return {
      type: form.elements.type.value,
      name: form.elements.name.value,
      email: form.elements.email.value,
      phone: form.elements.phone.value,
      date: reservation ? state.date : "",
      time: reservation ? state.time : "",
      party: reservation ? state.party : "",
      message: form.elements.message.value,
      website: form.elements.website.value
    };
  }

  var FIELDS = ["type", "date", "party", "time", "name", "email", "phone", "message"];
  var FOCUS = { date: "#days button:not(:disabled)", party: "#party button", time: "#times button:not(:disabled)" };

  function showErrors(errors) {
    var first = null;
    FIELDS.forEach(function (name) {
      var message = errors[name];
      var box = $("error-" + name);
      box.textContent = message || "";
      box.hidden = !message;
      var input = FOCUS[name] ? null : form.elements[name];
      if (input && input.setAttribute) {
        if (message) { input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", "error-" + name); }
        else { input.removeAttribute("aria-invalid"); input.removeAttribute("aria-describedby"); }
      }
      if (message && !first) first = FOCUS[name] ? document.querySelector(FOCUS[name]) : input;
    });
    if (first && first.focus) first.focus();
  }

  function showNotice(box, text, ok) {
    box.textContent = text;
    box.className = "notice " + (ok ? "notice-ok" : "notice-ng");
    box.hidden = false;
  }

  // ---------- 入力 → 確認 → 完了 ----------
  function showStage(stage) {
    form.hidden = stage !== "input";
    $("confirm").hidden = stage !== "confirm";
    $("done").hidden = stage !== "done";
    Array.prototype.forEach.call($("stages").children, function (li) {
      if (li.dataset.stage === stage) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    });
    var target = stage === "confirm" ? $("confirm") : stage === "done" ? $("done") : null;
    if (target) target.focus({ preventScroll: true });
    $("guest-title").scrollIntoView({ block: "start", behavior: "smooth" });
  }

  function showConfirm(input) {
    var list = $("confirm-list");
    list.textContent = "";
    var reservation = input.type === Logic.TYPE_RESERVATION;
    [["ご用件", input.type]]
      .concat(reservation ? [["日時", Logic.prettyDate(input.date) + " " + input.time], ["人数", input.party + "名"]] : [])
      .concat([["お名前", input.name], ["メールアドレス", input.email], ["電話番号", input.phone || "入力なし"],
        [reservation ? "ご要望" : "お問い合わせの内容", input.message || "入力なし"]])
      .forEach(function (pair) {
        var div = el("div");
        div.appendChild(el("dt", "", pair[0]));
        div.appendChild(el("dd", "", pair[1]));
        list.appendChild(div);
      });
    $("confirm-notice").hidden = true;
    showStage("confirm");
  }

  function showDone(receipt, type, noMail) {
    $("ticket-number").textContent = receipt || "受け付けました";
    $("ticket-note").textContent = type === Logic.TYPE_RESERVATION ? "ご予約を受け付けました" : "お問い合わせを受け付けました";
    var next = $("next");
    next.textContent = "";
    (type === Logic.TYPE_RESERVATION
      ? ["確認のメールが、すぐに届きます。", "お店に通知が届き、予約の表に記録されます。", "当日の朝、お店の「今日の予約」に載ります。"]
      : ["確認のメールが、すぐに届きます。", "お店に通知が届き、受付の表に記録されます。", "返事がまだの問い合わせは、毎朝お店に知らされます。"]
    ).forEach(function (text, index) {
      if (index === 0 && noMail) text = "確認のメールは送れませんでした。受付番号を控えてください。";
      next.appendChild(el("li", "", text));
    });
    form.reset();
    form.elements.type.value = type;
    state.date = state.party = state.time = "";
    state.pending = null;
    $("notice").hidden = true;
    updateType();
    renderDays();
    renderParty();
    renderTimes();
    showStage("done");
  }

  function backToInput(errors, message) {
    showStage("input");
    showErrors(errors || {});
    if (message) showNotice($("notice"), message, false);
  }

  function sendDemo(raw) {
    var now = nowInJapan();
    var result = Logic.decide(raw, demoRows, now.today, now.stamp, settings);
    if (result.status === "invalid" || result.status === "full" || result.status === "limited") {
      backToInput(result.errors, result.errors.form || "入力内容をご確認ください。");
      return;
    }
    if (result.status === "duplicate") {
      showNotice($("confirm-notice"), "同じ内容をすでに受け付けています(二重送信として扱い、記録は増やしません)。", true);
      return;
    }
    if (result.status === "spam") { showDone("", raw.type); return; } // 実際の動作と同じく、自動投稿には手がかりを与えない
    demoRows.push(result.row);
    state.newReceipt = result.receipt;
    state.desk = { status: Logic.STATUS_NEW, kind: "", q: "", all: false };
    $("desk-search").value = "";
    renderShop();
    showOutcome(result);
    showDone(result.receipt, result.input.type, result.mailHeld);
    playFlow();
  }

  function sendReal(raw) {
    var button = $("send");
    button.disabled = true;
    showNotice($("confirm-notice"), "送信しています。", true);
    // text/plain で送ると、ブラウザの事前確認(プリフライト)が不要になり、Apps Script で受け取れる
    return fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(raw),
      redirect: "follow"
    }).then(function (response) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    }).then(function (result) {
      if (result.ok) { showDone(result.receipt, raw.type, result.mailed === false); return; }
      var errors = result.errors || {};
      backToInput(errors, errors.form || errors.time || errors.date || "入力内容をご確認ください。");
    }).catch(function () {
      showNotice($("confirm-notice"), "送信に失敗しました。通信の状態を確認して、もう一度お試しください。", false);
    }).then(function () { button.disabled = false; });
  }

  // ---------- お店の側 ----------
  function rowText(row, name) { return row[COL[name]]; }

  function deskRows() {
    var q = state.desk.q.trim().toLowerCase();
    return demoRows.slice().reverse().filter(function (row) {
      if (state.desk.status && rowText(row, "対応状況") !== state.desk.status) return false;
      if (state.desk.kind && rowText(row, "種別") !== state.desk.kind) return false;
      return !q || (rowText(row, "お名前") + rowText(row, "受付番号")).toLowerCase().indexOf(q) !== -1;
    });
  }

  function renderDesk() {
    var count = function (status) { return demoRows.filter(function (row) { return !status || rowText(row, "対応状況") === status; }).length; };
    $("n-new").textContent = String(count(Logic.STATUS_NEW));
    $("n-done").textContent = String(count(Logic.STATUS_DONE));
    $("n-all").textContent = String(count(""));
    pressed($("status-tabs").children, function (b) { return b.dataset.status === state.desk.status; });
    pressed($("type-tabs").children, function (b) { return b.dataset.kind === state.desk.kind; });

    var rows = deskRows();
    var list = $("tickets");
    list.textContent = "";
    (state.desk.all ? rows : rows.slice(0, DESK_SHOWN)).forEach(function (row) {
      var reservation = rowText(row, "種別") === Logic.TYPE_RESERVATION;
      var done = rowText(row, "対応状況") === Logic.STATUS_DONE;
      var li = el("li", "slip" + (rowText(row, "受付番号") === state.newReceipt ? " is-new" : "") + (done ? " is-done" : ""));
      li.appendChild(el("span", "slip-no", rowText(row, "受付番号")));
      li.appendChild(el("span", "slip-kind " + (reservation ? "kind-r" : "kind-q"), rowText(row, "種別")));
      li.appendChild(el("span", "slip-name", rowText(row, "お名前") + " 様"));
      li.appendChild(el("span", "slip-what", reservation
        ? Logic.prettyDate(rowText(row, "希望日")) + " " + rowText(row, "希望時間") + " / " + rowText(row, "人数") + "名" + (rowText(row, "内容") ? " / " + rowText(row, "内容") : "")
        : rowText(row, "内容")));
      li.appendChild(el("span", "slip-at", "受付 " + rowText(row, "受付日時").slice(5).replace("-", "/")));
      var toggle = el("button", "slip-status", done ? "対応済み" : "未対応");
      toggle.type = "button";
      toggle.setAttribute("aria-label", rowText(row, "受付番号") + " を " + (done ? "未対応に戻す" : "対応済みにする"));
      toggle.addEventListener("click", function () {
        row[COL["対応状況"]] = done ? Logic.STATUS_NEW : Logic.STATUS_DONE;
        renderShop();
      });
      li.appendChild(toggle);
      list.appendChild(li);
    });
    $("desk-empty").hidden = rows.length > 0;
    var more = $("desk-more");
    more.hidden = state.desk.all || rows.length <= DESK_SHOWN;
    more.textContent = "残りの " + Math.max(0, rows.length - DESK_SHOWN) + "件も見る";

    // スプレッドシートに記録される形(いちばん新しい1件)
    var head = $("sheet-head"), body = $("sheet-body");
    head.textContent = "";
    body.textContent = "";
    Logic.HEADERS.forEach(function (name) { head.appendChild(el("th", "", name)).scope = "col"; });
    var latest = demoRows[demoRows.length - 1];
    if (latest) {
      var tr = el("tr");
      latest.forEach(function (value) { tr.appendChild(el("td", "", value)); });
      body.appendChild(tr);
    }
  }

  function renderShop() {
    renderDesk();
    var message = Logic.buildReminder(demoRows, today);
    $("reminder-box").textContent = message || "(今日は、知らせることがありません)";
  }

  function showOutcome(result) {
    $("notification").textContent = result.notification;
    $("notification-empty").hidden = true;
    var subject = $("reply-subject");
    subject.textContent = "";
    subject.appendChild(document.createTextNode("件名: "));
    subject.appendChild(el("strong", "", result.reply.subject));
    subject.hidden = false;
    $("reply-body").textContent = (result.mailHeld ? "(受付が急に増えているため、このメールは送りません)\n\n" : "") + result.reply.body;
    $("reply-empty").hidden = true;
  }

  // 送信したあと、記録 → 通知 → 返信 → 毎朝のまとめ の順に灯す(送信という操作への返事として、1回だけ動く)
  var timers = [];
  function playFlow() {
    var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    timers.forEach(clearTimeout);
    timers = [];
    var steps = Array.prototype.slice.call($("flow").children);
    steps.forEach(function (step) { step.className = ""; $(step.dataset.target).classList.remove("is-live"); });
    steps.forEach(function (step, index) {
      timers.push(setTimeout(function () {
        if (index > 0) steps[index - 1].className = "is-done";
        step.className = index === steps.length - 1 ? "is-done" : "is-active";
        $(step.dataset.target).classList.add("is-live");
      }, reduce ? 0 : 600 * index));
    });
  }

  // ---------- 受け付けない送信を、再現する ----------
  function refuse(kind) {
    var now = nowInJapan();
    var base = { type: Logic.TYPE_RESERVATION, name: "見本 太郎", email: "taro@example.com", phone: "", party: "2", message: "", website: "" };
    var raw, stamp = now.stamp, label;
    if (kind === "full") {
      var full = null;
      openDays(10).some(function (day) {
        return Logic.slotList(demoRows, day, settings, nowInJapan().stamp).some(function (slot) {
          if (slot.left === 0 && !slot.past) { full = { date: day, time: slot.time }; return true; }
          return false;
        });
      });
      raw = Object.assign({}, base, full || { date: openDays(1)[0], time: Logic.timeSlots(settings)[0] });
      label = "予約: " + Logic.prettyDate(raw.date) + " " + raw.time + "、2名";
    } else if (kind === "closed") {
      var day = today;
      for (var i = 0; i < 14 && !isClosed(day); i++) day = Logic.addDays(day, 1);
      raw = Object.assign({}, base, { date: day, time: Logic.timeSlots(settings)[2] });
      label = "予約: " + Logic.prettyDate(raw.date) + " " + raw.time + "、2名";
    } else if (kind === "duplicate") {
      var last = demoRows[demoRows.length - 1];
      raw = {
        type: rowText(last, "種別"), name: rowText(last, "お名前"), email: rowText(last, "メール"), phone: rowText(last, "電話"),
        date: rowText(last, "希望日"), time: rowText(last, "希望時間"), party: rowText(last, "人数"), message: rowText(last, "内容"), website: ""
      };
      stamp = rowText(last, "受付日時"); // 直前の受付と同じ時刻に、同じ内容がもう一度届いた、という状況
      label = "直前の受付(" + rowText(last, "受付番号") + ")と同じ内容を、すぐにもう一度";
    } else {
      raw = Object.assign({}, base, { date: openDays(2)[1], time: Logic.timeSlots(settings)[3], website: "http://spam.example" });
      label = "人には見えない欄に、文字が入った送信";
    }
    var before = demoRows.length;
    var result = Logic.decide(raw, demoRows, now.today, stamp, settings);
    var verdict = { full: "満席として断る", invalid: "入力の誤りとして断る", duplicate: "二重送信として扱う", spam: "自動投稿として捨てる", limited: "件数の上限をこえたとして断る", accepted: "受け付ける" }[result.status];
    var shown = result.status === "spam" ? "「受け付けました。」とだけ表示する(自動投稿に、手がかりを与えない)"
      : result.status === "duplicate" ? "「同じ内容をすでに受け付けています」"
      : result.errors ? "「" + (result.errors.time || result.errors.date || Object.keys(result.errors).map(function (k) { return result.errors[k]; })[0]) + "」" : "—";
    $("refuse-input").textContent = label;
    $("refuse-verdict").textContent = verdict;
    $("refuse-shown").textContent = shown;
    $("refuse-rows").textContent = before + "件のまま(記録も通知もしません)";
    $("refuse-result").hidden = false;
    pressed($("refuse-buttons").children, function (b) { return b.dataset.case === kind; });
  }

  function fillSample() {
    var reservation = isReservation();
    form.elements.name.value = "見本 太郎";
    form.elements.email.value = "taro@example.com";
    form.elements.phone.value = "090-0000-0000";
    if (reservation) {
      // 空いている最初の日と時間を選ぶ
      var picked = null;
      openDays(10).some(function (day) {
        var slot = Logic.slotList(isDemo ? demoRows : [], day, settings, nowInJapan().stamp).filter(function (s) { return s.left > 0; })[2];
        if (slot) { picked = { date: day, time: slot.time }; return true; }
        return false;
      });
      if (picked) { state.date = picked.date; state.time = picked.time; }
      state.party = "2";
      form.elements.message.value = "ベビーカーで伺います";
      renderDays();
      renderParty();
      renderTimes();
    } else {
      form.elements.message.value = "営業時間を教えてください。";
    }
  }

  function init() {
    $("shop-name").textContent = settings.shopName;
    var closed = settings.closedWeekdays.map(function (d) { return WEEKDAYS[d] + "曜"; }).join("・");
    $("form-hint").textContent = "予約の受付時間は " + settings.openTime + "〜" + settings.closeTime + (closed ? "、定休日は" + closed : "") + "です。";
    $("privacy").textContent = isDemo
      ? "この見本では、入力した内容は保存も送信もされません。実際に使うときは、お店のスプレッドシートにだけ記録します。"
      : "入力された内容は、ご予約・お問い合わせへの対応にだけ使います。";

    Array.prototype.forEach.call(form.elements.type, function (radio) { radio.addEventListener("change", updateType); });
    $("fill-sample").addEventListener("click", fillSample);
    $("fill-sample").hidden = !isDemo;
    $("see-shop").hidden = !isDemo;
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var raw = readForm();
      var input = Logic.normalize(raw);
      // 送る前に、画面側でも同じ確認をして、すぐに誤りを知らせる
      var checked = Logic.validate(input, today, settings, nowInJapan().stamp);
      if (!checked.ok && !checked.spam) {
        showErrors(checked.errors);
        showNotice($("notice"), "入力内容をご確認ください。", false);
        return;
      }
      showErrors({});
      $("notice").hidden = true;
      state.pending = raw;
      showConfirm(input);
    });
    $("back").addEventListener("click", function () { backToInput(); });
    $("again").addEventListener("click", function () { showStage("input"); });
    $("send").addEventListener("click", function () {
      if (!state.pending) return;
      if (isDemo) sendDemo(state.pending); else sendReal(state.pending);
    });

    updateType();
    $("demo-banner").hidden = !isDemo;
    $("shop").hidden = !isDemo;
    if (!isDemo) showAsShopPage();
    if (isDemo) {
      seedDemoRows();
      renderShop();
      Array.prototype.forEach.call($("status-tabs").children, function (b) {
        b.addEventListener("click", function () { state.desk.status = b.dataset.status; state.desk.all = false; renderDesk(); });
      });
      Array.prototype.forEach.call($("type-tabs").children, function (b) {
        b.addEventListener("click", function () { state.desk.kind = b.dataset.kind; state.desk.all = false; renderDesk(); });
      });
      $("desk-search").addEventListener("input", function (event) { state.desk.q = event.target.value; renderDesk(); });
      $("desk-more").addEventListener("click", function () { state.desk.all = true; renderDesk(); });
      Array.prototype.forEach.call($("refuse-buttons").children, function (b) {
        b.addEventListener("click", function () { refuse(b.dataset.case); });
      });
    } else {
      $("layout").classList.add("is-single");
    }
    renderDays();
    renderParty();
    renderTimes();
  }

  init();
})();
