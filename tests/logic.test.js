const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const L = require("../gas/logic.js");

const TODAY = "2026-11-30"; // 月曜
const NOW = "2026-11-30 10:00";

function reservation(changes) {
  return Object.assign(
    { type: "予約", name: "見本 太郎", email: "taro@example.com", phone: "090-0000-0000",
      date: "2026-12-01", time: "11:00", party: "2", message: "" },
    changes
  );
}

function inquiry(changes) {
  return Object.assign(
    { type: "問い合わせ", name: "見本 花子", email: "hanako@example.com", message: "営業時間を教えてください" },
    changes
  );
}

function errorsOf(raw, settings) {
  return L.validate(L.normalize(raw), TODAY, settings).errors;
}

function accept(raw, rows, receivedAt) {
  const result = L.decide(raw, rows, TODAY, receivedAt || NOW);
  assert.equal(result.status, "accepted");
  rows.push(result.row);
  return result;
}

test("入力をそろえる: 全角・空白・大文字", () => {
  const input = L.normalize({
    type: " 予約 ", name: "  見本　 太郎 ", email: " ＴＡＲＯ＠Example.com ", phone: "０９０（００００）００００",
    date: "２０２６-１２-０１", time: "１１：００", party: "２", message: " 一行目\r\n二行目 ",
  });
  assert.deepEqual(input, {
    type: "予約", name: "見本 太郎", email: "taro@example.com", phone: "09000000000",
    date: "2026-12-01", time: "11:00", party: "2", message: "一行目\n二行目", website: "",
  });
});

test("正しい予約と問い合わせは通る", () => {
  assert.deepEqual(errorsOf(reservation()), {});
  assert.deepEqual(errorsOf(inquiry()), {});
});

test("必須の欄が空なら、それぞれ理由を返す", () => {
  assert.deepEqual(Object.keys(errorsOf({ type: "予約" })).sort(), ["date", "email", "name", "party", "time"]);
  assert.deepEqual(Object.keys(errorsOf({ type: "問い合わせ" })).sort(), ["email", "message", "name"]);
  assert.ok(errorsOf({}).type);
});

test("メールアドレスと電話番号の形を確かめる", () => {
  assert.ok(errorsOf(reservation({ email: "taro@example" })).email);
  assert.ok(errorsOf(reservation({ email: "taro example.com" })).email);
  assert.ok(errorsOf(reservation({ phone: "123" })).phone);
  assert.equal(errorsOf(reservation({ phone: "" })).phone, undefined); // 電話は任意
  assert.equal(errorsOf(reservation({ phone: "+81-90-0000-0000" })).phone, undefined);
});

test("予約の日付: 過去・先すぎる日・定休日・ありえない日付は受け付けない", () => {
  assert.equal(errorsOf(reservation({ date: "2026-11-29" })).date, "過ぎた日付は選べません");
  assert.equal(errorsOf(reservation({ date: TODAY })).date, undefined); // 当日は受け付ける
  assert.equal(errorsOf(reservation({ date: "2027-02-28" })).date, undefined); // ちょうど90日先
  assert.equal(errorsOf(reservation({ date: "2027-03-01" })).date, "予約できるのは90日先までです");
  assert.equal(errorsOf(reservation({ date: "2026-12-02" })).date, "この日は定休日です"); // 水曜
  assert.equal(errorsOf(reservation({ date: "2026-12-02" }), { closedWeekdays: [] }).date, undefined);
  assert.ok(errorsOf(reservation({ date: "2026-02-30" })).date);
  assert.ok(errorsOf(reservation({ date: "12/1" })).date);
});

test("予約の時間と人数", () => {
  assert.deepEqual(L.timeSlots().slice(0, 3), ["10:00", "10:30", "11:00"]);
  assert.equal(L.timeSlots().at(-1), "18:00");
  assert.ok(errorsOf(reservation({ time: "09:30" })).time);
  assert.ok(errorsOf(reservation({ time: "11:15" })).time);
  assert.ok(errorsOf(reservation({ party: "0" })).party);
  assert.ok(errorsOf(reservation({ party: "11" })).party);
  assert.ok(errorsOf(reservation({ party: "2人" })).party);
  assert.equal(errorsOf(reservation({ party: "10" })).party, undefined);
});

test("長すぎる内容は受け付けない", () => {
  assert.ok(errorsOf(inquiry({ message: "あ".repeat(1001) })).message);
  assert.equal(errorsOf(inquiry({ message: "あ".repeat(1000) })).message, undefined);
});

test("人には見えない欄が埋まっていたら、自動投稿として扱う", () => {
  const result = L.decide(reservation({ website: "https://spam.example" }), [], TODAY, NOW);
  assert.equal(result.status, "spam");
});

test("受付番号は、種類と日付ごとの連番になる", () => {
  const rows = [];
  assert.equal(accept(reservation(), rows).receipt, "R-20261130-001");
  assert.equal(accept(reservation({ email: "b@example.com" }), rows).receipt, "R-20261130-002");
  assert.equal(accept(inquiry(), rows).receipt, "Q-20261130-001");
  assert.equal(L.makeReceiptNumber("予約", "2026-12-01", rows), "R-20261201-001"); // 日付が変われば1から
});

test("シートに書く1行は、見出しと同じ並びになる", () => {
  const result = L.decide(reservation({ message: "窓側希望" }), [], TODAY, NOW);
  assert.equal(result.row.length, L.HEADERS.length);
  assert.deepEqual(result.row, [
    "R-20261130-001", NOW, "予約", "見本 太郎", "taro@example.com", "090-0000-0000",
    "2026-12-01", "11:00", "2", "窓側希望", "未対応", "",
  ]);
  const question = L.decide(inquiry(), [], TODAY, NOW).row;
  assert.deepEqual(question.slice(6, 9), ["", "", ""]); // 問い合わせには日時・人数を入れない
});

test("式として実行されうる入力には、先頭に ' を付けて記録する", () => {
  const row = L.decide(inquiry({ name: "=HYPERLINK(\"https://x.example\")", message: "+81に電話ください" }), [], TODAY, NOW).row;
  assert.equal(row[3], "'=HYPERLINK(\"https://x.example\")");
  assert.equal(row[9], "'+81に電話ください");
});

test("同じ日時の予約が上限に達したら、満席として断る", () => {
  const rows = [];
  accept(reservation({ email: "a@example.com" }), rows);
  accept(reservation({ email: "b@example.com" }), rows);
  const third = L.decide(reservation({ email: "c@example.com" }), rows, TODAY, NOW);
  assert.equal(third.status, "full");
  assert.equal(third.errors.time, "この日時は満席です。別の時間をお選びください");
  assert.equal(L.decide(reservation({ email: "c@example.com", time: "11:30" }), rows, TODAY, NOW).status, "accepted");
  assert.equal(L.decide(reservation({ email: "c@example.com" }), rows, TODAY, NOW, { slotCapacity: 3 }).status, "accepted");
});

test("問い合わせは、満席の判定に数えない", () => {
  const rows = [];
  accept(inquiry({ email: "a@example.com" }), rows);
  accept(inquiry({ email: "b@example.com" }), rows);
  accept(inquiry({ email: "c@example.com" }), rows);
  assert.equal(L.countForSlot(rows, "", ""), 0);
});

test("10分以内の同じ内容は二重送信として扱い、時間が空けば別の受付にする", () => {
  const rows = [];
  accept(inquiry(), rows, "2026-11-30 10:00");
  assert.equal(L.decide(inquiry(), rows, TODAY, "2026-11-30 10:10").status, "duplicate");
  assert.equal(L.decide(inquiry({ message: "別の質問です" }), rows, TODAY, "2026-11-30 10:01").status, "accepted");
  assert.equal(L.decide(inquiry(), rows, TODAY, "2026-11-30 10:11").status, "accepted");
});

test("入力の誤りは、満席や重複より先に知らせる", () => {
  const result = L.decide(reservation({ email: "" }), [], TODAY, NOW);
  assert.equal(result.status, "invalid");
  assert.ok(result.errors.email);
});

test("お店への通知の文面", () => {
  assert.equal(
    L.decide(reservation({ message: "窓側希望" }), [], TODAY, NOW).notification,
    ["【予約が入りました】R-20261130-001", "日時: 12月1日(火) 11:00 / 2名", "お名前: 見本 太郎 様",
      "連絡先: taro@example.com / 090-0000-0000", "内容: 窓側希望"].join("\n")
  );
  assert.equal(
    L.decide(inquiry(), [], TODAY, NOW).notification,
    ["【お問い合わせが届きました】Q-20261130-001", "お名前: 見本 花子 様",
      "連絡先: hanako@example.com", "内容: 営業時間を教えてください"].join("\n")
  );
});

test("お客様への自動返信メール", () => {
  const reply = L.decide(reservation(), [], TODAY, NOW, { shopName: "見本カフェ" }).reply;
  assert.equal(reply.subject, "【見本カフェ】ご予約を受け付けました(R-20261130-001)");
  assert.ok(reply.body.startsWith("見本 太郎 様\n"));
  assert.ok(reply.body.includes("受付番号: R-20261130-001"));
  assert.ok(reply.body.includes("ご希望の日時: 12月1日(火) 11:00"));
  assert.ok(reply.body.trimEnd().endsWith("見本カフェ"));

  const answer = L.decide(inquiry(), [], TODAY, NOW).reply;
  assert.ok(answer.subject.includes("お問い合わせを受け付けました"));
  assert.ok(answer.body.includes("担当者が内容を確認し、あらためてご連絡いたします。"));
  assert.ok(!answer.body.includes("ご希望の日時"));
});

test("毎朝のまとめ: 今日・明日の予約と、返事待ちの問い合わせ", () => {
  const rows = [];
  L.decide(reservation({ date: "2026-12-01", time: "18:00", email: "a@example.com" }), rows, "2026-11-28", "2026-11-28 09:00");
  [
    [reservation({ date: "2026-12-01", time: "18:00", email: "a@example.com", name: "夜の客" }), "2026-11-28 09:00"],
    [reservation({ date: "2026-12-01", time: "12:00", email: "b@example.com", name: "昼の客", party: "4" }), "2026-11-28 09:05"],
    [reservation({ date: "2026-11-30", time: "10:30", email: "c@example.com", name: "今日の客" }), "2026-11-28 09:10"],
    [reservation({ date: "2026-12-05", email: "d@example.com", name: "先の客" }), "2026-11-28 09:15"],
    [inquiry({ name: "返事待ち" }), "2026-11-29 20:00"],
    [inquiry({ name: "対応済み", email: "done@example.com" }), "2026-11-29 21:00"],
    [inquiry({ name: "今日の質問", email: "new@example.com" }), "2026-11-30 08:00"],
  ].forEach(([raw, at]) => {
    const result = L.decide(raw, rows, at.slice(0, 10), at);
    assert.equal(result.status, "accepted");
    rows.push(result.row);
  });
  rows.find((row) => row[3] === "対応済み")[10] = L.STATUS_DONE;

  assert.equal(L.buildReminder(rows, TODAY), [
    "【今日の確認】11月30日(月)",
    "■ 今日の予約 1件",
    "・10:30 今日の客 様 2名(R-20261128-003)",
    "■ 明日の予約 2件",
    "・12:00 昼の客 様 4名(R-20261128-002)",
    "・18:00 夜の客 様 2名(R-20261128-001)",
    "■ 返事をしていないお問い合わせ 1件",
    "・11/29 返事待ち 様(Q-20261129-001)",
  ].join("\n"));
});

test("知らせることがない日は、まとめを送らない", () => {
  assert.equal(L.buildReminder([], TODAY), "");
});

test("デモ画面で使うコピー(docs/logic.js)が、元のファイルと同じ内容である", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.equal(read("docs/logic.js"), read("gas/logic.js"));
});

test("Apps Script のファイルが、文法として正しい", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "gas", "main.js"), "utf8");
  assert.doesNotThrow(() => new vm.Script(source)); // 実行はせず、文法だけを確かめる
  for (const name of ["setup", "doPost", "doGet", "onFormSubmit", "sendDailyReminder", "testSubmission"]) {
    assert.ok(source.includes("function " + name + "("), name + " が定義されている");
  }
});

test("時間ごとの空きと、日ごとの状態(選ぶ前に、満席や定休日が分かるようにする)", () => {
  const settings = { slotCapacity: 1, openTime: "10:00", closeTime: "11:30", closedWeekdays: [3], maxDaysAhead: 30 };
  const row = (date, time) => L.buildRow(L.normalize({ type: "予約", name: "見本", email: "a@example.com", date, time, party: "2" }), "R-1", "2026-11-30 09:00");
  const today = "2026-11-30"; // 月曜
  const day = "2026-12-01";
  assert.deepEqual(L.slotList([row(day, "10:00")], day, settings), [
    { time: "10:00", past: false, left: 0 }, { time: "10:30", past: false, left: 1 },
    { time: "11:00", past: false, left: 1 }, { time: "11:30", past: false, left: 1 },
  ]);
  assert.deepEqual(L.dayStatus([], day, today, settings), { status: "open", open: 4 });
  const three = [row(day, "10:00"), row(day, "10:30"), row(day, "11:00")];
  assert.deepEqual(L.dayStatus(three, day, today, settings), { status: "few", open: 1 });
  assert.deepEqual(L.dayStatus(three.concat([row(day, "11:30")]), day, today, settings), { status: "full", open: 0 });
  assert.equal(L.dayStatus([], "2026-12-02", today, settings).status, "closed"); // 水曜は定休日
  assert.equal(L.dayStatus([], "2026-11-29", today, settings).status, "past");
  assert.equal(L.dayStatus([], "2027-01-15", today, settings).status, "far");
  assert.equal(L.dayStatus([], today, today, settings).status, "open"); // 当日は予約できる
});

test("日ごとの状態が「満席」の日時は、送信しても満席として断られる(画面の表示と、受付の判断が食い違わない)", () => {
  const settings = { slotCapacity: 1, openTime: "10:00", closeTime: "10:00", closedWeekdays: [] };
  const raw = { type: "予約", name: "見本", email: "a@example.com", date: "2026-12-01", time: "10:00", party: "2" };
  const first = L.decide(raw, [], "2026-11-30", "2026-11-30 09:00", settings);
  assert.equal(first.status, "accepted");
  assert.equal(L.dayStatus([first.row], "2026-12-01", "2026-11-30", settings).status, "full");
  const second = L.decide(Object.assign({}, raw, { email: "b@example.com" }), [first.row], "2026-11-30", "2026-11-30 09:30", settings);
  assert.equal(second.status, "full");
});

test("今日の、すでに過ぎた時刻は受け付けない", () => {
  const raw = reservation({ date: "2026-11-30", time: "12:00" });
  assert.equal(L.decide(raw, [], "2026-11-30", "2026-11-30 11:59").status, "accepted");
  const late = L.decide(raw, [], "2026-11-30", "2026-11-30 12:00");
  assert.equal(late.status, "invalid");
  assert.equal(late.errors.time, "過ぎた時刻は選べません");
  assert.equal(L.decide(reservation({ date: "2026-12-01", time: "12:00" }), [], "2026-11-30", "2026-11-30 23:00").status, "accepted");
});

test("空きの表: 過ぎた時刻は選べず、すべて過ぎたら受付終了になる", () => {
  const slots = L.slotList([], "2026-11-30", undefined, "2026-11-30 12:10");
  assert.equal(slots.filter((s) => s.past).every((s) => s.left === 0), true);
  assert.equal(slots.find((s) => s.time === "12:00").past, true);
  assert.equal(slots.find((s) => s.time === "12:30").past, false);
  assert.equal(L.dayStatus([], "2026-11-30", "2026-11-30", undefined, "2026-11-30 23:00").status, "ended");
  assert.equal(L.dayStatus([], "2026-12-01", "2026-11-30", undefined, "2026-11-30 23:00").status, "open");
});

test("人数・電話・お名前のどれかを直して送り直したら、二重送信にせず、新しい受付にする", () => {
  for (const change of [{ party: "4" }, { phone: "090-1111-1111" }, { name: "見本 次郎" }]) {
    const rows = [];
    accept(reservation(), rows);
    const again = L.decide(reservation(change), rows, TODAY, NOW);
    assert.equal(again.status, "accepted", JSON.stringify(change));
    assert.ok(again.notification.includes("同じ日時の予約があります(R-20261130-001)")); // お店が、前の受付に気づける
    assert.equal(L.decide(reservation(), rows, TODAY, NOW).status, "duplicate"); // 全部同じなら、今までどおり
  }
});

test("記号で始まる入力(+81 など)でも、全部同じなら二重送信として扱う", () => {
  const raw = reservation({ phone: "+819000000000", message: "=1+1" });
  const rows = [];
  accept(raw, rows);
  assert.equal(L.decide(raw, rows, TODAY, NOW).status, "duplicate");
  const shown = rows[0].map((value) => value.replace(/^'/, "")); // 表が、先頭の ' を見せない場合
  assert.equal(L.decide(raw, [shown], TODAY, NOW).status, "duplicate");
});

test("同じアドレスからの受付は1時間に3件まで。時間がたつか、設定を変えれば受け付ける", () => {
  const rows = [];
  for (const n of [1, 2, 3]) accept(inquiry({ message: "質問" + n }), rows);
  const fourth = inquiry({ message: "質問4" });
  const limited = L.decide(fourth, rows, TODAY, "2026-11-30 10:59");
  assert.equal(limited.status, "limited");
  assert.ok(limited.errors.form);
  assert.equal(L.decide(fourth, rows, TODAY, "2026-11-30 11:00").status, "accepted");
  assert.equal(L.decide(fourth, rows, TODAY, NOW, { maxPerEmailPerHour: 4 }).status, "accepted");
  assert.equal(L.decide(inquiry({ email: "other@example.com" }), rows, TODAY, NOW).status, "accepted");
});

test("日付と時間は、/ や秒が付いた形でも読み取る", () => {
  for (const [date, time] of [["2026/12/01", "11:00:00"], ["2026-12-01", "11:00"], ["2026/12/1", "11:00"]]) {
    const input = L.normalize(reservation({ date, time }));
    assert.deepEqual([input.date, input.time], ["2026-12-01", "11:00"]);
  }
  assert.equal(L.normalize({ time: "9:30:00" }).time, "09:30");
  assert.ok(errorsOf(reservation({ date: "2026/02/30" })).date);
});

test("定休日の設定の読み方", () => {
  assert.equal(L.parseClosedWeekdays(null), null); // 設定なし = 初期値を使う
  for (const none of ["なし", "none", ""]) assert.deepEqual(L.parseClosedWeekdays(none), []);
  assert.deepEqual(L.parseClosedWeekdays("1, 2"), [1, 2]);
  assert.deepEqual(L.parseClosedWeekdays("３、"), [3]);
});

test("受付番号は、1000件目からけたを増やし、重ならない", () => {
  const next = (last) => L.makeReceiptNumber("予約", TODAY, [[last]]);
  assert.equal(next("R-20261130-998"), "R-20261130-999");
  assert.equal(next("R-20261130-999"), "R-20261130-1000");
  assert.equal(next("R-20261130-1000"), "R-20261130-1001");
  assert.equal(next("R-20261130-9999"), "R-20261130-10000");
});
