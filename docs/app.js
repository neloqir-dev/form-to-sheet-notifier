// 受付フォームの画面。
// 送信先(config.js の FORM_ENDPOINT)が空なら「デモ」として動き、入力内容はどこにも送信しない。
// デモでは、スプレッドシート側と同じ判断(logic.js)をこの画面の中で行い、結果を表示する。
(function () {
  "use strict";

  var Logic = window.FormLogic;
  var endpoint = (window.FORM_ENDPOINT || "").trim();
  var settings = Logic.settingsWith(window.FORM_SETTINGS);
  var isDemo = !endpoint;
  var FIELDS = ["type", "name", "email", "phone", "date", "time", "party", "message"];

  var form = document.getElementById("form");
  var demoRows = [];

  function pad(n) { return ("0" + n).slice(-2); }

  // 日本時間の「今日」と「現在時刻」
  function nowInJapan() {
    var d = new Date(Date.now() + 9 * 60 * 60 * 1000);
    var day = d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
    return { today: day, stamp: day + " " + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) };
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // 定休日を避けて、today から数えて offset 日目以降の営業日を返す
  function openDay(today, offset) {
    var day = Logic.addDays(today, offset);
    for (var i = 0; i < 7; i++) {
      var weekday = new Date(day + "T00:00:00Z").getUTCDay();
      if (settings.closedWeekdays.indexOf(weekday) === -1) return day;
      day = Logic.addDays(day, 1);
    }
    return day;
  }

  // デモの表に最初から入れておく、架空の受付
  function seedDemoRows(today) {
    var yesterday = Logic.addDays(today, -1);
    var twoDaysAgo = Logic.addDays(today, -2);
    var samples = [
      [twoDaysAgo + " 11:20", { type: "予約", name: "見本 花子", email: "hanako@example.com", phone: "090-0000-0001", date: openDay(today, 0), time: "12:00", party: "2", message: "窓側の席を希望します" }],
      [twoDaysAgo + " 15:42", { type: "問い合わせ", name: "架空 次郎", email: "jiro@example.com", phone: "", message: "駐車場はありますか?" }],
      [yesterday + " 09:05", { type: "予約", name: "試験 三郎", email: "saburo@example.com", phone: "090-0000-0003", date: openDay(today, 1), time: "18:00", party: "4", message: "" }],
      [yesterday + " 13:30", { type: "予約", name: "例題 四季", email: "shiki@example.com", phone: "", date: openDay(today, 1), time: "18:00", party: "3", message: "アレルギー: えび" }],
      [yesterday + " 20:11", { type: "問い合わせ", name: "仮名 五月", email: "satsuki@example.com", phone: "090-0000-0005", message: "貸し切りは何名から可能でしょうか。" }]
    ];
    samples.forEach(function (sample) {
      var input = Logic.normalize(sample[1]);
      var receipt = Logic.makeReceiptNumber(input.type, sample[0].slice(0, 10), demoRows);
      demoRows.push(Logic.buildRow(input, receipt, sample[0]));
    });
    demoRows[1][10] = Logic.STATUS_DONE; // 1件は「対応済み」の例にする
  }

  function renderSheet(newReceipt) {
    var head = document.getElementById("sheet-head");
    var body = document.getElementById("sheet-body");
    head.textContent = "";
    body.textContent = "";
    Logic.HEADERS.forEach(function (name) {
      var th = el("th", "", name);
      th.scope = "col";
      head.appendChild(th);
    });
    demoRows.slice().reverse().forEach(function (row) {
      var tr = el("tr", row[0] === newReceipt ? "is-new" : "");
      row.forEach(function (value, index) {
        tr.appendChild(el("td", index === 9 ? "wrap-cell" : "", value));
      });
      body.appendChild(tr);
    });
  }

  function renderReminder(today) {
    var message = Logic.buildReminder(demoRows, today);
    document.getElementById("reminder").textContent = message || "(今日は、知らせることがありません)";
  }

  function showOutcome(result) {
    document.getElementById("notification").textContent = result.notification;
    document.getElementById("notification-empty").hidden = true;
    var subject = document.getElementById("reply-subject");
    subject.textContent = "";
    subject.appendChild(document.createTextNode("件名: "));
    subject.appendChild(el("strong", "", result.reply.subject));
    subject.hidden = false;
    document.getElementById("reply-body").textContent = result.reply.body;
    document.getElementById("reply-empty").hidden = true;
  }

  function readForm() {
    var data = new FormData(form);
    var raw = { website: data.get("website") || "" };
    FIELDS.forEach(function (name) { raw[name] = data.get(name) || ""; });
    return raw;
  }

  function showErrors(errors) {
    var first = null;
    FIELDS.forEach(function (name) {
      var message = errors[name];
      var box = document.getElementById("error-" + name);
      var input = form.elements[name];
      box.textContent = message || "";
      box.hidden = !message;
      if (input && input.setAttribute) {
        if (message) {
          input.setAttribute("aria-invalid", "true");
          input.setAttribute("aria-describedby", "error-" + name);
          if (!first) first = input;
        } else {
          input.removeAttribute("aria-invalid");
          input.removeAttribute("aria-describedby");
        }
      }
    });
    if (first && first.focus) first.focus();
  }

  function showNotice(text, ok) {
    var notice = document.getElementById("notice");
    notice.textContent = text;
    notice.className = "notice " + (ok ? "notice-ok" : "notice-ng");
    notice.hidden = false;
  }

  function accepted(receipt) {
    showErrors({});
    showNotice(receipt ? "受け付けました。受付番号は " + receipt + " です。" : "受け付けました。", true);
    var type = form.elements.type.value;
    form.reset();
    form.elements.type.value = type;
    updateType();
  }

  function submitDemo(raw) {
    var now = nowInJapan();
    var result = Logic.decide(raw, demoRows, now.today, now.stamp, settings);
    if (result.status === "invalid" || result.status === "full") {
      showErrors(result.errors);
      showNotice("入力内容をご確認ください。", false);
      return;
    }
    if (result.status === "duplicate") {
      showNotice("同じ内容をすでに受け付けています(二重送信として扱い、記録は増やしません)。", true);
      return;
    }
    if (result.status === "spam") {
      showNotice("受け付けました。", true); // 実際の動作と同じく、自動投稿には手がかりを与えない
      return;
    }
    demoRows.push(result.row);
    renderSheet(result.receipt);
    renderReminder(now.today);
    showOutcome(result);
    accepted(result.receipt);
    document.dispatchEvent(new CustomEvent("form:accepted", { detail: { receipt: result.receipt, type: result.input.type } }));
  }

  function submitReal(raw) {
    var now = nowInJapan();
    // 送る前に、画面側でも同じ確認をして、すぐに誤りを知らせる
    var checked = Logic.validate(Logic.normalize(raw), now.today, settings);
    if (!checked.ok && !checked.spam) {
      showErrors(checked.errors);
      showNotice("入力内容をご確認ください。", false);
      return Promise.resolve();
    }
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
      if (result.ok) { accepted(result.receipt); return; }
      showErrors(result.errors || {});
      showNotice((result.errors && result.errors.form) || "入力内容をご確認ください。", false);
    }).catch(function () {
      showNotice("送信に失敗しました。通信の状態を確認して、もう一度お試しください。", false);
    });
  }

  function updateType() {
    var reservation = form.elements.type.value === Logic.TYPE_RESERVATION;
    document.getElementById("reservation-fields").hidden = !reservation;
    document.getElementById("message-label").textContent = reservation ? "ご要望" : "お問い合わせの内容";
    document.getElementById("message-optional").hidden = !reservation;
  }

  function fillSample() {
    var now = nowInJapan();
    var reservation = form.elements.type.value === Logic.TYPE_RESERVATION;
    form.elements.name.value = "見本 太郎";
    form.elements.email.value = "taro@example.com";
    form.elements.phone.value = "090-0000-0000";
    if (reservation) {
      form.elements.date.value = openDay(now.today, 2);
      form.elements.time.value = "11:30";
      form.elements.party.value = "2";
      form.elements.message.value = "ベビーカーで伺います";
    } else {
      form.elements.message.value = "営業時間を教えてください。";
    }
  }

  function init() {
    var now = nowInJapan();
    var time = form.elements.time;
    time.appendChild(new Option("選んでください", ""));
    Logic.timeSlots(settings).forEach(function (slot) { time.appendChild(new Option(slot, slot)); });
    form.elements.date.min = now.today;
    form.elements.date.max = Logic.addDays(now.today, settings.maxDaysAhead);
    form.elements.party.max = settings.maxPartySize;

    var weekdays = ["日", "月", "火", "水", "木", "金", "土"];
    var closed = settings.closedWeekdays.map(function (d) { return weekdays[d] + "曜"; }).join("・");
    document.getElementById("form-hint").textContent =
      "予約の受付時間は " + settings.openTime + "〜" + settings.closeTime + (closed ? "、定休日は" + closed : "") + "です。";

    Array.prototype.forEach.call(form.elements.type, function (radio) {
      radio.addEventListener("change", updateType);
    });
    document.getElementById("fill-sample").addEventListener("click", fillSample);
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var button = document.getElementById("submit");
      var raw = readForm();
      if (isDemo) { submitDemo(raw); return; }
      button.disabled = true;
      submitReal(raw).then(function () { button.disabled = false; });
    });
    updateType();

    document.getElementById("demo-banner").hidden = !isDemo;
    document.getElementById("fill-sample").hidden = !isDemo;
    document.getElementById("results").hidden = !isDemo;
    if (isDemo) {
      seedDemoRows(now.today);
      renderSheet("");
      renderReminder(now.today);
    } else {
      document.querySelector(".layout").style.gridTemplateColumns = "minmax(0, 560px)";
    }
  }

  init();
})();
