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
  const now = new Date(options.now || "2026-11-30T01:00:00Z"); // 日本時間 10:00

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
  return { context, sheets, mails, posts, sleeps };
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
