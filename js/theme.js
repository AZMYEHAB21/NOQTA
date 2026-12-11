// يحدد الثيم قبل أول رسم: اختيار المستخدم لو موجود، وإلا إعداد الجهاز (فاتح/داكن).
(function () {
  var theme = "dark";
  try {
    var saved = localStorage.getItem("noqta-theme");
    if (saved === "light" || saved === "dark") theme = saved;
    else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) theme = "light";
  } catch (e) {
    // التخزين مقفول: نكمل بالافتراضي.
  }
  document.documentElement.setAttribute("data-theme", theme);
  // يتابع تغيير إعداد الجهاز لو المستخدم مش مختار بنفسه.
  try {
    var media = window.matchMedia("(prefers-color-scheme: light)");
    var apply = function (event) {
      if (localStorage.getItem("noqta-theme")) return;
      document.documentElement.setAttribute("data-theme", event.matches ? "light" : "dark");
    };
    if (media.addEventListener) media.addEventListener("change", apply);
    else if (media.addListener) media.addListener(apply);
  } catch (e) {}
})();
