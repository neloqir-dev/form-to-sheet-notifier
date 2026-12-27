// Apps Script 側の処理(gas/main.js)を、Googleの機能を模したもので動かして確かめる。
// 本物のスプレッドシートや通信は使わない。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", "gas", file), "utf8");

function createEnvironment(options = {}) {
  const sheets = { 受付一覧: [], ログ: [] };
  const mails = [];
  const posts = [];
  const sleeps = [];
  const properties = Object.assign({ SHOP_NAME: "見本カフェ" }, options.properties);
  const responses = (options.responses || []).slice();
  let now = new Date(options.now || "2026-11-30T01:00:00Z"); // 日本時間 10:00

  function sheet(name) {
    const rows = sheets[name];
    return {
      getLastRow: () => rows.length,
      appendRow: (row) => { rows.push(row.map(String)); },
      setFrozenRows: () => {},
      getRange: (startRow, startColumn, count, width) => ({
        setNumberFormat: () => {},
        getDisplayValues: () => rows.slice(startRow - 1, startRow - 1 + count).map((row) => {
          const copy = row.slice(startColumn - 1, startColumn - 1 + width);
          while (copy.length < width) copy.push("");
          return copy;
        }),
      }),
    };
  }

  const cache = {};

  const context = {
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now.getTime()])); } },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (name) => (name in sheets ? sheet(name) : null),
        insertSheet: (name) => { sheets[name] = []; return sheet(name); },
      }),
      flush: () => {},
    },
    LockService: {
      getScriptLock: () => {
        let held = false;
        return {
          waitLock: () => { if (options.lockBusy) throw new Error("timeout"); held = true; },
          releaseLock: () => { held = false; },
          hasLock: () => held,
        };
      },
    },
    Utilities: {
      formatDate: (date, timezone, format) => {
        const local = new Date(date.getTime() + 9 * 3600 * 1000).toISOString();
        const day = local.slice(0, 10);
        if (format === "yyyy-MM-dd") return day;
        if (format === "yyyy-MM-dd HH:mm") return day + " " + local.slice(11, 16);
        return day + " " + local.slice(11, 19);
      },
      sleep: (ms) => { sleeps.push(ms); },
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => (key in properties ? properties[key] : null) }) },
    CacheService: {
      getScriptCache: () => ({
        get: (key) => (cache[key] && cache[key].until > now.getTime() ? cache[key].value : null),
        put: (key, value, seconds) => { cache[key] = { value, until: now.getTime() + seconds * 1000 }; },
      }),
    },
    UrlFetchApp: {
      fetch: (url, params) => {
        posts.push({ url, payload: JSON.parse(params.payload) });
        const next = responses.length ? responses.shift() : 200;
        if (next === "throw") throw new Error("network down");
        return { getResponseCode: () => next };
      },
    },
    MailApp: { sendEmail: (mail) => { mails.push(mail); } },
    Logger: { log: () => {} },
    Session: { getEffectiveUser: () => ({ getEmail: () => "owner@example.com" }) },
    ScriptApp: {
      getProjectTriggers: () => [],
      deleteTrigger: () => {},
      newTrigger: (name) => {
        const builder = { handler: name };
        ["timeBased", "everyDays", "atHour", "inTimezone"].forEach((m) => { builder[m] = () => builder; });
        builder.create = () => { context.triggers.push(name); };
        return builder;
      },
    },
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: (text) => ({ text, setMimeType() { return this; } }),
    },
    triggers: [],
  };
  vm.createContext(context);
  vm.runInContext(read("logic.js") + "\n" + read("main.js"), context);
  return { context, sheets, mails, posts, sleeps, setNow: (value) => { now = new Date(value); } };
}

function post(env, data) {
  const output = env.context.doPost({ postData: { contents: JSON.stringify(data) } });
  return JSON.parse(output.text);
}

const RESERVATION = {
  type: "予約", name: "見本 太郎", email: "taro@example.com", phone: "090-0000-0000",
  date: "2026-12-01", time: "11:00", party: "2", message: "窓側希望",
};

test("初期設定で、見出しと毎朝のまとめが用意される", () => {
  const env = createEnvironment();
  env.context.setup();
  assert.equal(env.sheets["受付一覧"][0][0], "受付番号");
  assert.equal(env.sheets["受付一覧"][0].length, 12);
  assert.deepEqual(env.context.triggers, ["sendDailyReminder"]);
});

test("受付: シートに1行追加し、通知と自動返信を送る", () => {
  const env = createEnvironment({
    properties: { SLACK_WEBHOOK_URL: "https://hooks.slack.example/x", DISCORD_WEBHOOK_URL: "https://discord.example/y" },
  });
  env.context.setup();
  const result = post(env, RESERVATION);

  assert.deepEqual(result, { ok: true, status: "accepted", receipt: "R-20261130-001" });
  assert.deepEqual(Array.from(env.sheets["受付一覧"][1]), [
    "R-20261130-001", "2026-11-30 10:00", "予約", "見本 太郎", "taro@example.com", "090-0000-0000",
    "2026-12-01", "11:00", "2", "窓側希望", "未対応", "",
  ]);
  assert.equal(env.posts.length, 2);
  assert.ok(env.posts[0].payload.text.startsWith("【予約が入りました】R-20261130-001"));
  assert.ok(env.posts[1].payload.content.includes("見本 太郎 様"));
  assert.equal(env.mails.length, 1);
  assert.equal(env.mails[0].to, "taro@example.com");
  assert.equal(env.mails[0].subject, "【見本カフェ】ご予約を受け付けました(R-20261130-001)");
});

test("入力の誤りは記録せず、理由を返す", () => {
  const env = createEnvironment();
  env.context.setup();
  const result = post(env, Object.assign({}, RESERVATION, { email: "" }));
  assert.equal(result.ok, false);
  assert.equal(result.status, "invalid");
  assert.ok(result.errors.email);
  assert.equal(env.sheets["受付一覧"].length, 1);
  assert.equal(env.mails.length, 0);
});

test("満席・二重送信・自動投稿は、行を増やさない", () => {
  const env = createEnvironment({ properties: { SLOT_CAPACITY: "1" } });
  env.context.setup();
  assert.equal(post(env, RESERVATION).status, "accepted");
  assert.equal(post(env, RESERVATION).status, "duplicate");
  const full = post(env, Object.assign({}, RESERVATION, { email: "other@example.com" }));
  assert.equal(full.status, "full");
  const spam = post(env, Object.assign({}, RESERVATION, { email: "bot@example.com", time: "12:00", website: "x" }));
  assert.deepEqual(spam, { ok: true, status: "accepted", receipt: "" });
  assert.equal(env.sheets["受付一覧"].length, 2);
});

test("定休日の設定(スクリプト プロパティ)が判断に使われる", () => {
  const env = createEnvironment({ properties: { CLOSED_WEEKDAYS: "2" } }); // 火曜を定休日にする
  env.context.setup();
  assert.equal(post(env, RESERVATION).errors.date, "この日は定休日です");
});

test("通知に失敗したら、間隔を広げて3回まで試し、だめなら記録して持ち主に知らせる", () => {
  const env = createEnvironment({
    properties: { SLACK_WEBHOOK_URL: "https://hooks.slack.example/x" },
    responses: [500, "throw", 503],
  });
  env.context.setup();
  const result = post(env, RESERVATION);

  assert.equal(result.status, "accepted"); // 通知に失敗しても、受付は成立している
  assert.equal(env.posts.length, 3);
  assert.deepEqual(env.sleeps, [2000, 4000]);
  assert.ok(env.sheets["ログ"].some((row) => row[1] === "エラー" && row[2].includes("Slack への通知に失敗")));
  assert.ok(env.mails.some((mail) => mail.to === "owner@example.com" && mail.subject.includes("通知に失敗")));
  assert.ok(env.mails.some((mail) => mail.to === "taro@example.com")); // 自動返信は送る
});

test("設定の誤り(404など)は、やり直さない", () => {
  const env = createEnvironment({ properties: { SLACK_WEBHOOK_URL: "https://hooks.slack.example/x" }, responses: [404] });
  env.context.setup();
  post(env, RESERVATION);
  assert.equal(env.posts.length, 1);
  assert.deepEqual(env.sleeps, []);
});

test("一時的な失敗のあとに成功したら、エラーにしない", () => {
  const env = createEnvironment({ properties: { SLACK_WEBHOOK_URL: "https://hooks.slack.example/x" }, responses: [429, 200] });
  env.context.setup();
  post(env, RESERVATION);
  assert.equal(env.posts.length, 2);
  assert.ok(!env.sheets["ログ"].some((row) => row[1] === "エラー"));
});

test("混み合っているときは、記録せずに案内を返す", () => {
  const env = createEnvironment({ lockBusy: true });
  env.context.setup();
  const result = post(env, RESERVATION);
  assert.equal(result.status, "busy");
  assert.equal(env.sheets["受付一覧"].length, 1);
});

test("読み取れない送信内容は、エラーとして返す", () => {
  const env = createEnvironment();
  env.context.setup();
  const output = env.context.doPost({ postData: { contents: "これはJSONではない" } });
  assert.equal(JSON.parse(output.text).status, "invalid");
});

test("毎朝のまとめ: 予約がある日だけ通知する", () => {
  const env = createEnvironment({ properties: { SLACK_WEBHOOK_URL: "https://hooks.slack.example/x" } });
  env.context.setup();
  env.context.sendDailyReminder();
  assert.equal(env.posts.length, 0);

  post(env, RESERVATION); // 12/1(明日)の予約
  env.posts.length = 0;
  env.context.sendDailyReminder();
  assert.equal(env.posts.length, 1);
  assert.ok(env.posts[0].payload.text.includes("■ 明日の予約 1件"));
});

test("Googleフォームからの送信も、同じ流れで受け付ける", () => {
  const env = createEnvironment();
  env.context.setup();
  env.context.onFormSubmit({
    namedValues: {
      種別: ["問い合わせ"], お名前: ["見本 花子"], メール: ["hanako@example.com"], 内容: ["駐車場はありますか"],
    },
  });
  assert.equal(env.sheets["受付一覧"][1][0], "Q-20261130-001");
  assert.equal(env.mails[0].to, "hanako@example.com");
});

test("動作確認用の関数: 外部に公開しなくても、1件を受け付けて流れを確かめられる", () => {
  const env = createEnvironment({ properties: { SLACK_WEBHOOK_URL: "https://hooks.slack.example/x" } });
  env.context.setup();
  const first = env.context.testSubmission();
  assert.equal(first.status, "accepted");
  assert.equal(env.sheets["受付一覧"][1][3], "動作確認 太郎");
  assert.equal(env.mails[0].to, "owner@example.com"); // 確認メールは実行した本人に届く
  assert.equal(env.posts.length, 1);

  // 続けて実行しても、空いている別の時間で受け付けられる
  const second = env.context.testSubmission();
  assert.equal(second.status, "accepted");
  assert.notEqual(env.sheets["受付一覧"][2][7], env.sheets["受付一覧"][1][7]);
});

const SLACK = { SLACK_WEBHOOK_URL: "https://hooks.slack.example/x" };
const texts = (env) => env.posts.map((p) => p.payload.text);

test("人数を直して送り直すと、新しい受付として記録し、通知とメールも出る", () => {
  const env = createEnvironment({ properties: SLACK });
  env.context.setup();
  post(env, RESERVATION);
  assert.deepEqual(post(env, Object.assign({}, RESERVATION, { party: "4" })), { ok: true, status: "accepted", receipt: "R-20261130-002" });
  assert.deepEqual(env.sheets["受付一覧"].slice(1).map((row) => row[8]), ["2", "4"]);
  assert.equal(env.mails.length, 2);
  assert.ok(texts(env)[1].includes("(R-20261130-001)"));
});

test("直した予約が満席で断られたら、お店に知らせる", () => {
  const env = createEnvironment({ properties: Object.assign({ SLOT_CAPACITY: "1" }, SLACK) });
  env.context.setup();
  post(env, RESERVATION);
  assert.equal(post(env, Object.assign({}, RESERVATION, { party: "4" })).status, "full");
  assert.equal(env.posts.length, 2);
  assert.ok(texts(env)[1].includes("R-20261130-001"));
});

test("同じアドレスへ続けて送らせようとしても、メールは1時間に3通で止まり、お店には1回だけ知らせる", () => {
  const env = createEnvironment({ properties: SLACK });
  env.context.setup();
  const send = (n) => post(env, { type: "問い合わせ", name: "n", email: "victim@example.com", message: "m" + n });
  for (let n = 1; n <= 3; n++) assert.equal(send(n).status, "accepted");
  for (let n = 4; n <= 20; n++) {
    const refused = send(n);
    assert.equal(refused.ok, false);
    assert.equal(refused.status, "limited");
    assert.ok(refused.errors.form);
  }
  assert.equal(env.mails.length, 3);
  assert.equal(env.sheets["受付一覧"].length, 4);
  assert.equal(texts(env).filter((text) => text.includes("1時間の上限")).length, 1);
  assert.equal(env.sheets["ログ"].filter((row) => row[1] === "制限").length, 1);
  env.setNow("2026-11-30T02:00:00Z"); // 1時間後
  assert.equal(send(21).status, "accepted");
});

test("全体で1時間に30件をこえたら、確認メールだけを止め、記録と通知は続ける", () => {
  const env = createEnvironment({ properties: SLACK });
  env.context.setup();
  let last;
  for (let n = 1; n <= 40; n++) last = post(env, { type: "問い合わせ", name: "n", email: "v" + n + "@example.com", message: "m" });
  assert.equal(last.status, "accepted");
  assert.equal(last.mailed, false); // 画面で、メールが届かないことを伝える
  assert.equal(env.mails.length, 30);
  assert.equal(env.sheets["受付一覧"].length, 41);
  assert.equal(texts(env).filter((text) => text.startsWith("【お問い合わせが届きました】")).length, 40);
  assert.equal(texts(env).filter((text) => text.startsWith("【お知らせ】")).length, 1);
});

function googleForm(env, changes) {
  const values = Object.assign({ 種別: "予約", お名前: "見本 花子", メール: "hanako@example.com", 希望日: "2026/12/01", 希望時間: "11:00:00", 人数: "2" }, changes);
  env.context.onFormSubmit({ namedValues: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, [value]])) });
}

test("Googleフォーム: 2026/12/01 と 11:00:00 の形でも、予約を受け付ける", () => {
  const env = createEnvironment();
  env.context.setup();
  googleForm(env);
  assert.deepEqual(Array.from(env.sheets["受付一覧"][1]).slice(6, 8), ["2026-12-01", "11:00"]);
  assert.equal(env.mails.length, 1);
});

test("Googleフォーム: 受け付けられなかった送信は、ログに残してお店に知らせる", () => {
  for (const [changes, reason] of [
    [{}, "満席"], [{ 希望日: "2026/12/02" }, "定休日"], [{ 希望日: "あした" }, "希望日の形"],
  ]) {
    const env = createEnvironment({ properties: Object.assign({ SLOT_CAPACITY: "1" }, SLACK) });
    env.context.setup();
    post(env, RESERVATION);
    googleForm(env, changes);
    assert.equal(env.sheets["受付一覧"].length, 2);
    const log = env.sheets["ログ"].filter((row) => row[1] === "受付できず");
    assert.equal(log.length, 1);
    assert.ok(log[0][2].includes(reason) && log[0][2].includes("hanako@example.com"));
    assert.ok(texts(env)[1].includes(reason) && texts(env)[1].includes("hanako@example.com"));
  }
});

test("Googleフォーム: 通知先がなければ、受け付けられなかったことを持ち主にメールする", () => {
  const env = createEnvironment();
  env.context.setup();
  googleForm(env, { 希望日: "2026/12/02" });
  assert.equal(env.mails.length, 1);
  assert.equal(env.mails[0].to, "owner@example.com");
  assert.ok(env.mails[0].body.includes("定休日"));
});

test("Googleフォーム: 1時間の上限で断った送信も、中身をログに残す", () => {
  const env = createEnvironment({ properties: SLACK });
  env.context.setup();
  for (let n = 1; n <= 5; n++) googleForm(env, { 種別: "問い合わせ", 内容: "質問" + n });
  assert.equal(env.sheets["受付一覧"].length, 4);
  const log = env.sheets["ログ"].filter((row) => row[1] === "受付できず").map((row) => row[2]);
  assert.equal(log.length, 2);
  assert.ok(log[0].includes("質問4") && log[1].includes("質問5"));
  assert.equal(texts(env).length, 4); // 受付3件と、上限のお知らせ1回
});

test("定休日を「なし」にすると水曜も受け付け、設定しないと水曜は断る", () => {
  const wednesday = Object.assign({}, RESERVATION, { date: "2026-12-02" });
  for (const none of ["なし", "none", ""]) {
    const env = createEnvironment({ properties: { CLOSED_WEEKDAYS: none } });
    env.context.setup();
    assert.equal(post(env, wednesday).status, "accepted", none);
  }
  const env = createEnvironment();
  env.context.setup();
  assert.equal(post(env, wednesday).errors.date, "この日は定休日です");
});

const CALLS = "<!channel> <!here> <!everyone> <@U012AB3CD> <#C123ABC456> @everyone @here <@123> A&B";
const CALLING = { type: "問い合わせ", name: "<!here>", email: "a@example.com", message: CALLS };

test("Slackへの通知: 入力に呼び出しの文字があっても、ただの文字として送る", () => {
  const env = createEnvironment({ properties: SLACK });
  env.context.setup();
  post(env, CALLING);
  googleForm(env, { 希望日: "<!channel>" }); // 受け付けられなかったときのお知らせも同じ
  assert.equal(env.posts.length, 2);
  for (const text of texts(env)) assert.ok(!/[<>]/.test(text));
  assert.ok(texts(env)[0].includes("&lt;!channel&gt;") && texts(env)[0].includes("A&amp;B"));
  assert.ok(!("link_names" in env.posts[0].payload) && !("parse" in env.posts[0].payload)); // 付けると @here などが呼び出しになりうる
  // 表の記録とメールの文は、入力のまま
  assert.equal(env.sheets["受付一覧"][1][9], CALLS);
  assert.ok(env.mails[0].body.includes(CALLS));
});

test("Discordへの通知: どの呼び出しも働かない指定を、必ず付ける", () => {
  const env = createEnvironment({ properties: { DISCORD_WEBHOOK_URL: "https://discord.example/y" } });
  env.context.setup();
  post(env, CALLING);
  googleForm(env, { 希望日: "@everyone" });
  assert.equal(env.posts.length, 2);
  for (const { payload } of env.posts) assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.ok(env.posts[0].payload.content.includes(CALLS)); // 文字としては、そのまま読める
});
