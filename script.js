// واجهة دليلك (نسخة مُحسَّنة)
// التغييرات الرئيسية:
//  - ردود الخادم (حتى لو كانت خطأ) تُعرض كما هي، ولا نتحول للتخزين المحلي إلا عند انقطاع الاتصال
//  - التسجيل المحلي يُعلَّم بوضوح أنه مؤقت وغير مرتبط بسجل الخادم
//  - بصمة الكتلة المحلية تغطي الرقم والمبلغ والتاريخ
//  - فحص الصور: لا نصغّر الصورة قبل ELA، ولا نعاقب "Adobe" العامة، ولا نعاقب غياب EXIF في صور الكاميرا
//  - تحليل التاريخ يفرّق بين يوم/شهر وشهر/يوم عندما يمكن

(function () {
  "use strict";

  var el = function (id) { return document.getElementById(id); };

  // ---------- عرض النتائج ----------
  function setText(element, text, type) {
    element.className = "out" + (type ? " " + type : "");
    element.textContent = text;
  }

  function showResult(element, result) {
    var type = result.status == "clear" ? "ok" :
      result.status == "invalid" ? "err" : "warn";
    element.className = "out " + type;
    element.textContent = "";
    var title = document.createElement("strong");
    title.textContent = result.title;
    element.appendChild(title);
    if (result.checks) {
      var good = result.checks.filter(function (c) { return c.state == "ok"; }).length;
      var ring = document.createElement("div");
      ring.className = "ring";
      ring.style.setProperty("--p", (good / result.checks.length * 100) + "%");
      ring.textContent = good + "/" + result.checks.length;
      ring.title = "الحقول المطابقة";
      element.appendChild(ring);
      var table = document.createElement("table");
      table.className = "checks";
      var manual = element.id == "formOut";
      var addRow = function (cells, tag) {
        var row = table.insertRow();
        cells.forEach(function (text) {
          var cell = document.createElement(tag || "td");
          cell.textContent = text;
          row.appendChild(cell);
        });
      };
      addRow(manual ? ["الحقل", "المُدخل", "الحالة"] : ["الحقل", "الحالة"], "th");
      result.checks.forEach(function (c, i) {
        var mark = c.state == "ok" ? "✅ مطابق" : c.state == "bad" ? "❌ مختلف" : "⚠️ لم يُفحص";
        addRow(manual ? [c.label, el(["n", "a", "d"][i]).value, mark] : [c.label, mark]);
      });
      element.appendChild(table);
    }
    if (result.findings && result.findings.length) {
      var list = document.createElement("ul");
      result.findings.forEach(function (item) {
        var li = document.createElement("li");
        li.textContent = item;
        list.appendChild(li);
      });
      element.appendChild(list);
    }
  }

  // يرجع رد الخادم (حتى لو كان 4xx/5xx طالما فيه status).
  // يرجع null فقط عند انقطاع الاتصال أو رد غير مفهوم.
  async function post(address, data) {
    try {
      var response = await fetch(address, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data)
      });
      var body = await response.json();
      return body && body.status ? body : null;
    } catch (error) {
      return null;
    }
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var image = new Image();
      var url = URL.createObjectURL(file);
      image.onload = function () {
        URL.revokeObjectURL(url);
        resolve(image);
      };
      image.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("تعذر تحميل الصورة"));
      };
      image.src = url;
    });
  }

  async function sha256(value) {
    var bytes = typeof value == "string"
      ? new TextEncoder().encode(value)
      : value;
    var result = await crypto.subtle.digest("SHA-256", bytes);
    var output = "";
    new Uint8Array(result).forEach(function (byte) {
      output += ("0" + byte.toString(16)).slice(-2);
    });
    return output;
  }

  function toLatinDigits(text) {
    return String(text)
      .replace(/[٠-٩]/g, function (d) { return "٠١٢٣٤٥٦٧٨٩".indexOf(d); })
      .replace(/[۰-۹]/g, function (d) { return "۰۱۲۳۴۵۶۷۸۹".indexOf(d); });
  }

  function normalizeNumber(value) {
    var normalized = toLatinDigits(value == null ? "" : value)
      .replace(/\s+/g, "")
      .toUpperCase();
    if (/^\d+$/.test(normalized)) {
      normalized = normalized.replace(/^0+(?=\d)/, "");
    } else {
      normalized = normalized.replace(/([^\d])0+(?=\d+$)/, "$1");
    }
    return normalized;
  }

  function parseAmount(value) {
    var number = parseFloat(
      toLatinDigits(value == null ? "" : value).replace(/[,\s]/g, "")
    );
    return isNaN(number) ? null : number;
  }

  // ---------- التحقق اليدوي ----------
  el("manual").addEventListener("submit", async function (event) {
    event.preventDefault();
    var button = this.querySelector("button");
    var output = el("formOut");
    if (!el("n").value.trim() || !el("a").value.trim() || !el("d").value) {
      setText(output, "أكمل رقم الفاتورة والمبلغ والتاريخ للتحقق الكامل.", "warn");
      return;
    }
    button.disabled = true;
    setText(output, "جارٍ الفحص...");
    var result = await post("/api/verify", {
      type: el("t").value,
      number: el("n").value,
      amount: el("a").value,
      date: el("d").value
    });
    if (result) showResult(output, result);
    else setText(output, "تعذر الاتصال بالخادم.", "err");
    button.disabled = false;
  });

  // ---------- الكاميرا و QR ----------
  var qrStream = null;
  var fxStream = null;
  var qrFrame = 0;
  var lastQR = 0;
  var qrCanvas = document.createElement("canvas");
  var qrContext = qrCanvas.getContext("2d", { willReadFrequently: true });

  function stopQR() {
    if (qrFrame) cancelAnimationFrame(qrFrame);
    qrFrame = 0;
    lastQR = 0;
    if (qrStream) {
      qrStream.getTracks().forEach(function (track) { track.stop(); });
    }
    qrStream = null;
    el("qrVideo").srcObject = null;
    el("qrCameraPanel").hidden = true;
  }

  function stopFX() {
    if (fxStream) {
      fxStream.getTracks().forEach(function (track) { track.stop(); });
    }
    fxStream = null;
    el("fxVideo").srcObject = null;
    el("fxCameraPanel").hidden = true;
  }

  async function openCamera(video, panel) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("unsupported");
    }
    var stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false
    });
    video.srcObject = stream;
    await video.play();
    panel.hidden = false;
    return stream;
  }

  function cameraError(error) {
    if (error && error.message == "unsupported") {
      return "الكاميرا تحتاج HTTPS أو localhost ومتصفحًا يدعمها.";
    }
    if (error && error.name == "NotAllowedError") {
      return "لم يتم السماح باستخدام الكاميرا.";
    }
    if (error && error.name == "NotFoundError") {
      return "لا توجد كاميرا متصلة بالجهاز.";
    }
    if (error && error.name == "NotReadableError") {
      return "الكاميرا يستخدمها تطبيق آخر.";
    }
    return "تعذر تشغيل الكاميرا.";
  }

  window.addEventListener("pagehide", function () {
    stopQR();
    stopFX();
  });

  async function checkQR(data, output) {
    setText(output, "تمت قراءة الكود، جارٍ التحقق...");
    var result = await post("/api/verify", { qr: data });
    if (result) showResult(output, result);
    else setText(output, "تعذر الاتصال بالخادم.", "err");
  }

  function scanQR() {
    if (!qrStream) return;
    var video = el("qrVideo");
    var now = performance.now();
    if (now - lastQR >= 180 && video.readyState >= 2 && video.videoWidth) {
      lastQR = now;
      var width = Math.min(800, video.videoWidth);
      var height = Math.round(video.videoHeight * width / video.videoWidth);
      qrCanvas.width = width;
      qrCanvas.height = height;
      qrContext.drawImage(video, 0, 0, width, height);
      var pixels = qrContext.getImageData(0, 0, width, height);
      var code = window.jsQR && window.jsQR(pixels.data, width, height);
      if (code) {
        stopQR();
        checkQR(code.data, el("scanOut"));
        return;
      }
    }
    qrFrame = requestAnimationFrame(scanQR);
  }

  el("startQrCamera").addEventListener("click", async function () {
    stopQR();
    stopFX();
    if (!window.jsQR) {
      setText(el("scanOut"), "مكتبة قراءة QR غير محملة.", "err");
      return;
    }
    setText(el("scanOut"), "جارٍ تشغيل الكاميرا...");
    try {
      qrStream = await openCamera(el("qrVideo"), el("qrCameraPanel"));
      setText(el("scanOut"), "وجّه الكاميرا إلى الكود.");
      scanQR();
    } catch (error) {
      stopQR();
      setText(el("scanOut"), cameraError(error), "err");
    }
  });

  el("stopQrCamera").addEventListener("click", function () {
    stopQR();
    setText(el("scanOut"), "تم إيقاف الكاميرا.");
  });

  el("scanInput").addEventListener("change", async function () {
    var file = this.files && this.files[0];
    if (!file) return;
    var output = el("scanOut");
    if (!window.jsQR) {
      setText(output, "مكتبة قراءة QR غير محملة.", "err");
      this.value = "";
      return;
    }
    setText(output, "جارٍ قراءة الصورة...");
    try {
      var image = await loadImage(file);
      var width = Math.min(1200, image.naturalWidth);
      var height = Math.round(image.naturalHeight * width / image.naturalWidth);
      var canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      var context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0, width, height);
      var pixels = context.getImageData(0, 0, width, height);
      var code = window.jsQR(pixels.data, width, height);
      if (!code) {
        setText(output, "لم يتم العثور على كود QR واضح.", "err");
        return;
      }
      await checkQR(code.data, output);
    } catch (error) {
      setText(output, "تعذر قراءة الصورة.", "err");
    } finally {
      this.value = "";
    }
  });

  // ---------- قراءة الإيصال بـ OCR ----------
  // يحوّل التاريخ المقروء إلى YYYY-MM-DD؛ لو الصيغة ملتبسة (مثل 03/04/2026) نفترض يوم/شهر
  function parseReceiptDate(text) {
    var iso = text.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return iso[0];
    var local = text.match(/(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})/);
    if (!local) return "";
    var a = +local[1], b = +local[2];
    var day = b > 12 ? b : a;
    var month = b > 12 ? a : b;
    if (day < 1 || day > 31 || month < 1 || month > 12) return "";
    return local[3] + "-" + ("0" + month).slice(-2) + "-" + ("0" + day).slice(-2);
  }

  el("img").addEventListener("change", async function () {
    var file = this.files && this.files[0];
    if (!file) return;
    var output = el("imgOut");
    if (!window.Tesseract) {
      setText(output, "مكتبة القراءة غير محملة.", "err");
      return;
    }
    setText(output, "جارٍ قراءة الإيصال...");
    try {
      var result = await Tesseract.recognize(file, "ara+eng");
      var text = toLatinDigits(result.data.text);
      var number =
        text.match(/(?:رقم|No\.?|#|Invoice|Ref)[^\d\n]{0,12}(\d{4,})/i) ||
        text.match(/\b(\d{6,})\b/);
      if (number) el("n").value = number[1];
      var amount =
        text.match(/(?:الإجمالي|الاجمالي|المبلغ|Total|Amount)[^\d\n]{0,12}(\d[\d,]*\.?\d*)/i);
      if (!amount) {
        var values = (text.match(/\d[\d,]*\.\d{2}/g) || [])
          .map(function (value) { return parseFloat(value.replace(/,/g, "")); });
        if (values.length) amount = [null, Math.max.apply(null, values)];
      }
      if (amount) el("a").value = amount[1];
      var date = parseReceiptDate(text);
      if (date) el("d").value = date;
      setText(output, "تمت القراءة. راجع الحقول قبل التحقق.", "ok");
      document.dispatchEvent(new Event("receipt-read"));
    } catch (error) {
      setText(output, "تعذر قراءة الصورة.", "err");
    }
  });

  // ---------- فحص التزييف ----------
  // قراءة أول جزء من الملف بحثًا عن أسماء برامج الإنشاء أو التعديل.
  // ملاحظة: غياب الأسماء لا يعني أن الصورة أصلية (الميتاداتا تُحذف بسهولة).
  async function readMetadata(file) {
    var bytes = new Uint8Array(await file.slice(0, 262144).arrayBuffer());
    var text = "";
    for (var i = 0; i < bytes.length; i++) {
      text += String.fromCharCode(bytes[i]);
    }
    // لا نبحث عن كلمة "Adobe" وحدها: تظهر في ملفات ومسح سليمة (ملفات تعريف الألوان وغيرها)
    var pattern =
      /(Midjourney|DALL.?E|Stable Diffusion|Firefly|OpenAI|Gemini|c2pa|jumbf|Photoshop|GIMP|Canva)/gi;
    var match, seen = {}, ai = [], editors = [];
    while ((match = pattern.exec(text))) {
      var name = match[1].toLowerCase();
      if (seen[name]) continue;
      seen[name] = true;
      if (/photoshop|gimp|canva/.test(name)) editors.push(match[1]);
      else ai.push(match[1]);
    }
    return { ai: ai, editors: editors, exif: text.indexOf("Exif") > -1 };
  }

  // الحدود المستخدمة في analyze() تقديرية ولم تُعايَر على فواتير حقيقية؛
  // الأفضل ضبطها بتجربة مجموعة فواتير سليمة وأخرى معدّلة.
  async function checkPixels(image, canvas) {
    // نحافظ على أكبر دقة معقولة؛ التصغير الشديد يمحو أثر الضغط الأصلي الذي يعتمد عليه ELA
    var width = Math.min(1600, image.naturalWidth);
    var height = Math.round(image.naturalHeight * width / image.naturalWidth);
    var source = document.createElement("canvas");
    source.width = width;
    source.height = height;
    var sourceContext = source.getContext("2d", { willReadFrequently: true });
    sourceContext.drawImage(image, 0, 0, width, height);
    var original = sourceContext.getImageData(0, 0, width, height).data;
    var response = await fetch(source.toDataURL("image/jpeg", 0.75));
    var second = await loadImage(await response.blob());
    var recompressed = document.createElement("canvas");
    recompressed.width = width;
    recompressed.height = height;
    var recompressedContext =
      recompressed.getContext("2d", { willReadFrequently: true });
    recompressedContext.drawImage(second, 0, 0);
    var changed = recompressedContext.getImageData(0, 0, width, height).data;

    var size = 16;
    var columns = Math.floor(width / size);
    var rows = Math.floor(height / size);
    var differences = [];
    var heat = canvas.getContext("2d");
    canvas.width = columns * size;
    canvas.height = rows * size;
    for (var row = 0; row < rows; row++) {
      for (var column = 0; column < columns; column++) {
        var total = 0;
        for (var y = 0; y < size; y++) {
          for (var x = 0; x < size; x++) {
            var pixel = ((row * size + y) * width + column * size + x) * 4;
            total +=
              Math.abs(original[pixel] - changed[pixel]) +
              Math.abs(original[pixel + 1] - changed[pixel + 1]) +
              Math.abs(original[pixel + 2] - changed[pixel + 2]);
          }
        }
        var difference = total / (size * size * 3);
        differences.push(difference);
        var shade = Math.min(255, difference * 14);
        heat.fillStyle =
          "rgb(" + shade + "," + Math.round(shade * 0.55) + "," +
          Math.round(255 - shade) + ")";
        heat.fillRect(column * size, row * size, size, size);
      }
    }
    differences.sort(function (a, b) { return a - b; });
    var median = differences[Math.floor(differences.length / 2)];
    var top = differences[Math.floor(differences.length * 0.95)];
    // الإيصالات خلفيتها بيضاء غالبًا (وسيط قريب من الصفر) فنضيف ثابتًا أكبر ونشترط حدًا مطلقًا أيضًا
    var ela = top / (median + 1);

    var brightness = new Float32Array(width * height);
    var quarters = [0, 0, 0, 0];
    var counts = [0, 0, 0, 0];
    for (var py = 0; py < height; py++) {
      for (var px = 0; px < width; px++) {
        var index = (py * width + px) * 4;
        var level =
          0.299 * original[index] +
          0.587 * original[index + 1] +
          0.114 * original[index + 2];
        brightness[py * width + px] = level;
        var quarter = (py < height / 2 ? 0 : 2) + (px < width / 2 ? 0 : 1);
        quarters[quarter] += level;
        counts[quarter]++;
      }
    }
    var averages = quarters.map(function (total, i) { return total / counts[i]; });
    var light = Math.max.apply(null, averages) - Math.min.apply(null, averages);

    var moire = 0;
    for (var lag = 3; lag <= 10; lag++) {
      var same = 0, power = 0;
      for (var r = 8; r < height - 8; r += 9) {
        for (var c = 12; c < width - 12 - lag; c += 2) {
          var i0 = r * width + c;
          var a = brightness[i0] -
            (brightness[i0 - 1] + brightness[i0 + 1]) / 2;
          var b = brightness[i0 + lag] -
            (brightness[i0 + lag - 1] + brightness[i0 + lag + 1]) / 2;
          same += a * b;
          power += a * a;
        }
      }
      if (power) moire = Math.max(moire, same / power);
    }
    return { ela: ela, top: top, light: light, moire: moire };
  }

  async function analyze(file, output, canvas, fromCamera) {
    setText(output, "جارٍ الفحص...");
    try {
      var metadata = await readMetadata(file);
      var image = await loadImage(file);
      var pixels = await checkPixels(image, canvas);
      var score = 0;
      var findings = [];
      if (metadata.ai.length) {
        score += 45;
        findings.push("الملف يذكر اسم برنامج إنشاء: " + metadata.ai.join("، "));
      }
      if (metadata.editors.length) {
        score += 25;
        findings.push("الملف يذكر برنامج تعديل: " + metadata.editors.join("، "));
      }
      // الصور الملتقطة من الكاميرا داخل الصفحة لا تحمل EXIF أصلًا، فلا نعاقبها
      if (!fromCamera && !metadata.exif && /jpe?g/i.test(file.type)) {
        score += 8;
        findings.push("الصورة JPEG بلا بيانات الكاميرا EXIF.");
      }
      if (pixels.ela > 5 && pixels.top >= 6) {
        score += 20;
        findings.push("خريطة الضغط غير متجانسة (" + pixels.ela.toFixed(1) +
          "×)، وقد تشير إلى تعديل محلي.");
      } else if (pixels.ela > 3 && pixels.top >= 4) {
        score += 8;
        findings.push("تفاوت متوسط في خريطة الضغط (" +
          pixels.ela.toFixed(1) + "×).");
      }
      if (pixels.moire > 0.3) {
        score += fromCamera ? 30 : 15;
        findings.push("نمط دوري يشبه شبكة بكسل شاشة.");
      }
      if (pixels.light > 35) {
        score += fromCamera ? 15 : 6;
        findings.push("إضاءة غير متساوية بين أجزاء الصورة (" +
          Math.round(pixels.light) + ").");
      }

      score = Math.min(100, score);
      canvas.hidden = false;
      var state = score >= 60 ? "invalid" : score >= 30 ? "warn" : "clear";
      showResult(output, {
        status: state,
        title: state == "invalid"
          ? "مرجح وجود تلاعب (" + score + "/100)"
          : state == "warn"
            ? "مشتبه به، راجعه يدويًا (" + score + "/100)"
            : "لا مؤشرات قوية على التزييف (" + score + "/100)",
        findings: findings.length
          ? findings
          : ["لم تظهر علامات قوية، وهذا لا يثبت أن الصورة أصلية."]
      });
      var meter = document.createElement("div");
      meter.className = "meter " +
        (state == "invalid" ? "err" : state == "warn" ? "warn" : "");
      var fill = document.createElement("b");
      meter.appendChild(fill);
      output.appendChild(meter);
      requestAnimationFrame(function () { fill.style.width = score + "%"; });
    } catch (error) {
      setText(output, "تعذر فحص الصورة.", "err");
    }
  }

  el("fxIn").addEventListener("change", function () {
    if (this.files[0]) {
      analyze(this.files[0], el("fxOut"), el("fxCv"), false);
    }
  });

  el("fxCam").addEventListener("change", function () {
    var file = this.files && this.files[0];
    if (file) analyze(file, el("camOut"), el("camCv"), true);
    this.value = "";
  });

  el("startFxCamera").addEventListener("click", async function () {
    stopQR();
    stopFX();
    setText(el("camOut"), "جارٍ تشغيل الكاميرا...");
    try {
      fxStream = await openCamera(el("fxVideo"), el("fxCameraPanel"));
      setText(el("camOut"), "وجّه الكاميرا إلى المستند.");
    } catch (error) {
      stopFX();
      setText(el("camOut"), cameraError(error), "err");
    }
  });

  el("stopFxCamera").addEventListener("click", function () {
    stopFX();
    setText(el("camOut"), "تم إيقاف الكاميرا.");
  });

  el("captureFxFrame").addEventListener("click", async function () {
    if (!fxStream) return;
    var video = el("fxVideo");
    if (!video.videoWidth) {
      setText(el("camOut"), "الكاميرا ليست جاهزة بعد.", "warn");
      return;
    }
    var button = this;
    button.disabled = true;
    var width = Math.min(1600, video.videoWidth);
    var canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = Math.round(video.videoHeight * width / video.videoWidth);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    setText(el("camOut"), "تم التقاط الصورة، جارٍ تحليلها...");
    try {
      var blob = await new Promise(function (resolve) {
        canvas.toBlob(resolve, "image/jpeg", 0.92);
      });
      if (!blob) throw new Error("تعذر حفظ الصورة");
      stopFX();
      await analyze(
        new File([blob], "camera-capture.jpg", { type: "image/jpeg" }),
        el("camOut"),
        el("camCv"),
        true
      );
    } catch (error) {
      setText(el("camOut"), "تعذر حفظ الصورة.", "err");
    } finally {
      button.disabled = false;
    }
  });

  // ---------- البصمة الرقمية ----------
  // السجل الأساسي على الخادم. هذا السجل المحلي احتياطي مؤقت عند انقطاع الاتصال،
  // وهو منفصل عن سجل الخادم ولا يتزامن معه.
  var LOCAL_KEY = "dl_chain_local_v2";
  var memoryChain = null;
  var LOCAL_NOTE = "تسجيل محلي مؤقت: الخادم غير متاح، ولن يظهر في سجل الخادم.";

  function getChain() {
    try {
      var chain = JSON.parse(localStorage.getItem(LOCAL_KEY) || "null");
      if (chain && chain.length) return chain;
    } catch (error) {}
    return memoryChain || [];
  }

  function saveChain(chain) {
    memoryChain = chain;
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(chain));
    } catch (error) {}
  }

  // البصمة تغطي كل الحقول المخزنة
  async function blockHash(block) {
    return sha256([
      block.prev, block.i, block.ts, block.file,
      block.num, Number(block.amount).toFixed(2), block.date || ""
    ].join("|"));
  }

  async function chainValid(chain) {
    for (var i = 0; i < chain.length; i++) {
      var previous = i ? chain[i - 1].hash : "0";
      if (chain[i].prev != previous ||
        chain[i].hash != await blockHash(chain[i])) {
        return false;
      }
    }
    return true;
  }

  async function documentData() {
    var file = el("ntIn").files[0];
    return {
      fileHash: file ? await sha256(await file.arrayBuffer()) : null,
      number: normalizeNumber(el("ntN").value),
      amount: parseAmount(el("ntA").value),
      date: el("ntD").value
    };
  }

  function showChain() {
    var chain = getChain();
    el("ntChain").textContent = chain.length
      ? "السجل المحلي المؤقت: " + chain.length + " كتلة  الرأس: " +
        chain[chain.length - 1].hash.slice(0, 24) + "..."
      : "";
  }

  el("ntIn").addEventListener("change", function () {
    el("ntName").textContent = this.files[0] ? this.files[0].name : "";
  });

  el("ntReg").addEventListener("click", async function () {
    var output = el("ntOut");
    try {
      var data = await documentData();
      if (!data.fileHash) {
        setText(output, "اختر ملف المستند أولًا.", "err");
        return;
      }
      var serverResult = await post("/api/notarize", {
        fileHash: data.fileHash,
        num: el("ntN").value.trim(),
        amount: el("ntA").value,
        date: data.date
      });
      if (serverResult) {
        showResult(output, serverResult);
        refreshServerChain();
        return;
      }
      // الخادم غير متاح: تسجيل محلي مؤقت
      if (!data.number || data.amount == null || data.amount <= 0) {
        setText(output, "رقم الفاتورة والمبلغ مطلوبان.", "err");
        return;
      }
      var chain = getChain();
      var duplicate = chain.find(function (block) {
        return block.file == data.fileHash || block.num == data.number;
      });
      if (duplicate) {
        showResult(output, {
          status: "warn",
          title: "المستند أو رقم الفاتورة مسجل محليًا في الكتلة رقم " + duplicate.i,
          findings: [LOCAL_NOTE]
        });
        return;
      }
      var block = {
        i: chain.length,
        ts: Date.now(),
        prev: chain.length ? chain[chain.length - 1].hash : "0",
        file: data.fileHash,
        num: data.number,
        amount: data.amount,
        date: data.date
      };
      block.hash = await blockHash(block);
      chain.push(block);
      saveChain(chain);
      showChain();
      showResult(output, {
        status: "warn",
        title: "تم التسجيل محليًا في الكتلة رقم " + block.i,
        findings: ["بصمة الملف: " + data.fileHash.slice(0, 20) + "...", LOCAL_NOTE]
      });
    } catch (error) {
      setText(output, "تعذر تسجيل البصمة.", "err");
    }
  });

  function fileToDataURL(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  el("companyForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    var output = el("companyOut");
    var name = el("companyName").value.trim();
    var email = el("companyEmail").value.trim();
    if (!name || !email) {
      setText(output, "اسم الشركة والبريد الإلكتروني مطلوبان.", "err");
      return;
    }
    setText(output, "جارٍ تسجيل بيانات الشركة...");
    var result = await post("/api/company/register", {
      name: name,
      email: email,
      phone: el("companyPhone").value.trim(),
      type: el("companyType").value.trim(),
      website: el("companyWebsite").value.trim()
    });
    if (result) {
      showResult(output, result);
      if (result.status == "clear") el("companyForm").reset();
    } else {
      setText(output, "تعذر الاتصال بالخادم.", "err");
    }
  });

  el("aiFxIn").addEventListener("change", async function () {
    var file = this.files && this.files[0];
    if (!file) return;
    var output = el("aiFxOut");
    setText(output, "جارٍ إرسال الصورة للتحليل الآمن...");
    try {
      var image = await fileToDataURL(file);
      var result = await post("/api/ai/analyze", { mode: "verify", image: image });
      if (!result) {
        setText(output, "تعذر الاتصال بالخادم.", "err");
        return;
      }
      showResult(output, result);
      if (result.confidence) {
        var confidence = document.createElement("p");
        confidence.className = "fine";
        confidence.textContent = "مستوى ثقة النموذج: " + result.confidence + "%";
        output.appendChild(confidence);
      }
      if (result.number) el("n").value = result.number;
      if (result.amount) el("a").value = result.amount;
      if (result.date) el("d").value = result.date;
    } catch (error) {
      setText(output, "تعذر تحليل الصورة.", "err");
    } finally {
      this.value = "";
    }
  });

  el("generateInvoice").addEventListener("click", async function () {
    var output = el("generatedInvoice");
    setText(output, "جارٍ إنشاء مسودة تجريبية...");
    var result = await post("/api/ai/analyze", { mode: "generate" });
    if (!result) {
      setText(output, "تعذر الاتصال بالخادم.", "err");
    } else if (result.status == "generated") {
      output.textContent = JSON.stringify(result.draft, null, 2);
    } else {
      showResult(output, result);
    }
  });

  el("ntChk").addEventListener("click", async function () {
    var output = el("ntOut");
    try {
      var data = await documentData();
      if (!data.fileHash) {
        setText(output, "اختر الملف المراد التحقق منه.", "err");
        return;
      }
      var serverResult = await post("/api/check", {
        fileHash: data.fileHash,
        num: el("ntN").value.trim(),
        amount: el("ntA").value,
        date: data.date
      });
      if (serverResult) {
        showResult(output, serverResult);
        return;
      }
      // الخادم غير متاح: نتحقق من السجل المحلي المؤقت فقط
      var chain = getChain();
      if (!chain.length) {
        showResult(output, {
          status: "warn",
          title: "لا توجد مستندات مسجلة",
          findings: ["الخادم غير متاح ولا يوجد سجل محلي."]
        });
        return;
      }
      if (!await chainValid(chain)) {
        showResult(output, {
          status: "invalid",
          title: "السجل المحلي تم العبث به",
          findings: ["سلسلة الكتل غير متطابقة."]
        });
        return;
      }
      var match = chain.find(function (block) { return block.file == data.fileHash; });
      if (match) {
        var problems = [];
        if (data.number && data.number != match.num) {
          problems.push("رقم الفاتورة المدخل لا يطابق المسجل.");
        }
        if (data.amount != null && Math.abs(data.amount - match.amount) >= 0.005) {
          problems.push("المبلغ المدخل " + data.amount +
            " والمسجل " + match.amount + ".");
        }
        if (problems.length) {
          showResult(output, {
            status: "invalid",
            title: "تم التلاعب بالبيانات",
            findings: problems.concat(LOCAL_NOTE)
          });
          return;
        }
        showResult(output, {
          status: "clear",
          title: "مستند أصلي لم يتغير",
          findings: [
            "يطابق الكتلة المحلية رقم " + match.i + " بتاريخ " +
              new Date(match.ts).toLocaleString("ar-EG") + ".",
            LOCAL_NOTE
          ]
        });
      } else if (data.number && chain.some(function (block) {
        return block.num == data.number;
      })) {
        showResult(output, {
          status: "invalid",
          title: "رقم الفاتورة مسجل بملف مختلف",
          findings: ["قد يكون المستند معدّلًا.", LOCAL_NOTE]
        });
      } else {
        showResult(output, {
          status: "warn",
          title: "مستند غير مسجل",
          findings: ["لا توجد بصمة مطابقة.", LOCAL_NOTE]
        });
      }
    } catch (error) {
      setText(output, "تعذر التحقق.", "err");
    }
  });

  function refreshServerChain() {
    fetch("/api/chain")
      .then(function (response) {
        if (!response.ok) throw new Error("chain");
        return response.json();
      })
      .then(function (server) {
        el("ntChain").textContent =
          "سجل الخادم: " + server.length + " كتلة" +
          (server.head ? "  الرأس: " + server.head.slice(0, 24) + "..." : "") +
          (server.intact ? "" : "  (السجل غير سليم!)");
      })
      .catch(showChain);
  }
  refreshServerChain();
})();