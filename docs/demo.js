// 画面の演出:送信したあと、記録 → 通知 → 返信 → 毎朝のまとめ の順に進む様子を見せる。
// 入力内容はどこにも送信しない(デモのときだけ動く)。
(function () {
  "use strict";

  var STEP_MS = 700;
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var timers = [];

  document.addEventListener("form:accepted", function (event) {
    timers.forEach(clearTimeout);
    timers = [];

    var ticket = document.getElementById("ticket");
    document.getElementById("ticket-number").textContent = event.detail.receipt;
    document.getElementById("ticket-note").textContent =
      event.detail.type === "予約" ? "ご予約を受け付けました" : "お問い合わせを受け付けました";
    ticket.hidden = false;
    ticket.classList.remove("is-in");
    void ticket.offsetWidth;
    ticket.classList.add("is-in");

    var steps = Array.prototype.slice.call(document.querySelectorAll("#flow li"));
    var panels = steps.map(function (step) { return document.getElementById(step.dataset.panel).closest(".panel"); });
    steps.forEach(function (step) { step.className = ""; });
    panels.forEach(function (panel) { panel.classList.remove("is-live"); panel.classList.add("is-waiting"); });

    steps.forEach(function (step, index) {
      timers.push(setTimeout(function () {
        if (index > 0) steps[index - 1].className = "is-done";
        step.className = "is-active";
        panels[index].classList.remove("is-waiting");
        panels[index].classList.add("is-live");
        if (index === steps.length - 1) {
          timers.push(setTimeout(function () { step.className = "is-done"; }, reduceMotion ? 0 : STEP_MS));
        }
      }, reduceMotion ? 0 : STEP_MS * index));
    });
  });
})();
