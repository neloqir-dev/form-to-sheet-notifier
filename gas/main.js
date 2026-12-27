/**
 * Google Apps Script 側の処理(スプレッドシートへの記録、通知、自動返信、毎朝のまとめ)。
 *
 * 判断と文面づくりは logic.js に分けてあり、このファイルはGoogleの機能を呼ぶ部分だけを持ちます。
 * 設定は「プロジェクトの設定 → スクリプト プロパティ」に登録します(コードには書きません)。
 *
 *   SLACK_WEBHOOK_URL   … Slackの通知先(使う場合)
 *   DISCORD_WEBHOOK_URL … Discordの通知先(使う場合)
 *   OWNER_EMAIL         … 通知に失敗したときの連絡先(省略時は、このスクリプトの持ち主)
 *   SHOP_NAME           … 自動返信メールに入れる店名
 *   SLOT_CAPACITY       … 同じ日時に受けられる予約の組数(省略時は2)
 *   CLOSED_WEEKDAYS     … 定休日。0=日曜 … 6=土曜 をカンマ区切りで(例: 3 や 1,2)。
 *                         定休日がなければ「なし」。設定しないと、水曜が定休日になる
 *   MAX_PER_EMAIL_PER_HOUR … 同じメールアドレスから、1時間に受け付ける件数(省略時は3)
 *   MAX_MAILS_PER_HOUR  … 1時間の受付がこの件数になったら、確認メールを止める(省略時は30)
 */

var SHEET_ENTRIES = "受付一覧";
var SHEET_LOG = "ログ";
var TIMEZONE = "Asia/Tokyo";
var NOTIFY_ATTEMPTS = 3;

/** 最初に1回だけ実行する。シートと見出し、毎朝9時のまとめを用意する。 */
function setup() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var entries = book.getSheetByName(SHEET_ENTRIES) || book.insertSheet(SHEET_ENTRIES);
  if (entries.getLastRow() === 0) {
    entries.appendRow(FormLogic.HEADERS);
    entries.setFrozenRows(1);
    entries.getRange("A:L").setNumberFormat("@"); // 日付や電話番号が勝手に書きかえられないよう、文字として扱う
  }
  var log = book.getSheetByName(SHEET_LOG) || book.insertSheet(SHEET_LOG);
  if (log.getLastRow() === 0) {
    log.appendRow(["日時", "種類", "内容"]);
    log.setFrozenRows(1);
  }

  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === "sendDailyReminder") ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger("sendDailyReminder").timeBased().everyDays(1).atHour(9).inTimezone(TIMEZONE).create();
  writeLog_("情報", "初期設定を行いました");
}

/** 公開フォーム(docs/index.html)からの送信を受け取る。 */
function doPost(e) {
  var raw;
  try {
    raw = JSON.parse(e.postData.contents);
  } catch (error) {
    return json_({ ok: false, status: "invalid", errors: { form: "送信内容を読み取れませんでした" } });
  }
  return json_(handleSubmission_(raw));
}

/** 動作確認用。ブラウザでURLを開くと、受付できる状態かどうかが分かる。 */
function doGet() {
  return json_({ ok: true, message: "受付フォームの送信先は動いています" });
}

/** Googleフォームを使う場合の入口(フォームの「送信時」に実行する設定にする)。 */
function onFormSubmit(e) {
  var values = e.namedValues || {};
  var pick = function (name) { return values[name] ? values[name][0] : ""; };
  var raw = {
    type: pick("種別"), name: pick("お名前"), email: pick("メール"), phone: pick("電話"),
    date: pick("希望日"), time: pick("希望時間"), party: pick("人数"), message: pick("内容")
  };
  var result = handleSubmission_(raw);
  if (!result.ok) reportRefused_(raw, result);
}

/** Googleフォームでは、受け付けられなくてもお客様の画面に理由を出せない。捨てずに、ログに残してお店に知らせる。 */
function reportRefused_(raw, result) {
  var errors = result.errors || {};
  var fields = Object.keys(errors).filter(function (key) { return key !== "form"; });
  var reason = fields.length ? fields.map(function (key) { return errors[key]; }).join(" / ") : errors.form;
  var content = [
    ["種別", raw.type], ["お名前", raw.name], ["メール", raw.email], ["電話", raw.phone],
    ["希望日", raw.date], ["希望時間", raw.time], ["人数", raw.party], ["内容", raw.message]
  ].filter(function (pair) { return pair[1]; }).map(function (pair) { return pair[0] + ": " + pair[1]; });
  writeLog_("受付できず", ["理由: " + reason].concat(content).join("\n"));
  if (result.status === "limited") return; // 件数の上限は、受付の側で1時間に1回だけ知らせている
  tellShop_(["【Googleフォームの送信を受け付けられませんでした】", "理由: " + reason].concat(content,
    ["お客様には伝わっていません。お店からご連絡ください"]).join("\n"));
}

/**
 * 動作確認用。エディタの上部でこの関数を選んで「実行」を押すと、架空の予約を1件受け付ける。
 * 送信先を外部に公開しなくても、記録・通知・確認メールまでの流れを確かめられる。
 * 確認メールは、実行した本人のアドレスに届く。
 */
function testSubmission() {
  var slots = FormLogic.timeSlots(settings_());
  var result = null;
  for (var offset = 2; offset < 9 && !(result && result.status === "accepted"); offset++) {
    var day = Utilities.formatDate(new Date(new Date().getTime() + offset * 24 * 60 * 60 * 1000), TIMEZONE, "yyyy-MM-dd");
    for (var i = 0; i < slots.length; i++) {
      result = handleSubmission_({
        type: "予約", name: "動作確認 太郎", email: Session.getEffectiveUser().getEmail(),
        phone: "090-0000-0000", date: day, time: slots[i], party: "2", message: "動作確認の予約です"
      });
      // 定休日なら次の日へ。満席・二重送信なら次の時間へ
      if (result.status !== "full" && result.status !== "duplicate") break;
    }
    if (result.status === "limited") break; // 1時間の上限。時間をおいてから、もう一度実行する
  }
  Logger.log(JSON.stringify(result));
  return result;
}

function handleSubmission_(raw) {
  // 同時に2件届いても、受付番号や満席の判定が食い違わないよう、1件ずつ順番に処理する
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (error) {
    writeLog_("エラー", "混み合っていて受け付けられませんでした");
    return { ok: false, status: "busy", errors: { form: "ただいま混み合っています。少し待ってからもう一度お試しください" } };
  }

  try {
    var now = new Date();
    var today = Utilities.formatDate(now, TIMEZONE, "yyyy-MM-dd");
    var receivedAt = Utilities.formatDate(now, TIMEZONE, "yyyy-MM-dd HH:mm");
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ENTRIES);
    var rows = readRows_(sheet);
    var result = FormLogic.decide(raw, rows, today, receivedAt, settings_());

    if (result.status === "spam") {
      writeLog_("情報", "自動投稿とみられる送信を受け付けませんでした");
      return { ok: true, status: "accepted", receipt: "" }; // 相手に手がかりを与えないよう、成功と同じ返事をする
    }
    if (result.status === "duplicate") {
      return { ok: true, status: "duplicate", receipt: "" };
    }
    if (result.status !== "accepted") {
      lock.releaseLock(); // 知らせている間、ほかの受付を待たせない
      if (result.status === "limited") {
        reportOnce_("limited:" + result.input.email, "同じアドレスからの受付が1時間の上限をこえたため、受け付けませんでした: " + result.input.email);
      } else if (result.status === "full" && result.earlier) {
        reportOnce_("full:" + result.input.email, result.earlier + " と同じアドレス・同じ日時の予約が、満席のため受け付けられませんでした。予約を直したかったのかもしれません: " + result.input.email);
      }
      return { ok: false, status: result.status, errors: result.errors };
    }

    sheet.appendRow(result.row);
    SpreadsheetApp.flush();
    lock.releaseLock();

    // 記録が済んでから知らせる。通知や返信に失敗しても、受付そのものは取り消さない
    notify_(result.notification);
    var mailed = false;
    if (result.mailHeld) reportOnce_("mailHeld", "受付が急に増えているため、確認メールを止めています。記録と通知は続けています");
    else mailed = sendAutoReply_(result.input.email, result.reply);
    var answer = { ok: true, status: "accepted", receipt: result.receipt };
    if (!mailed) answer.mailed = false; // 画面で「確認のメールは送れませんでした」と伝える
    return answer;
  } catch (error) {
    writeLog_("エラー", "受付の途中で失敗しました: " + error);
    alertOwner_("受付の処理に失敗しました", String(error));
    return { ok: false, status: "error", errors: { form: "送信に失敗しました。お手数ですが、お電話でご連絡ください" } };
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

/** 毎朝9時に自動で実行される。今日・明日の予約と、返事待ちのお問い合わせを知らせる。 */
function sendDailyReminder() {
  var today = Utilities.formatDate(new Date(), TIMEZONE, "yyyy-MM-dd");
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ENTRIES);
  var message = FormLogic.buildReminder(readRows_(sheet), today);
  if (message) notify_(message);
}

function readRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, FormLogic.HEADERS.length).getDisplayValues();
}

function settings_() {
  var props = PropertiesService.getScriptProperties();
  return {
    shopName: props.getProperty("SHOP_NAME"),
    slotCapacity: Number(props.getProperty("SLOT_CAPACITY")) || null,
    maxPerEmailPerHour: Number(props.getProperty("MAX_PER_EMAIL_PER_HOUR")) || null,
    maxMailsPerHour: Number(props.getProperty("MAX_MAILS_PER_HOUR")) || null,
    closedWeekdays: FormLogic.parseClosedWeekdays(props.getProperty("CLOSED_WEEKDAYS"))
  };
}

/** 通知先があれば Slack / Discord へ、なければ持ち主へのメールで、お店に知らせる。 */
function tellShop_(message) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty("SLACK_WEBHOOK_URL") || props.getProperty("DISCORD_WEBHOOK_URL")) notify_(message);
  else alertOwner_("お店へのお知らせ", message);
}

/** 同じことを何度も知らせないよう、1時間に1回だけ、ログに残してお店に知らせる。 */
function reportOnce_(key, message) {
  try {
    var cache = CacheService.getScriptCache();
    var shortKey = key.slice(0, 200);
    if (cache.get(shortKey)) return;
    cache.put(shortKey, "1", 3600);
  } catch (error) {
    // 覚えておけないときは、知らせるほうを選ぶ
  }
  writeLog_("制限", message);
  tellShop_("【お知らせ】" + message);
}

/** Slackでは <!channel> や <@…> が呼び出しになるので、< > & を、ただの文字として送る形に変える。 */
function slackText_(message) {
  return message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** SlackとDiscordに送る。失敗したら間隔を広げて3回までやり直し、だめなら記録して持ち主にメールする。 */
function notify_(message) {
  var props = PropertiesService.getScriptProperties();
  var targets = [];
  if (props.getProperty("SLACK_WEBHOOK_URL")) {
    targets.push({ name: "Slack", url: props.getProperty("SLACK_WEBHOOK_URL"), payload: { text: slackText_(message) } });
  }
  if (props.getProperty("DISCORD_WEBHOOK_URL")) {
    targets.push({ name: "Discord", url: props.getProperty("DISCORD_WEBHOOK_URL"), payload: {
      content: message.slice(0, 1900),
      allowed_mentions: { parse: [] } // 入力に @everyone などがあっても、呼び出しにしない
    } });
  }
  targets.forEach(function (target) {
    var lastError = "";
    for (var attempt = 1; attempt <= NOTIFY_ATTEMPTS; attempt++) {
      try {
        var response = UrlFetchApp.fetch(target.url, {
          method: "post",
          contentType: "application/json",
          payload: JSON.stringify(target.payload),
          muteHttpExceptions: true
        });
        var code = response.getResponseCode();
        if (code >= 200 && code < 300) return;
        lastError = "HTTP " + code;
        if (code < 500 && code !== 429) break; // 設定の誤りなどは、やり直しても直らない
      } catch (error) {
        lastError = String(error);
      }
      if (attempt < NOTIFY_ATTEMPTS) Utilities.sleep(2000 * Math.pow(2, attempt - 1));
    }
    writeLog_("エラー", target.name + " への通知に失敗しました(" + lastError + ")");
    alertOwner_(target.name + " への通知に失敗しました", message);
  });
}

function sendAutoReply_(email, reply) {
  try {
    MailApp.sendEmail({ to: email, subject: reply.subject, body: reply.body });
    return true;
  } catch (error) {
    writeLog_("エラー", "自動返信メールを送れませんでした: " + error);
    return false;
  }
}

function alertOwner_(subject, body) {
  try {
    var owner = PropertiesService.getScriptProperties().getProperty("OWNER_EMAIL") || Session.getEffectiveUser().getEmail();
    if (owner) MailApp.sendEmail({ to: owner, subject: "【受付フォーム】" + subject, body: body });
  } catch (error) {
    // メールも送れない場合は、ログだけを残す
  }
}

function writeLog_(kind, message) {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_LOG);
    if (sheet) sheet.appendRow([Utilities.formatDate(new Date(), TIMEZONE, "yyyy-MM-dd HH:mm:ss"), kind, message]);
  } catch (error) {
    // ログが書けなくても、受付の処理は続ける
  }
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
