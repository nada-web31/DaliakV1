(function () {
  var el = function (id) { return document.getElementById(id); };
  var mode = "login", csrf = "";
  function show(user) {
    el("navAccount").textContent = user ? "حسابي" : "تسجيل الدخول";
    if (!el("authForm")) return;
    el("authBox").hidden = !!user;
    el("profileBox").hidden = !user;
    el("profileList").textContent = "";
    if (!user) return;
    [["الاسم", user.name || "—"], ["البريد", user.email], ["الموبايل", user.phone || "—"],
     ["نوع الحساب", user.role == "owner" ? "مالك الموقع" : "مستخدم"],
     ["تاريخ التسجيل", new Date(user.createdAt).toLocaleDateString("ar-EG")]].forEach(function (row) {
      ["dt", "dd"].forEach(function (tag, i) {
        var node = document.createElement(tag); node.textContent = row[i]; el("profileList").appendChild(node);
      });
    });
  }
  async function api(path, body) {
    try {
      var res = await fetch("/api/account/" + path, body ? { method: "POST", headers: { "Content-Type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify(body) } : {});
      return await res.json();
    } catch (e) { return { status: "invalid", title: "تعذر الاتصال بالخادم." }; }
  }
  document.querySelectorAll(".tab").forEach(function (tab) {
    tab.addEventListener("click", function () {
      mode = tab.dataset.mode;
      document.querySelectorAll(".tab").forEach(function (t) { t.classList.toggle("on", t == tab); });
      document.querySelectorAll(".reg").forEach(function (f) { f.hidden = mode == "login"; });
      el("acSubmit").textContent = mode == "login" ? "تسجيل الدخول" : "إنشاء الحساب";
      el("acOut").textContent = "";
    });
  });
  if (el("authForm")) el("authForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    var r = await api(mode, { name: el("acName").value, phone: el("acPhone").value, email: el("acEmail").value, password: el("acPass").value });
    if (r.user) { csrf = r.csrf; el("authForm").reset(); el("acOut").textContent = ""; show(r.user); }
    else { el("acOut").className = "out err"; el("acOut").textContent = r.title; }
  });
  if (el("acLogout")) el("acLogout").addEventListener("click", async function () {
    var r = await api("logout", {});
    if (r.status == "clear") show(null);
  });
  api("me").then(function (r) { if (r.user) { csrf = r.csrf; show(r.user); } });
  // تمييز القسم الحالي في الهيدر
  var links = document.querySelectorAll("header nav a");
  var observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) links.forEach(function (a) { a.classList.toggle("active", a.hash == "#" + e.target.id); });
    });
  }, { rootMargin: "-40% 0px -55% 0px" });
  document.querySelectorAll("main section").forEach(function (s) { observer.observe(s); });
})();

// ظهور العناصر عند النزول إليها
(function () {
  if (!("IntersectionObserver" in window)) return;
  var watcher = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) { e.target.classList.add("seen"); watcher.unobserve(e.target); }
    });
  }, { threshold: 0.12 });
  document.querySelectorAll("main section h2, main section .card, .stairs li, .chips span").forEach(function (node) {
    node.classList.add("reveal");
    watcher.observe(node);
  });
})();

// اختيار طريقة التحقق
(function () {
  var el = function (id) { return document.getElementById(id); };
  var buttons = document.querySelectorAll(".method");
  if (!buttons.length) return;
  function pick(method) {
    buttons.forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.method == method)); });
    el("uploadCard").hidden = method != "upload";
    el("scan").hidden = method != "qr";
    el("manual").hidden = method != "manual";
    document.querySelector("#verify .result").hidden = method != "manual";
    document.querySelector("#verify .two").hidden = !method;
    if (method != "qr") el("stopQrCamera").click();
  }
  buttons.forEach(function (b) {
    b.addEventListener("click", function () {
      pick(b.dataset.method);
      document.querySelector("#verify .two").scrollIntoView({ block: "nearest" });
    });
  });
  document.querySelectorAll('a[href="#scan"]').forEach(function (a) { a.addEventListener("click", function () { pick("qr"); }); });
  document.addEventListener("receipt-read", function () {
    pick("manual");
    el("formOut").className = "out ok";
    el("formOut").textContent = "تمت قراءة الصورة. راجع الرقم والمبلغ والتاريخ ثم اضغط «تحقق».";
  });
  pick(location.hash == "#scan" ? "qr" : "");
})();

// تسجيل الدخول يفتح لوحده داخل نفس الصفحة
(function () {
  function route() {
    var auth = location.hash == "#account";
    var was = document.body.classList.contains("auth");
    document.body.classList.toggle("auth", auth);
    if (auth) window.scrollTo(0, 0);
    else if (was) {
      var target = document.getElementById(location.hash.slice(1));
      if (target) target.scrollIntoView(); else window.scrollTo(0, 0);
    }
  }
  window.addEventListener("hashchange", route);
  route();
})();
