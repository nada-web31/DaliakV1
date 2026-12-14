"use strict";

var http = require("http");
var https = require("https");
var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
var sqlite = require("node:sqlite");

var port = process.env.PORT || 3000;
var httpsPort = process.env.HTTPS_PORT || 3443;
var host = "0.0.0.0";
var folder = __dirname;
var dataFolder = path.join(folder, "data");
var uploadsFolder = path.join(dataFolder, "uploads");
fs.mkdirSync(dataFolder, { recursive: true });
fs.mkdirSync(uploadsFolder, { recursive: true });

var ownerEmail = "dinaelqadry@gmail.com";
var db = new sqlite.DatabaseSync(path.join(dataFolder, "dalilak.db"));
db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY,
 email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('owner','company')),
 must_change_password INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
 id TEXT PRIMARY KEY,
 user_id INTEGER NOT NULL,
 csrf TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS company_requests (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 activity TEXT,
 email TEXT NOT NULL,
 phone TEXT,
 website TEXT,
 status TEXT NOT NULL DEFAULT 'pending',
 follow_up TEXT,
 created_at TEXT NOT NULL,
 reviewed_at TEXT
);
CREATE TABLE IF NOT EXISTS issuers (
 id INTEGER PRIMARY KEY,
 name TEXT NOT NULL,
 authorized INTEGER NOT NULL DEFAULT 0,
 integration_status TEXT NOT NULL DEFAULT 'غير مهيأ',
 created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invoice_records (
 id INTEGER PRIMARY KEY,
 number TEXT NOT NULL,
 amount REAL NOT NULL,
 date TEXT,
 type TEXT,
 issuer TEXT,
 source TEXT,
 created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS document_fingerprints (
 id INTEGER PRIMARY KEY,
 sha256 TEXT NOT NULL UNIQUE,
 number TEXT,
 amount REAL,
 date TEXT,
 issuer TEXT,
 reference TEXT,
 created_by INTEGER,
 created_at TEXT NOT NULL,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS audit_events (
 id INTEGER PRIMARY KEY,
 actor TEXT,
 action TEXT NOT NULL,
 details TEXT,
 created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS site_settings (
 key TEXT PRIMARY KEY,
 value TEXT NOT NULL
);
`);

function setting(key, fallback) {
  var row = db.prepare("SELECT value FROM site_settings WHERE key=?").get(key);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  db.prepare("INSERT INTO site_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, String(value));
}
setSetting("contactEmail", setting("contactEmail", "dinaelqadry@gmail.com"));
setSetting("contactPhone", setting("contactPhone", ""));
setSetting("privacy", setting("privacy", "نستخدم بيانات التحقق والتحقق من الشركات فقط لتنفيذ طلبات المستخدم ومراجعة التكاملات. بيانات طلبات الشركات خاصة ولا تظهر علنًا."));
setSetting("terms", setting("terms", "دليلك أداة مساعدة لمقارنة البيانات والسجلات المتاحة. لا تعني المطابقة تحققًا رسميًا، ويجب مراجعة المستندات والإشارات يدويًا."));

var secretFile = path.join(dataFolder, "secret.key");
function loadSecret() {
  if (process.env.DALILAK_SECRET) return process.env.DALILAK_SECRET;
  try { return fs.readFileSync(secretFile, "utf8").trim(); } catch (error) {
    var fresh = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(secretFile, fresh, { mode: 0o600 });
    return fresh;
  }
}
var secret = loadSecret();
function hmac(text) { return crypto.createHmac("sha256", secret).update(text).digest("hex"); }
function sha(text) { return crypto.createHash("sha256").update(text).digest("hex"); }

function scryptHash(password) {
  var salt = crypto.randomBytes(16).toString("hex");
  var derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return "scrypt$" + salt + "$" + derived;
}
function scryptVerify(password, encoded) {
  try {
    var parts = String(encoded).split("$");
    if (parts.length != 3 || parts[0] != "scrypt") return false;
    var actual = crypto.scryptSync(password, parts[1], 64).toString("hex");
    var expected = Buffer.from(parts[2], "hex");
    var candidate = Buffer.from(actual, "hex");
    return candidate.length == expected.length && crypto.timingSafeEqual(candidate, expected);
  } catch (error) { return false; }
}

function provisionOwner() {
  var existing = db.prepare("SELECT id FROM users WHERE email=?").get(ownerEmail);
  if (!existing && process.env.OWNER_PASSWORD) {
    db.prepare("INSERT INTO users(email,password_hash,role,must_change_password,created_at) VALUES(?,?,?,?,?)")
      .run(ownerEmail, scryptHash(process.env.OWNER_PASSWORD), "owner", 1, new Date().toISOString());
  }
}
provisionOwner();

var demoCount = db.prepare("SELECT COUNT(*) AS c FROM invoice_records").get().c;
if (!demoCount) {
  try {
    var demoFile = path.join(folder, "demo_invoices", "dataset.json");
    if (fs.existsSync(demoFile)) {
      var demoRecords = JSON.parse(fs.readFileSync(demoFile, "utf8"));
      var insertRecord = db.prepare(
        "INSERT INTO invoice_records(number,amount,date,type,issuer,source,created_at) VALUES(?,?,?,?,?,?,?)"
      );
      demoRecords.forEach(function (item) {
        insertRecord.run(normalizeNumber(item.number), getAmount(item.amount), normalizeDate(item.date),
          item.type || "", item.issuer || "", "مجموعة دليلك التجريبية", new Date().toISOString());
      });
    }
  } catch (error) {
    // Demo records are optional; verification remains operational without them.
  }
}

function audit(actor, action, details) {
  db.prepare("INSERT INTO audit_events(actor,action,details,created_at) VALUES(?,?,?,?)")
    .run(actor || "system", action, details ? JSON.stringify(details) : "", new Date().toISOString());
}

function toLatinDigits(text) {
  return String(text == null ? "" : text)
    .replace(/[٠-٩]/g, function (d) { return "٠١٢٣٤٥٦٧٨٩".indexOf(d); })
    .replace(/[۰-۹]/g, function (d) { return "۰۱۲۳۴۵۶۷۸۹".indexOf(d); });
}
function normalizeNumber(value) {
  var normalized = toLatinDigits(value).replace(/\s+/g, "").toUpperCase();
  if (/^\d+$/.test(normalized)) return normalized.replace(/^0+(?=\d)/, "");
  return normalized.replace(/([^\d])0+(?=\d+$)/, "$1");
}
function getAmount(value) {
  var number = parseFloat(toLatinDigits(value).replace(/[,٬\s]/g, ""));
  return isNaN(number) ? null : number;
}
function normalizeDate(value) {
  var text = toLatinDigits(value).trim();
  var iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return iso[1] + "-" + iso[2] + "-" + iso[3];
  var local = text.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})$/);
  if (local) {
    var a = +local[1], b = +local[2];
    var day = b > 12 ? b : a;
    var month = b > 12 ? a : b;
    if (day < 1 || day > 31 || month < 1 || month > 12) return "";
    return local[3] + "-" + ("0" + month).slice(-2) + "-" + ("0" + day).slice(-2);
  }
  return "";
}
function sameAmount(a, b) { return Math.abs(a - b) < 0.005; }
function result(status, title, findings) { return { status: status, title: title, findings: findings || [] }; }

function parseQR(qr) {
  var out = { number: "", amount: null, date: "", type: "" };
  var json = null;
  try { json = JSON.parse(qr); } catch (error) {}
  if (json && typeof json == "object") {
    out.number = json.number || json.num || json.id || "";
    out.amount = json.amount || json.total || null;
    out.date = json.date || "";
    out.type = json.type || "";
    return out;
  }
  try {
    var url = new URL(qr);
    if (url.protocol !== "http:" && url.protocol !== "https:") return out;
    out.number = url.searchParams.get("number") || url.searchParams.get("num") || url.searchParams.get("id") || "";
    out.amount = url.searchParams.get("amount") || url.searchParams.get("total");
    out.date = url.searchParams.get("date") || "";
  } catch (error) {
    out.number = qr;
  }
  return out;
}

function verifyInvoice(data) {
  var number = data.number;
  var amountInput = data.amount;
  var dateInput = data.date;
  if (data.qr) {
    var parsed = parseQR(String(data.qr).trim());
    number = parsed.number;
    amountInput = parsed.amount;
    dateInput = parsed.date;
  }
  number = normalizeNumber(number);
  if (!number) return result("invalid", "تعذر التحقق", ["لم يتم العثور على رقم فاتورة صالح."]);
  var amount = getAmount(amountInput);
  var date = normalizeDate(dateInput);
  var rows = db.prepare("SELECT * FROM invoice_records WHERE number=?").all(number);
  if (!rows.length) return result("warn", "غير مسجلة", ["لا يوجد سجل بهذا الرقم. هذا لا يعني أنها مزورة؛ راجع الجهة المُصدِرة."]);
  function state(entered, saved, same) { return entered == null || entered === "" || !saved && saved !== 0 ? "skip" : same ? "ok" : "bad"; }
  // عند تكرار الرقم نختار السجل الأقرب للبيانات المدخلة
  var best = rows.map(function (r) {
    var a = state(amount, r.amount, amount != null && sameAmount(amount, r.amount));
    var d = state(date, r.date, date == r.date);
    return { r: r, a: a, d: d, score: (a == "ok" ? 1 : 0) + (d == "ok" ? 1 : 0) };
  }).sort(function (x, y) { return y.score - x.score; })[0];
  var source = "المصدر: " + (best.r.source || "سجل دليلك التجريبي.");
  var out;
  if (best.a == "bad" || best.d == "bad") out = result("invalid", "يوجد اختلاف", [source]);
  else if (best.a == "skip" || best.d == "skip") out = result("warn", "تطابق جزئي، يلزم مراجعة", [source]);
  else out = result("clear", "مطابقة لسجل مسجل", [source]);
  out.checks = [{ label: "رقم الفاتورة", state: "ok" }, { label: "المبلغ", state: best.a }, { label: "التاريخ", state: best.d }];
  return out;
}

function registerCompany(data) {
  var name = String(data.name || "").trim();
  var activity = String(data.activity || data.type || "").trim();
  var email = String(data.email || "").trim().toLowerCase();
  var phone = String(data.phone || "").trim();
  var website = String(data.website || "").trim();
  if (name.length < 2) return result("invalid", "اسم الشركة مطلوب.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return result("invalid", "البريد الإلكتروني غير صالح.");
  if (website && !/^https?:\/\/.+/i.test(website)) return result("invalid", "رابط الموقع يجب أن يبدأ بـ https:// أو http://.");
  var duplicate = db.prepare("SELECT id FROM company_requests WHERE lower(email)=?").get(email);
  if (duplicate) return result("warn", "يوجد طلب مسجل بهذا البريد.", ["لا تعاد إرسال البيانات الشخصية إلا عند المراجعة."]);
  var id = "DL-" + crypto.randomBytes(5).toString("hex").toUpper();
  var now = new Date().toISOString();
  db.prepare("INSERT INTO company_requests(id,name,activity,email,phone,website,status,created_at) VALUES(?,?,?,?,?,?, 'pending',?)")
    .run(id, name, activity, email, phone, website, now);
  audit("public", "company_request", { id: id, status: "pending" });
  return result("clear", "تم إرسال طلب التسجيل", ["رقم الطلب: " + id, "الحالة: قيد المراجعة"]);
}

function notarize(data) {
  var number = normalizeNumber(data.num);
  var amount = getAmount(data.amount);
  var date = normalizeDate(data.date);
  var file = String(data.fileHash || "");
  if (!/^[a-f0-9]{64}$/i.test(file)) return result("invalid", "بصمة الملف غير صالحة.");
  if (!number || amount == null || amount <= 0) return result("invalid", "رقم الفاتورة والمبلغ مطلوبان.");
  var existing = db.prepare("SELECT id FROM document_fingerprints WHERE sha256=?").get(file.toLowerCase());
  if (existing) return result("warn", "هذه البصمة مسجلة من قبل.");
  var row = db.prepare("SELECT id FROM document_fingerprints WHERE number=?").get(number);
  if (row) return result("warn", "رقم الفاتورة مسجل بملف آخر.");
  db.prepare("INSERT INTO document_fingerprints(sha256,number,amount,date,issuer,reference,created_at) VALUES(?,?,?,?,?,?,?)")
    .run(file.toLowerCase(), number, amount, date, String(data.issuer || ""), String(data.reference || ""), new Date().toISOString());
  return result("clear", "تم تسجيل البصمة في السجل");
}
function checkDocument(data) {
  var file = String(data.fileHash || "").toLowerCase();
  var number = normalizeNumber(data.num);
  var amount = getAmount(data.amount);
  if (!/^[a-f0-9]{64}$/i.test(file)) return result("invalid", "بصمة الملف غير صالحة.");
  var match = db.prepare("SELECT * FROM document_fingerprints WHERE sha256=?").get(file);
  if (!match) return result("warn", "غير مسجل", ["لا توجد بصمة مطابقة في السجل المتاح."]);
  var problems = [];
  if (number && number != match.number) problems.push("رقم الفاتورة المدخل يختلف عن المسجل.");
  if (amount != null && !sameAmount(amount, match.amount)) problems.push("المبلغ المدخل يختلف عن المسجل.");
  if (problems.length) return result("invalid", "يوجد اختلاف", problems);
  return result("clear", "مطابقة لسجل مسجل", ["مطابقة البصمة تشير إلى تطابق الملف فقط، ولا تثبت هوية المُصدر."]);
}

function localAIAnalyze(data) {
  if (!process.env.OLLAMA_HOST) {
    return Promise.resolve(result("warn", "خدمة OCR أو الذكاء الاصطناعي غير متاحة", ["لم يتم تكوين خادم Ollama بعد."]));
  }
  var image = String(data.image || "");
  if (data.mode == "verify" && !/^data:image\/(png|jpeg|webp);base64,/i.test(image)) {
    return Promise.resolve(result("invalid", "الصورة غير مدعومة", ["الصيغ المدعومة: PNG وJPEG وWebP."]));
  }
  if (image.length > 7000000) return Promise.resolve(result("invalid", "الصورة كبيرة جدًا", ["الحد المسموح حوالي 5 ميجابايت."]));
  var ollama = new URL(process.env.OLLAMA_HOST);
  var prompt = data.mode == "generate"
    ? "أنشئ مسودة فاتورة تجريبية عربية بصيغة JSON فقط، الحقول number,date,type,amount,vendor,buyer,items,disclaimer."
    : "حلل صورة مستند وأعد JSON فقط بالمفاتيح number,amount,date,findings,summary. لا تزعم إثبات تزوير؛ النتائج تقديرية.";
  var payload = {
    model: data.mode == "generate" ? (process.env.OLLAMA_MODEL || "llama3.2:3b") : (process.env.OLLAMA_VISION_MODEL || "llava"),
    stream: false, format: "json",
    messages: [{ role: "user", content: prompt, images: data.mode == "verify" ? [image.replace(/^data:image\/[^;]+;base64,/, "")] : [] }]
  };
  return new Promise(function (resolve) {
    var request = (ollama.protocol === "https:" ? https : http).request({
      protocol: ollama.protocol, hostname: ollama.hostname, port: ollama.port || undefined,
      path: "/api/chat", method: "POST", headers: { "Content-Type": "application/json" }
    }, function (response) {
      var body = ""; response.on("data", function (chunk) { body += chunk; });
      response.on("end", function () {
        try {
          var parsed = JSON.parse(body);
          var ai = JSON.parse(String(parsed.message && parsed.message.content || "{}").replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
          if (data.mode == "generate") resolve({ status: "generated", draft: ai });
          else resolve({
            status: "warn", title: ai.summary || "نتائج تقديرية للمراجعة",
            number: ai.number || "", amount: ai.amount || "", date: ai.date || "",
            findings: Array.isArray(ai.findings) ? ai.findings : ["راجع القيم يدويًا."]
          });
        } catch (error) { resolve(result("warn", "تعذر تفسير نتيجة التحليل", ["جرب بصورة أوضح."])); }
      });
    });
    request.on("error", function () { resolve(result("warn", "خدمة الذكاء الاصطناعي غير متاحة", ["تحقق من إعدادات Ollama على الخادم."])); });
    request.setTimeout(45000, function () { request.destroy(); });
    request.write(JSON.stringify(payload)); request.end();
  });
}

var routes = {
  "/api/verify": verifyInvoice,
  "/api/notarize": notarize,
  "/api/check": checkDocument,
  "/api/company/register": registerCompany,
  "/api/ai/analyze": localAIAnalyze
};

function parseCookies(request) {
  var cookies = {};
  String(request.headers.cookie || "").split(";").forEach(function (part) {
    var split = part.indexOf("=");
    if (split > -1) cookies[part.slice(0, split).trim()] = decodeURIComponent(part.slice(split + 1).trim());
  });
  return cookies;
}
var loginHits = {};
function loginLimited(ip) {
  var now = Date.now();
  var item = loginHits[ip];
  if (!item || now - item.start > 10 * 60000) item = loginHits[ip] = { start: now, count: 0 };
  item.count++;
  return item.count > 8;
}
setInterval(function () { loginHits = {}; }, 10 * 60000).unref();

function currentSession(request) {
  var cookies = parseCookies(request);
  if (!cookies.dalilak_session) return null;
  var row = db.prepare("SELECT s.*,u.email,u.role,u.must_change_password FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=?").get(cookies.dalilak_session);
  if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
    if (row) db.prepare("DELETE FROM sessions WHERE id=?").run(cookies.dalilak_session);
    return null;
  }
  if (row.role !== "owner" || row.email !== ownerEmail) return null;
  return row;
}
function requireOwner(request, response) {
  var session = currentSession(request);
  if (!session) {
    sendJSON(response, 401, result("invalid", "يلزم تسجيل دخول المالك."));
    return null;
  }
  return session;
}
function requireCsrf(request, response, session) {
  var token = request.headers["x-csrf-token"];
  if (!token || !crypto.timingSafeEqual(Buffer.from(String(token)), Buffer.from(session.csrf))) {
    sendJSON(response, 403, result("invalid", "انتهت جلسة الحماية، أعد تسجيل الدخول."));
    return false;
  }
  return true;
}

function securityHeaders(extra) {
  var headers = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(self), geolocation=(), microphone=()",
    "Cache-Control": "no-store"
  };
  Object.keys(extra || {}).forEach(function (key) { headers[key] = extra[key]; });
  return headers;
}
function sendJSON(response, code, body) {
  var headers = securityHeaders({ "Content-Type": "application/json; charset=utf-8" });
  response.writeHead(code, headers);
  response.end(JSON.stringify(body));
}
function serveFile(response, name) {
  var file = path.join(folder, name);
  var stream = fs.createReadStream(file);
  stream.on("error", function () { if (!response.headersSent) response.writeHead(404); response.end("Not found"); });
  stream.on("open", function () {
    response.writeHead(200, securityHeaders({
      "Content-Type": ({ ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" })[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache"
    }));
    stream.pipe(response);
  });
}
function readJSON(request, response, callback) {
  var body = "", tooBig = false;
  request.on("data", function (chunk) { body += chunk; if (body.length > 7000000) tooBig = true; });
  request.on("end", function () {
    if (tooBig) { sendJSON(response, 413, result("invalid", "حجم الطلب كبير جدًا.")); return; }
    try { callback(body ? JSON.parse(body) : {}); } catch (error) { sendJSON(response, 400, result("invalid", "طلب غير صالح.")); }
  });
}
function cookieHeader(sessionId) {
  return "dalilak_session=" + encodeURIComponent(sessionId) + "; HttpOnly; Secure=" + (tls ? "": "").replace("=", "") + "; Path=/; SameSite=Strict; Max-Age=28800";
}

var tls = null;
var certFolder = path.join(folder, "cert");
try {
  var files = fs.readdirSync(certFolder);
  var keyName = files.filter(function (f) { return /-key\.pem$/.test(f); })[0];
  var certName = files.filter(function (f) { return /\.pem$/.test(f) && !/-key\.pem$/.test(f); })[0];
  if (keyName && certName) tls = { key: fs.readFileSync(path.join(certFolder, keyName)), cert: fs.readFileSync(path.join(certFolder, certName)) };
} catch (error) {}

db.exec("CREATE TABLE IF NOT EXISTS profiles (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, name TEXT, phone TEXT)");
function handleAccount(request, response, method, url) {
  var sid = parseCookies(request).dalilak_session || "";
  var session = db.prepare("SELECT s.*,u.email,u.role,u.created_at,p.name,p.phone FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN profiles p ON p.user_id=u.id WHERE s.id=?").get(sid);
  if (session && new Date(session.expires_at).getTime() <= Date.now()) session = null;
  function reply(code, body, cookie) {
    var headers = { "Content-Type": "application/json; charset=utf-8" };
    if (cookie != null) headers["Set-Cookie"] = "dalilak_session=" + cookie + "; HttpOnly" + (tls ? "; Secure" : "") + "; Path=/; SameSite=Strict; Max-Age=" + (cookie ? 28800 : 0);
    response.writeHead(code, securityHeaders(headers));
    response.end(JSON.stringify(body));
  }
  function info(u, csrf) { return { status: "clear", title: "تم", csrf: csrf, user: { name: u.name || "", phone: u.phone || "", email: u.email, role: u.role, createdAt: u.created_at } }; }
  if (method == "GET" && url == "/api/account/me") return reply(200, session ? info(session, session.csrf) : { status: "warn", title: "غير مسجل الدخول" });
  if (method == "POST" && url == "/api/account/logout") {
    if (!session || request.headers["x-csrf-token"] !== session.csrf) return reply(403, result("invalid", "أعد تحميل الصفحة."));
    db.prepare("DELETE FROM sessions WHERE id=?").run(sid);
    return reply(200, result("clear", "تم تسجيل الخروج"), "");
  }
  if (method != "POST" || (url != "/api/account/login" && url != "/api/account/register")) return reply(404, result("invalid", "غير موجود"));
  if (loginLimited(request.socket.remoteAddress || "unknown")) return reply(429, result("warn", "محاولات كثيرة، حاول بعد قليل."));
  readJSON(request, response, function (data) {
    var email = String(data.email || "").trim().toLowerCase();
    var password = String(data.password || "");
    if (url == "/api/account/register") {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || !String(data.name || "").trim()) return reply(400, result("invalid", "أدخل الاسم وبريدًا صحيحًا وكلمة مرور من 8 أحرف."));
      if (email == ownerEmail || db.prepare("SELECT id FROM users WHERE email=?").get(email)) return reply(409, result("invalid", "تعذر إنشاء حساب بهذا البريد."));
      var id = db.prepare("INSERT INTO users(email,password_hash,role,must_change_password,created_at) VALUES(?,?,'company',0,?)").run(email, scryptHash(password), new Date().toISOString()).lastInsertRowid;
      db.prepare("INSERT INTO profiles(user_id,name,phone) VALUES(?,?,?)").run(id, String(data.name).trim().slice(0, 80), String(data.phone || "").slice(0, 30));
    }
    var user = db.prepare("SELECT u.*,p.name,p.phone FROM users u LEFT JOIN profiles p ON p.user_id=u.id WHERE u.email=?").get(email);
    if (!user || !scryptVerify(password, user.password_hash)) return reply(401, result("invalid", "البريد الإلكتروني أو كلمة المرور غير صحيحة."));
    var newId = crypto.randomBytes(32).toString("hex"), csrf = crypto.randomBytes(32).toString("hex");
    db.prepare("INSERT INTO sessions(id,user_id,csrf,expires_at) VALUES(?,?,?,?)").run(newId, user.id, csrf, new Date(Date.now() + 28800000).toISOString());
    reply(200, info(user, csrf), newId);
  });
}

function handleRequest(request, response) {
  var url = (request.url || "/").split("?")[0];
  var method = request.method || "GET";

  if (url.indexOf("/api/account/") == 0) return handleAccount(request, response, method, url);

  if (method == "POST" && url == "/api/owner/login") {
    var ip = request.socket.remoteAddress || "unknown";
    if (loginLimited(ip)) { sendJSON(response, 429, result("warn", "محاولات كثيرة، حاول بعد قليل.")); return; }
    readJSON(request, response, function (data) {
      var email = String(data.email || "").trim().toLowerCase();
      var password = String(data.password || "");
      var user = db.prepare("SELECT * FROM users WHERE email=?").get(email);
      if (!user || email != ownerEmail || !scryptVerify(password, user.password_hash)) {
        sendJSON(response, 401, result("invalid", "البريد الإلكتروني أو كلمة المرور غير صحيحة."));
        return;
      }
      var sessionId = crypto.randomBytes(32).toString("hex");
      var csrf = crypto.randomBytes(32).toString("hex");
      var expires = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
      db.prepare("INSERT INTO sessions(id,user_id,csrf,expires_at) VALUES(?,?,?,?)").run(sessionId, user.id, csrf, expires);
      audit(ownerEmail, "owner_login", {});
      response.writeHead(200, securityHeaders({
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": "dalilak_session=" + encodeURIComponent(sessionId) + "; HttpOnly" + (tls ? "; Secure" : "") + "; Path=/; SameSite=Strict; Max-Age=28800"
      }));
      response.end(JSON.stringify({ status: "clear", title: "تم تسجيل الدخول", csrf: csrf, mustChangePassword: !!user.must_change_password }));
    });
    return;
  }
  if (method == "POST" && url == "/api/owner/logout") {
    var session = requireOwner(request, response);
    if (!session) return;
    if (!requireCsrf(request, response, session)) return;
    db.prepare("DELETE FROM sessions WHERE id=?").run(session.id);
    audit(ownerEmail, "owner_logout", {});
    response.writeHead(200, securityHeaders({
      "Content-Type": "application/json; charset=utf-8",
      "Set-Cookie": "dalilak_session=; HttpOnly" + (tls ? "; Secure" : "") + "; Path=/; SameSite=Strict; Max-Age=0"
    }));
    response.end(JSON.stringify(result("clear", "تم تسجيل الخروج")));
    return;
  }
  if (method == "POST" && url == "/api/owner/password") {
    var session = requireOwner(request, response);
    if (!session) return;
    if (!requireCsrf(request, response, session)) return;
    readJSON(request, response, function (data) {
      var current = String(data.currentPassword || "");
      var next = String(data.newPassword || "");
      var user = db.prepare("SELECT * FROM users WHERE email=?").get(ownerEmail);
      if (!scryptVerify(current, user.password_hash)) { sendJSON(response, 400, result("invalid", "كلمة المرور الحالية غير صحيحة.")); return; }
      if (next.length < 12) { sendJSON(response, 400, result("invalid", "كلمة المرور الجديدة يجب ألا تقل عن 12 رمزًا.")); return; }
      db.prepare("UPDATE users SET password_hash=?,must_change_password=0 WHERE id=?").run(scryptHash(next), user.id);
      db.prepare("DELETE FROM sessions WHERE user_id=?").run(user.id);
      audit(ownerEmail, "owner_password_changed", {});
      sendJSON(response, 200, result("clear", "تم تغيير كلمة المرور."));
    });
    return;
  }
  if (method == "GET" && url == "/api/owner/session") {
    var session = requireOwner(request, response);
    if (!session) return;
    sendJSON(response, 200, { status: "clear", email: session.email, role: session.role, mustChangePassword: !!session.must_change_password, csrf: session.csrf });
    return;
  }
  if (method == "GET" && url == "/api/public/settings") {
    sendJSON(response, 200, {
      contactEmail: setting("contactEmail", ownerEmail),
      contactPhone: setting("contactPhone", ""),
      privacy: setting("privacy", ""),
      terms: setting("terms", "")
    });
    return;
  }
  if (method == "GET" && url == "/api/chain") {
    var count = db.prepare("SELECT COUNT(*) AS c FROM document_fingerprints").get().c;
    sendJSON(response, 200, { length: count, head: null, intact: true });
    return;
  }
  if (url.indexOf("/api/owner/") == 0) {
    var ownerSession = requireOwner(request, response);
    if (!ownerSession) return;
    if (method != "GET" && !requireCsrf(request, response, ownerSession)) return;
    if (method == "GET" && url == "/api/owner/dashboard") {
      var pending = db.prepare("SELECT COUNT(*) AS c FROM company_requests WHERE status='pending'").get().c;
      var companies = db.prepare("SELECT * FROM company_requests ORDER BY created_at DESC LIMIT 50").all();
      var issuers = db.prepare("SELECT * FROM issuers ORDER BY name").all();
      var fingerprints = db.prepare("SELECT id,sha256,number,amount,date,issuer,reference,created_at FROM document_fingerprints ORDER BY id DESC LIMIT 50").all();
      var audits = db.prepare("SELECT * FROM audit_events ORDER BY id DESC LIMIT 50").all();
      sendJSON(response, 200, { pending: pending, companies: companies, issuers: issuers, fingerprints: fingerprints, audits: audits,
        settings: { contactEmail: setting("contactEmail", ownerEmail), contactPhone: setting("contactPhone", ""), privacy: setting("privacy", ""), terms: setting("terms", "") },
        ai: { configured: !!process.env.OLLAMA_HOST, hostConfigured: false }
      });
      return;
    }
    if (method == "POST" && url == "/api/owner/company-review") {
      readJSON(request, response, function (data) {
        var id = String(data.id || "");
        var status = String(data.status || "");
        if (!id || ["approved","rejected","follow_up"].indexOf(status) == -1) { sendJSON(response, 400, result("invalid", "بيانات المراجعة غير صالحة.")); return; }
        db.prepare("UPDATE company_requests SET status=?,follow_up=?,reviewed_at=? WHERE id=?")
          .run(status, String(data.followUp || ""), new Date().toISOString(), id);
        audit(ownerEmail, "company_review", { id: id, status: status });
        sendJSON(response, 200, result("clear", "تم تحديث حالة الطلب."));
      });
      return;
    }
    if (method == "POST" && url == "/api/owner/settings") {
      readJSON(request, response, function (data) {
        if (data.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.contactEmail)) { sendJSON(response, 400, result("invalid", "البريد المخصص للتواصل غير صالح.")); return; }
        ["contactEmail","contactPhone","privacy","terms"].forEach(function (key) {
          if (typeof data[key] == "string") setSetting(key, data[key].trim());
        });
        audit(ownerEmail, "site_settings_updated", {});
        sendJSON(response, 200, result("clear", "تم حفظ إعدادات الموقع."));
      });
      return;
    }
  }

  if (method == "GET" && url == "/api/companies") {
    var publicCompanies = db.prepare("SELECT id,name,activity,website,status,created_at FROM company_requests WHERE status='approved'").all();
    sendJSON(response, 200, { companies: publicCompanies });
    return;
  }
  if (method == "POST" && routes[url]) {
    readJSON(request, response, function (data) {
      try { Promise.resolve(routes[url](data)).then(function (routeResult) { sendJSON(response, 200, routeResult); }); }
      catch (error) { sendJSON(response, 500, result("invalid", "تعذر تنفيذ الطلب.")); }
    });
    return;
  }

  var name;
  try {
    var requested = decodeURIComponent(url);
    name = requested == "/" ? "dalilak.html" : requested.slice(1);
  } catch (error) { response.writeHead(404); response.end("Not found"); return; }
  var allowed = ["dalilak.html","script.js","account.js","ui.js","style.css","committee-presentation.html","committee-study-guide.html"];
  if (allowed.indexOf(name) == -1) { response.writeHead(404); response.end("Not found"); return; }
  serveFile(response, name);
}

if (tls) {
  https.createServer(tls, handleRequest).listen(httpsPort, host);
  http.createServer(function (request, response) {
    var hostName = String(request.headers.host || "localhost").replace(/:\d+$/, "");
    if (!/^[A-Za-z0-9.\-]+$/.test(hostName)) hostName = "localhost";
    response.writeHead(301, { "Location": "https://" + hostName + ":" + httpsPort + (request.url || "/") });
    response.end();
  }).listen(port, host);
  console.log("Dalilak HTTPS on " + httpsPort);
} else {
  console.warn("TLS certificates not found; HTTP only.");
  http.createServer(handleRequest).listen(port, host);
  console.log("Dalilak HTTP on " + port);
}

module.exports = { notarize, checkDocument, verifyInvoice, normalizeNumber, normalizeDate, parseQR };
