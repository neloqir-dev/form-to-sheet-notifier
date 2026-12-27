// フォームの送信先。
// 空のままだと「デモ」として動き、入力内容はどこにも送信・保存されません。
// 実際に使うときは、Google Apps Script を公開して発行されたURL(…/exec)を入れます。
window.FORM_ENDPOINT = "";

// 店の設定(画面の表示と、送信前の入力チェックに使います)。
// 受付の最終的な判断は、スプレッドシート側の設定(スクリプト プロパティ)で行われます。
window.FORM_SETTINGS = {
  shopName: "サンプル店",
  slotCapacity: 2,
  closedWeekdays: [3] // 定休日。0=日曜 … 6=土曜。定休日がなければ [] にします
};
