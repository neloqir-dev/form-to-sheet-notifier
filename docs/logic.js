/**
 * 受付の判断と文面づくり(入力の確認、重複・満席の判定、通知や返信メールの文章)。
 *
 * このファイルは、次の3か所で同じものを使います。
 *   ・Google Apps Script(スプレッドシート側の自動処理)
 *   ・デモ画面(docs/logic.js は、このファイルのコピーです)
 *   ・自動テスト(Node.js)
 * そのため、スプレッドシートや通信には触れず、受け取った値から結果を返すだけにしています。
 */
var FormLogic = (function () {
  "use strict";

  var TYPE_RESERVATION = "予約";
  var TYPE_INQUIRY = "問い合わせ";
  var STATUS_NEW = "未対応";
  var STATUS_DONE = "対応済み";

  // スプレッドシートの列(この順番で1行に記録する)
  var HEADERS = [
    "受付番号", "受付日時", "種別", "お名前", "メール", "電話",
    "希望日", "希望時間", "人数", "内容", "対応状況", "担当メモ"
  ];

  var DEFAULT_SETTINGS = {
    shopName: "サンプル店",
    openTime: "10:00",       // 予約を受け付ける最初の時刻
    closeTime: "18:00",      // 予約を受け付ける最後の時刻
    slotMinutes: 30,         // 予約の刻み(分)
    slotCapacity: 2,         // 同じ日時に受けられる予約の組数
    maxPartySize: 10,        // 1組の人数の上限
    maxDaysAhead: 90,        // 何日先まで予約できるか
    closedWeekdays: [3],     // 定休日(0=日曜 … 6=土曜)。初期値は水曜
    duplicateMinutes: 10,    // この時間内の、中身がすべて同じ送信は、二重送信として扱う
    maxPerEmailPerHour: 3,   // 同じメールアドレスから、1時間に受け付ける件数
    maxMailsPerHour: 30,     // 全体の受付が1時間にこの件数になったら、確認メールを止める(記録と通知は続ける)
    maxMessageLength: 1000
  };

  function settingsWith(overrides) {
    var result = {};
    Object.keys(DEFAULT_SETTINGS).forEach(function (key) { result[key] = DEFAULT_SETTINGS[key]; });
    Object.keys(overrides || {}).forEach(function (key) {
      if (overrides[key] !== undefined && overrides[key] !== null && overrides[key] !== "") result[key] = overrides[key];
    });
    return result;
  }

  function text(value) {
    return value === undefined || value === null ? "" : String(value);
  }

  /** 全角の英数字と記号を半角にし、前後の空白を取る。 */
  function toHalfWidth(value) {
    return text(value)
      .replace(/[！-～]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/　/g, " ")
      .trim();
  }

  /** 「2026/12/1」も「2026-12-01」の形にそろえる(Googleフォームからは / で届くことがある)。 */
  function normalizeDate(value) {
    var m = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/.exec(value);
    return m ? m[1] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[3]).slice(-2) : value;
  }

  /** 「9:00」「11:00:00」も「09:00」「11:00」の形にそろえる。 */
  function normalizeTime(value) {
    var m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value);
    return m ? ("0" + m[1]).slice(-2) + ":" + m[2] : value;
  }

  /**
   * 定休日の設定(CLOSED_WEEKDAYS)を読む。
   * 設定がなければ null(初期値を使う)。「なし」「none」や空なら、定休日なし。0〜6 以外は無視する。
   */
  function parseClosedWeekdays(value) {
    if (value === undefined || value === null) return null;
    return toHalfWidth(value).split(/[,、]/)
      .map(function (part) { return part.trim(); })
      .filter(function (part) { return /^[0-6]$/.test(part); })
      .map(Number);
  }

  /** フォームから届いた値を、決まった形にそろえる。 */
  function normalize(raw) {
    raw = raw || {};
    return {
      type: text(raw.type).trim(),
      name: text(raw.name).replace(/\s+/g, " ").trim(),
      email: toHalfWidth(raw.email).toLowerCase(),
      phone: toHalfWidth(raw.phone).replace(/[^\d+-]/g, ""),
      date: normalizeDate(toHalfWidth(raw.date)),
      time: normalizeTime(toHalfWidth(raw.time)),
      party: toHalfWidth(raw.party),
      message: text(raw.message).replace(/\r\n/g, "\n").trim(),
      website: text(raw.website).trim() // 人には見えない欄。自動投稿プログラムだけが埋める
    };
  }

  function toMinutes(time) {
    var parts = time.split(":");
    return Number(parts[0]) * 60 + Number(parts[1]);
  }

  function isValidDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    var parts = value.split("-").map(Number);
    var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return d.getUTCFullYear() === parts[0] && d.getUTCMonth() === parts[1] - 1 && d.getUTCDate() === parts[2];
  }

  function weekday(value) {
    var parts = value.split("-").map(Number);
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay();
  }

  function addDays(value, days) {
    var parts = value.split("-").map(Number);
    var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
    return d.toISOString().slice(0, 10);
  }

  /** 予約できる時刻の一覧(例: 10:00, 10:30, … 18:00)。 */
  function timeSlots(settings) {
    settings = settingsWith(settings);
    var slots = [];
    for (var m = toMinutes(settings.openTime); m <= toMinutes(settings.closeTime); m += settings.slotMinutes) {
      slots.push(("0" + Math.floor(m / 60)).slice(-2) + ":" + ("0" + (m % 60)).slice(-2));
    }
    return slots;
  }

  /**
   * 入力内容を確かめる。
   * 戻り値: { ok: true/false, spam: true/false, errors: { 欄の名前: 説明 } }
   */
  // nowStamp("2026-11-30 14:05" の形)を渡すと、今日の、すでに過ぎた時刻も受け付けない
  function validate(input, today, settings, nowStamp) {
    settings = settingsWith(settings);
    var errors = {};

    if (input.website) return { ok: false, spam: true, errors: {} };

    if (input.type !== TYPE_RESERVATION && input.type !== TYPE_INQUIRY) {
      errors.type = "「予約」か「問い合わせ」を選んでください";
    }
    if (!input.name) errors.name = "お名前を入力してください";
    else if (input.name.length > 50) errors.name = "お名前は50文字以内で入力してください";

    if (!input.email) errors.email = "メールアドレスを入力してください";
    else if (input.email.length > 254) errors.email = "メールアドレスが長すぎます";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(input.email)) errors.email = "メールアドレスの形を確認してください";

    if (input.phone && !/^\+?[\d-]{10,15}$/.test(input.phone)) errors.phone = "電話番号の形を確認してください";

    if (input.message.length > settings.maxMessageLength) {
      errors.message = "内容は" + settings.maxMessageLength + "文字以内で入力してください";
    }

    if (input.type === TYPE_RESERVATION) {
      if (!input.date) errors.date = "希望日を選んでください";
      else if (!isValidDate(input.date)) errors.date = "希望日の形を確認してください";
      else if (input.date < today) errors.date = "過ぎた日付は選べません";
      else if (input.date > addDays(today, settings.maxDaysAhead)) {
        errors.date = "予約できるのは" + settings.maxDaysAhead + "日先までです";
      } else if (settings.closedWeekdays.indexOf(weekday(input.date)) !== -1) {
        errors.date = "この日は定休日です";
      }

      if (!input.time) errors.time = "希望時間を選んでください";
      else if (timeSlots(settings).indexOf(input.time) === -1) errors.time = "受付時間内の時刻を選んでください";
      else if (isPastSlot(input.date, input.time, nowStamp)) errors.time = "過ぎた時刻は選べません";

      var party = Number(input.party);
      if (!input.party) errors.party = "人数を入力してください";
      else if (!/^\d+$/.test(input.party) || party < 1 || party > settings.maxPartySize) {
        errors.party = "人数は1〜" + settings.maxPartySize + "名で入力してください";
      }
    } else if (input.type === TYPE_INQUIRY && !input.message) {
      errors.message = "お問い合わせの内容を入力してください";
    }

    return { ok: Object.keys(errors).length === 0, spam: false, errors: errors };
  }

  /** シートの1行(配列)を、見出しの名前で読めるようにする。 */
  function rowToObject(row) {
    var item = {};
    HEADERS.forEach(function (name, index) { item[name] = text(row[index]); });
    return item;
  }

  /** 同じ日時の予約がいくつ入っているか。 */
  function countForSlot(rows, date, time) {
    return rows.filter(function (row) {
      var item = rowToObject(row);
      return item["種別"] === TYPE_RESERVATION && item["希望日"] === date && item["希望時間"] === time;
    }).length;
  }

  function isSlotFull(rows, date, time, settings) {
    return countForSlot(rows, date, time) >= settingsWith(settings).slotCapacity;
  }

  /**
   * その日の、時間ごとの空き。フォームで「満席の時間」を、選ぶ前に見せるために使う。
   * 戻り値: [{ time: "10:00", left: 残りの組数 }]
   */
  function isPastSlot(date, time, nowStamp) {
    if (!nowStamp) return false;
    var stamp = String(nowStamp);
    return date === stamp.slice(0, 10) && time <= stamp.slice(11, 16);
  }

  function slotList(rows, date, settings, nowStamp) {
    settings = settingsWith(settings);
    return timeSlots(settings).map(function (time) {
      var past = isPastSlot(date, time, nowStamp);
      return { time: time, past: past, left: past ? 0 : Math.max(0, settings.slotCapacity - countForSlot(rows, date, time)) };
    });
  }

  /**
   * その日が予約できるかどうか。フォームの日付の一覧に出す。
   * status は past(過ぎた日)/ far(先すぎる日)/ closed(定休日)/ full(満席)/ few(残りわずか)/ open(空きあり)。
   * open は、まだ空いている時間の数。
   */
  function dayStatus(rows, date, today, settings, nowStamp) {
    settings = settingsWith(settings);
    if (date < today) return { status: "past", open: 0 };
    if (date > addDays(today, settings.maxDaysAhead)) return { status: "far", open: 0 };
    if (settings.closedWeekdays.indexOf(weekday(date)) !== -1) return { status: "closed", open: 0 };
    var slots = slotList(rows, date, settings, nowStamp);
    var open = slots.filter(function (slot) { return slot.left > 0; }).length;
    // 今日の受付時間がすべて過ぎていたら「受付終了」
    if (open === 0 && slots.length && slots[slots.length - 1].past) return { status: "ended", open: 0 };
    if (open === 0) return { status: "full", open: 0 };
    // 空いている時間が全体の4分の1以下になったら「残りわずか」
    return { status: open <= Math.ceil(slots.length / 4) ? "few" : "open", open: open };
  }

  /** 「YYYY-MM-DD HH:mm」を、分の通し番号にする(経過時間の計算用)。 */
  function stampToMinutes(stamp) {
    var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(stamp);
    if (!m) return NaN;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000;
  }

  /** 記録した行から、お客様が入力した部分(種別〜内容)だけを取り出す。式よけの ' は、あってもなくても同じとみなす。 */
  function enteredPart(row) {
    return row.slice(2, 10).map(function (value) { return text(value).replace(/^'(?=[=+\-@])/, ""); }).join("\u0000");
  }

  /** ボタンの二度押しなどで、中身がすべて同じ送信が続けて届いていないか。1か所でも直してあれば、別の受付にする。 */
  function isDuplicate(input, rows, receivedAt, settings) {
    settings = settingsWith(settings);
    var now = stampToMinutes(receivedAt);
    var entered = enteredPart(buildRow(input, "", receivedAt));
    return rows.some(function (row) {
      var elapsed = now - stampToMinutes(text(row[1]));
      return enteredPart(row) === entered && elapsed >= 0 && elapsed <= settings.duplicateMinutes;
    });
  }

  function sameEmail(row, email) {
    return text(row[4]).replace(/^'/, "") === email.replace(/^'/, "");
  }

  /** この1時間の受付の件数。email を渡すと、そのアドレスの分だけを数える。 */
  function countLastHour(rows, receivedAt, email) {
    var now = stampToMinutes(receivedAt);
    return rows.filter(function (row) {
      var elapsed = now - stampToMinutes(text(row[1]));
      return elapsed >= 0 && elapsed < 60 && (email === undefined || sameEmail(row, email));
    }).length;
  }

  /** 同じアドレスから、同じ日時の予約がすでにあれば、その受付番号(なければ空)。直して送り直した予約に、お店が気づけるようにする。 */
  function earlierReceipt(input, rows) {
    if (input.type !== TYPE_RESERVATION) return "";
    var found = rows.filter(function (row) {
      return row[2] === TYPE_RESERVATION && row[6] === input.date && row[7] === input.time && sameEmail(row, input.email);
    });
    return found.length ? text(found[found.length - 1][0]) : "";
  }

  /** 受付番号を作る。例: 予約は R-20261129-003、問い合わせは Q-20261129-001。1000件目からは4けたになる。 */
  function makeReceiptNumber(type, today, rows) {
    var prefix = (type === TYPE_RESERVATION ? "R" : "Q") + "-" + today.replace(/-/g, "") + "-";
    var max = 0;
    rows.forEach(function (row) {
      var number = text(row[0]);
      if (number.indexOf(prefix) === 0) max = Math.max(max, Number(number.slice(prefix.length)) || 0);
    });
    var next = String(max + 1);
    while (next.length < 3) next = "0" + next;
    return prefix + next;
  }

  /** 表計算ソフトで「式」として実行されないよう、先頭が = + - @ の入力には ' を付ける。 */
  function safeCell(value) {
    return /^[=+\-@]/.test(value) ? "'" + value : value;
  }

  function buildRow(input, receipt, receivedAt) {
    var reservation = input.type === TYPE_RESERVATION;
    return [
      receipt,
      receivedAt,
      input.type,
      safeCell(input.name),
      safeCell(input.email),
      safeCell(input.phone),
      reservation ? input.date : "",
      reservation ? input.time : "",
      reservation ? String(Number(input.party)) : "",
      safeCell(input.message),
      STATUS_NEW,
      ""
    ];
  }

  var WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

  function prettyDate(value) {
    var parts = value.split("-").map(Number);
    return parts[1] + "月" + parts[2] + "日(" + WEEKDAYS[weekday(value)] + ")";
  }

  /** 店側に届く通知(Slack / Discord)。 */
  function buildNotification(input, receipt, notes) {
    var lines = [];
    if (input.type === TYPE_RESERVATION) {
      lines.push("【予約が入りました】" + receipt);
      lines.push("日時: " + prettyDate(input.date) + " " + input.time + " / " + Number(input.party) + "名");
    } else {
      lines.push("【お問い合わせが届きました】" + receipt);
    }
    lines.push("お名前: " + input.name + " 様");
    lines.push("連絡先: " + input.email + (input.phone ? " / " + input.phone : ""));
    if (input.message) lines.push("内容: " + input.message);
    return lines.concat(notes || []).join("\n");
  }

  /** お客様に送る自動返信メール。 */
  function buildAutoReply(input, receipt, settings) {
    settings = settingsWith(settings);
    var reservation = input.type === TYPE_RESERVATION;
    var body = [
      input.name + " 様",
      "",
      "このたびは" + settings.shopName + "に" + (reservation ? "ご予約" : "お問い合わせ") + "いただき、ありがとうございます。",
      "下記の内容で受け付けました。",
      "",
      "受付番号: " + receipt
    ];
    if (reservation) {
      body.push("ご希望の日時: " + prettyDate(input.date) + " " + input.time);
      body.push("人数: " + Number(input.party) + "名");
    }
    if (input.message) body.push("内容: " + input.message);
    body.push("");
    body.push(reservation
      ? "このメールは受付の確認です。内容に変更がある場合は、受付番号を添えてご連絡ください。"
      : "担当者が内容を確認し、あらためてご連絡いたします。");
    body.push("");
    body.push(settings.shopName);
    return {
      subject: "【" + settings.shopName + "】" + (reservation ? "ご予約" : "お問い合わせ") + "を受け付けました(" + receipt + ")",
      body: body.join("\n")
    };
  }

  /**
   * 毎朝のまとめ。今日と明日の予約、返事をしていないお問い合わせを知らせる。
   * 知らせることがなければ空文字を返す(通知しない)。
   */
  function buildReminder(rows, today) {
    var tomorrow = addDays(today, 1);
    var items = rows.map(rowToObject);
    var lines = [];

    [[today, "今日"], [tomorrow, "明日"]].forEach(function (pair) {
      var list = items.filter(function (item) {
        return item["種別"] === TYPE_RESERVATION && item["希望日"] === pair[0];
      }).sort(function (a, b) { return a["希望時間"].localeCompare(b["希望時間"]); });
      if (!list.length) return;
      lines.push("■ " + pair[1] + "の予約 " + list.length + "件");
      list.forEach(function (item) {
        lines.push("・" + item["希望時間"] + " " + item["お名前"] + " 様 " + item["人数"] + "名(" + item["受付番号"] + ")");
      });
    });

    var waiting = items.filter(function (item) {
      return item["種別"] === TYPE_INQUIRY && item["対応状況"] !== STATUS_DONE && item["受付日時"].slice(0, 10) < today;
    });
    if (waiting.length) {
      lines.push("■ 返事をしていないお問い合わせ " + waiting.length + "件");
      waiting.forEach(function (item) {
        lines.push("・" + item["受付日時"].slice(5, 10).replace("-", "/") + " " + item["お名前"] + " 様(" + item["受付番号"] + ")");
      });
    }
    return lines.length ? ["【今日の確認】" + prettyDate(today)].concat(lines).join("\n") : "";
  }

  /**
   * 1件の受付を最初から最後まで判断する。
   * 戻り値の status は accepted(受付)/ invalid(入力の誤り)/ spam / duplicate / full(満席)/
   * limited(同じアドレスからの件数の上限)のいずれか。mailHeld が true なら、確認メールは送らない。
   */
  function decide(raw, rows, today, receivedAt, settings) {
    settings = settingsWith(settings);
    var input = normalize(raw);
    var checked = validate(input, today, settings, receivedAt);
    if (checked.spam) return { status: "spam", input: input };
    if (!checked.ok) return { status: "invalid", input: input, errors: checked.errors };
    if (isDuplicate(input, rows, receivedAt, settings)) return { status: "duplicate", input: input };
    if (input.type === TYPE_RESERVATION && isSlotFull(rows, input.date, input.time, settings)) {
      return {
        status: "full",
        input: input,
        earlier: earlierReceipt(input, rows),
        errors: {
          time: "この日時は満席です。別の時間をお選びください",
          form: "この日時は満席です。送信ずみの予約を直したいときは、お店にご連絡ください"
        }
      };
    }
    if (countLastHour(rows, receivedAt, input.email) >= settings.maxPerEmailPerHour) {
      return {
        status: "limited",
        input: input,
        errors: { form: "続けて受け付けられる件数をこえました。1時間ほど待つか、お店に直接ご連絡ください" }
      };
    }
    var mailHeld = countLastHour(rows, receivedAt) >= settings.maxMailsPerHour;
    var earlier = earlierReceipt(input, rows);
    var notes = [];
    if (earlier) notes.push("※ 同じアドレスから、同じ日時の予約があります(" + earlier + ")。直して送り直したものかもしれません");
    if (mailHeld) notes.push("※ 受付が急に増えているため、確認メールは送っていません");
    var receipt = makeReceiptNumber(input.type, today, rows);
    return {
      status: "accepted",
      input: input,
      receipt: receipt,
      row: buildRow(input, receipt, receivedAt),
      mailHeld: mailHeld,
      notification: buildNotification(input, receipt, notes),
      reply: buildAutoReply(input, receipt, settings)
    };
  }

  return {
    TYPE_RESERVATION: TYPE_RESERVATION,
    TYPE_INQUIRY: TYPE_INQUIRY,
    STATUS_NEW: STATUS_NEW,
    STATUS_DONE: STATUS_DONE,
    HEADERS: HEADERS,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    settingsWith: settingsWith,
    normalize: normalize,
    parseClosedWeekdays: parseClosedWeekdays,
    validate: validate,
    timeSlots: timeSlots,
    addDays: addDays,
    countForSlot: countForSlot,
    isSlotFull: isSlotFull,
    slotList: slotList,
    dayStatus: dayStatus,
    weekday: weekday,
    prettyDate: prettyDate,
    isDuplicate: isDuplicate,
    makeReceiptNumber: makeReceiptNumber,
    buildRow: buildRow,
    buildNotification: buildNotification,
    buildAutoReply: buildAutoReply,
    buildReminder: buildReminder,
    decide: decide
  };
})();

// 自動テスト(Node.js)から読み込めるようにする。Apps Script とブラウザでは何もしない
if (typeof module !== "undefined" && module.exports) {
  module.exports = FormLogic;
}
