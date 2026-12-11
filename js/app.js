import { DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM, PUBLIC_IMAGE_BUCKET, MAX_IMAGE_BYTES, APP_VERSION } from "./config.js";
import * as CONFIG from "./config.js";
import {
  CATEGORY_NAMES,
  createSupabaseClient,
  escapeHTML,
  formatDate,
  isMissingFunction,
  showToast,
} from "./shared.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const client = createSupabaseClient();
let map,
  markerLayer,
  userLocationMarker = null,
  pickMode = false,
  currentUser = null,
  allReports = [],
  authMode = "login",
  realtimeChannel = null,
  notificationsChannel = null,
  photoUrls = new Map(),
  voteCounts = new Map(),
  myVotes = new Set(),
  notifications = [],
  formOpenedAt = 0,
  duplicateAcknowledged = false,
  installEvent = null;

// حالة التطبيق: زائر ولا حساب، وأي شاشة ظاهرة في بوابة الدخول.
let guestMode = false;
let gateMode = "signup";
// بوابة استعادة كلمة المرور مفتوحة: ممنوع نقفلها لحد ما الباسورد يتغيّر.
let recoveryPending = false;
const WEB_BASE = "https://azmyehab21.github.io/NOQTA/";
const NATIVE_CALLBACK = "noqta://auth-callback";
const GUEST_KEY = "noqta-guest";

const statusNames = { published: "منشور", in_progress: "قيد المتابعة", resolved: "تم الحل" };
const statusClass = { published: "", in_progress: "", resolved: "resolved" };
// يحفظ علامة مؤقتة عشان نعرض رسالة نجاح بعد الرجوع من جوجل أو من لينك تأكيد الإيميل.
function setFlash(kind) {
  try {
    localStorage.setItem("noqta-flash", JSON.stringify({ kind, t: Date.now() }));
  } catch {
    // التخزين المحلي مقفول (تصفح خاص): الرسالة مش ضرورية فنكمل عادي.
  }
}
// يقرا العلامة المؤقتة ويمسحها (صالحة 30 دقيقة).
function takeFlash() {
  try {
    const raw = localStorage.getItem("noqta-flash");
    localStorage.removeItem("noqta-flash");
    if (!raw) return null;
    const f = JSON.parse(raw);
    return Date.now() - f.t < 30 * 60 * 1000 ? f.kind : null;
  } catch {
    return null;
  }
}
function toast(message) {
  showToast($("#toast"), message);
}
// يكتب رسالة تحت الفورم باللون المناسب (خطأ أو نجاح).
function setMessage(el, message, isError = false) {
  el.textContent = message;
  el.style.color = isError ? "#ff8585" : "var(--cyan)";
}
function showModal(id) {
  $(id).showModal();
}
function closeModal(id) {
  $(id).close();
}
// يتأكد إن Supabase متظبط قبل أي عملية.
function requireClient() {
  if (!client) {
    toast("اربط Supabase أولاً من js/config.js ثم أعد تحميل الصفحة.");
    return false;
  }
  return true;
}

// يظبط زرار «تواصل معنا»: واتساب لو الرقم موجود في config.js، وإلا الإيميل.
function initContact() {
  const link = $("#contactLink"),
    mail = $("#contactEmailLink");
  if (!link) return;
  const email = CONFIG.CONTACT_EMAIL || "hello@noqta.example";
  const wa = String(CONFIG.CONTACT_WHATSAPP || "").replace(/\D/g, "");
  mail.href = "mailto:" + email;
  if (wa.length >= 8) {
    link.href = "https://wa.me/" + wa + "?text=" + encodeURIComponent("أهلاً نقطة، عندي استفسار.");
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "تواصل معنا عبر واتساب";
    mail.classList.remove("hidden");
  } else link.href = "mailto:" + email;
}
function initTheme() {
  const saved = localStorage.getItem("noqta-theme");
  if (saved) document.documentElement.dataset.theme = saved;
  $("#themeToggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("noqta-theme", next);
  });
}
// يبني خريطة Leaflet ويظبط الضغط على الخريطة لاختيار موقع البلاغ.
function initMap() {
  if (!window.L) {
    $("#liveMap").innerHTML = "تعذر تحميل مكتبة الخريطة. تحقق من الاتصال بالإنترنت.";
    return;
  }
  map = L.map("liveMap", { scrollWheelZoom: false }).setView(DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  const dropMapSkeleton = () => $("#mapSkeleton")?.classList.add("is-done");
  map.once("load", () => setTimeout(dropMapSkeleton, 200));
  map.whenReady(() => setTimeout(dropMapSkeleton, 400));
  setTimeout(dropMapSkeleton, 2500);
  map.on("click", (e) => {
    if (!pickMode) return;
    setReportCoordinates(e.latlng.lat, e.latlng.lng, "تم تحديد موقع البلاغ من الخريطة");
    pickMode = false;
    closeModal("#reportModal");
    showModal("#reportModal");
    toast("تم تحديد موقع البلاغ");
  });
  $("#locateBtn").addEventListener("click", () => getCurrentLocation({ forReport: false }));
  $("#reportCurrentLocationBtn").addEventListener("click", () => getCurrentLocation({ forReport: true }));
  $("#pickLocationBtn").addEventListener("click", () => {
    closeModal("#reportModal");
    pickMode = true;
    mapSectionScroll();
    toast("اضغط على المكان المطلوب في الخريطة");
  });
}

// يحط إحداثيات البلاغ في الفورم (الدقيقة بتتخزن للإدارة بس).
function setReportCoordinates(latitude, longitude, message = "تم تحديد الموقع") {
  $("#reportLat").value = Number(latitude).toFixed(6);
  $("#reportLng").value = Number(longitude).toFixed(6);
  const msg = $("#locationMessage");
  if (msg) msg.textContent = message;
  if (map) {
    const point = [Number(latitude), Number(longitude)];
    map.setView(point, 16);
    if (userLocationMarker) userLocationMarker.setLatLng(point);
    else
      userLocationMarker = L.circleMarker(point, {
        radius: 9,
        color: "#19b8c9",
        weight: 3,
        fillColor: "#19b8c9",
        fillOpacity: 0.45,
      }).addTo(map);
    userLocationMarker.bindPopup("موقع البلاغ المحدد");
  }
}
// يطلب موقع المستخدم من المتصفح (بعد ضغطه على الزر وموافقته فقط).
function getCurrentLocation({ forReport = false } = {}) {
  if (!navigator.geolocation) {
    toast("المتصفح لا يدعم تحديد الموقع الجغرافي.");
    return;
  }
  const button = forReport ? $("#reportCurrentLocationBtn") : $("#locateBtn");
  const originalText = button?.textContent;
  if (button) {
    button.disabled = true;
    if (forReport) button.textContent = "جارٍ تحديد موقعك…";
  }
  const restore = () => {
    if (button) {
      button.disabled = false;
      if (forReport) button.textContent = originalText || "◎ تحديد موقعي الحالي تلقائياً";
    }
  };
  navigator.geolocation.getCurrentPosition(
    (position) => {
      restore();
      const { latitude, longitude, accuracy } = position.coords;
      if (latitude < 30.4 || latitude > 31.9 || longitude < 30.5 || longitude > 32.2) {
        const message = "موقعك الحالي خارج نطاق الدقهلية. اختر موقعاً داخل نطاق إطلاق نقطة.";
        if (forReport) setMessage($("#reportMessage"), message, true);
        else toast(message);
        return;
      }
      if (forReport) {
        setReportCoordinates(
          latitude,
          longitude,
          `تم تحديد موقعك بدقة تقريبية ${Math.round(accuracy)} متر. يمكنك تعديل النقطة من الخريطة.`,
        );
        toast("تم ربط موقعك بالبلاغ");
      } else {
        map.setView([latitude, longitude], 16);
        if (userLocationMarker) userLocationMarker.setLatLng([latitude, longitude]);
        else
          userLocationMarker = L.circleMarker([latitude, longitude], {
            radius: 9,
            color: "#19b8c9",
            weight: 3,
            fillColor: "#19b8c9",
            fillOpacity: 0.45,
          }).addTo(map);
        userLocationMarker.bindPopup("موقعك الحالي").openPopup();
      }
    },
    (error) => {
      restore();
      const messages = {
        1: "رفضت إذن الموقع. اسمح للموقع باستخدام موقعك من إعدادات المتصفح.",
        2: "تعذر الوصول إلى موقعك. تأكد من تشغيل GPS أو خدمات الموقع.",
        3: "انتهت مهلة تحديد الموقع. حاول مرة أخرى.",
      };
      const message = messages[error.code] || "لم نتمكن من تحديد موقعك.";
      if (forReport) setMessage($("#reportMessage"), message, true);
      else toast(message);
    },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
  );
}

// ينزل لقسم الخريطة ويعيد حساب حجمها بعد السكرول.
function mapSectionScroll() {
  document.querySelector("#map-section").scrollIntoView({ behavior: "smooth" });
  setTimeout(() => {
    if (map) map.invalidateSize();
  }, 400);
}
// لون علامة الخريطة حسب حالة البلاغ.
function markerColor(status) {
  return status === "resolved" ? "#35c78a" : status === "in_progress" ? "#f2b85b" : "#66a9ff";
}
// يرسم علامات البلاغات (الإحداثيات هنا تقريبية من view العام).
function renderMarkers(reports) {
  if (!markerLayer) return;
  markerLayer.clearLayers();
  reports.forEach((r) => {
    if (typeof r.latitude !== "number" || typeof r.longitude !== "number") return;
    const marker = L.circleMarker([r.latitude, r.longitude], {
      radius: 8,
      color: markerColor(r.status),
      weight: 2,
      fillColor: markerColor(r.status),
      fillOpacity: 0.9,
    });
    marker.bindPopup(
      `<b>${escapeHTML(r.title)}</b><br>${escapeHTML(CATEGORY_NAMES[r.category] || "أخرى")} · ${escapeHTML(statusNames[r.status] || "تحت المراجعة")}<br><small>${escapeHTML(r.area || "الدقهلية")}</small>`,
    );
    marker.addTo(markerLayer);
  });
}
function renderReports(reports) {
  const grid = $("#reportsGrid");
  if (!reports.length) {
    grid.innerHTML =
      '<div class="empty-state"><svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M5 4h14v16l-7-3.5L5 20V4Z"/></svg><span>مفيش بلاغات تطابق التصفية دي.</span></div>';
    return;
  }
  grid.innerHTML = reports
    .slice(0, 9)
    .map((r) => {
      const photo = (photoUrls.get(r.id) || [])[0];
      const votes = voteCounts.get(r.id) || 0;
      return `<article class="report-card" data-report-id="${escapeHTML(r.id)}"><div class="report-image">${
        photo
          ? `<img src="${escapeHTML(photo)}" alt="صورة البلاغ: ${escapeHTML(r.title)}" loading="lazy" decoding="async">`
          : "⌖"
      }</div><div class="report-content"><div class="report-meta"><span class="tag">${escapeHTML(
        CATEGORY_NAMES[r.category] || "أخرى",
      )}</span><span class="status-tag ${statusClass[r.status] || ""}">${escapeHTML(
        statusNames[r.status] || "جديد",
      )}</span></div><h3>${escapeHTML(r.title)}</h3><p>${escapeHTML((r.description || "").slice(0, 115))}${
        (r.description || "").length > 115 ? "…" : ""
      }</p><div class="report-foot"><span>⌖ ${escapeHTML(
        r.area || "الدقهلية",
      )}</span><span>${formatDate(r.created_at)}</span></div><div class="report-foot"><span class="votes">♡ <b data-vote-count="${escapeHTML(
        r.id,
      )}">${votes}</b> أنا كمان</span><button class="text-btn" type="button" data-open-report="${escapeHTML(
        r.id,
      )}">تفاصيل البلاغ ←</button></div></div></article>`;
    })
    .join("");
}
// يطبق فلاتر التصنيف والحالة على البلاغات المعروضة.
function applyFilters() {
  const category = $("#categoryFilter").value,
    status = $("#statusFilter").value;
  const filtered = allReports.filter(
    (r) => (!category || r.category === category) && (!status || r.status === status),
  );
  renderReports(filtered);
  renderMarkers(filtered);
}
function updateStats(reports) {
  $("#statTotal").textContent = reports.length.toLocaleString("ar-EG-u-nu-latn");
  $("#statResolved").textContent = reports
    .filter((r) => r.status === "resolved")
    .length.toLocaleString("ar-EG-u-nu-latn");
  $("#statActive").textContent = reports
    .filter((r) => ["published", "in_progress"].includes(r.status))
    .length.toLocaleString("ar-EG-u-nu-latn");
}
// إحصائيات حقيقية من الداتابيز (عدد البلاغات، اللي اتحل، ومتوسط وقت الحل).
async function loadPublicStats() {
  if (!client) return;
  const { data, error } = await client.rpc("public_stats");
  if (error || !data) return;
  const num = (v) => Number(v || 0).toLocaleString("ar-EG-u-nu-latn");
  const set = (id, value) => {
    const el = $(id);
    if (el) el.textContent = value;
  };
  set("#statTotal", num(data.total));
  set("#statResolved", num(data.resolved));
  set("#statActive", num(data.active));
  const hours = data.avg_resolve_hours;
  let avg = "—";
  if (hours !== null && hours !== undefined) {
    const h = Number(hours);
    if (h < 1) avg = "أقل من ساعة";
    else if (h < 24) avg = `${Math.round(h).toLocaleString("ar-EG-u-nu-latn")} ساعة`;
    else avg = `${Math.round(h / 24).toLocaleString("ar-EG-u-nu-latn")} يوم`;
  }
  set("#statAvg", avg);
}

// يجيب البلاغات المنشورة من view public_reports (إحداثيات مقرّبة).
async function loadReports() {
  if (!client) {
    allReports = [];
    renderReports([]);
    updateStats([]);
    $("#reportsGrid").innerHTML =
      '<div class="empty-state">الموقع جاهز للربط. أضف بيانات Supabase في js/config.js لعرض البلاغات الحقيقية.</div>';
    return;
  }
  const { data, error } = await client
    .from("public_reports")
    .select("id,title,description,category,status,latitude,longitude,area,created_at,photo_path,photo_paths")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    console.error(error);
    toast("تعذر تحميل البلاغات. تحقق من تشغيل SQL وسياسات RLS.");
    return;
  }
  allReports = data || [];
  await Promise.all([loadReportPhotos(allReports), loadVoteData()]);
  updateStats(allReports);
  loadPublicStats();
  applyFilters();
}
// تحديث مباشر عند أي تغيير، والموقع كمان بيحدّث نفسه كل دقيقة.
function subscribeRealtime() {
  if (!client) return;
  if (realtimeChannel) client.removeChannel(realtimeChannel);
  realtimeChannel = client
    .channel("public-reports-live")
    .on("postgres_changes", { event: "*", schema: "public", table: "reports" }, () => loadReports())
    .subscribe();
}
setInterval(() => {
  if (!document.hidden && client) loadReports();
}, 60000);
// يحدّث حالة الدخول وزراري «حسابي» ولوحة الإدارة (الإخفاء شكلي، والحماية الحقيقية RLS).
async function refreshSession() {
  if (!client) return;
  const { data } = await client.auth.getSession();
  currentUser = data.session?.user || null;
  const accountTab = $("#mobileLoginBtn"),
    accountLabel = $("#accountLabel");
  if (accountTab && accountLabel) {
    accountTab.classList.toggle("is-user", Boolean(currentUser));
    accountTab.classList.toggle("is-guest", !currentUser && guestMode);
    accountLabel.textContent = !currentUser && guestMode ? "زائر" : "حسابي";
    accountTab.setAttribute(
      "aria-label",
      currentUser ? "حسابي" : guestMode ? "داخل كزائر — اضغط لعمل حساب" : "تسجيل الدخول",
    );
  }
  setIdentityBlocks();
  if (!currentUser && !guestMode && !gateIsOpen()) showGate("signup");
  if ((currentUser || guestMode) && !recoveryPending) hideGate();
  if (currentUser) {
    await loadNotifications();
    subscribeNotifications();
    initPush();
  } else {
    notifications = [];
    renderNotifications();
  }
  const adminLink = $("#adminNavLink"),
    mobileAdminLink = $("#adminMobileLink");
  if (!currentUser) {
    adminLink?.classList.add("hidden");
    mobileAdminLink?.classList.add("hidden");
    return;
  }
  const { data: profile, error } = await client
    .from("profiles")
    .select("role")
    .eq("id", currentUser.id)
    .maybeSingle();
  const staff = !error && profile && ["admin", "moderator"].includes(profile.role);
  adminLink?.classList.toggle("hidden", !staff);
  mobileAdminLink?.classList.toggle("hidden", !staff);
  await syncProfileFromProvider();
}
// يبدأ الدخول بجوجل عبر Supabase OAuth.
async function signInWithGoogle() {
  if (!requireClient()) return;
  const btn = $("#googleAuthBtn"),
    message = $("#authMessage");
  if (btn) btn.disabled = true;
  setMessage(message, "جارٍ تحويلك إلى جوجل…");
  setFlash("google");
  const native = isNativeApp();
  const { data, error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: native ? NATIVE_CALLBACK : WEB_BASE,
      skipBrowserRedirect: native,
      queryParams: { prompt: "select_account" },
    },
  });
  if (!error && native && data?.url) {
    try {
      await window.Capacitor.Plugins.Browser.open({ url: data.url, presentationStyle: "popover" });
      setMessage(message, "كمّل الدخول في المتصفح. لو مارجعكش للتطبيق، ارجع هنا وسجّل بالإيميل.");
      if (btn) btn.disabled = false;
      return;
    } catch (browserError) {
      console.error("NOQTA native browser failed:", browserError);
      setMessage(message, "تعذر فتح صفحة جوجل. جرّب الدخول بالإيميل.", true);
      if (btn) btn.disabled = false;
      return;
    }
  }
  if (error) {
    console.error("NOQTA google sign-in failed:", error);
    takeFlash();
    setMessage(message, "مش قادرين ندخلك بجوجل دلوقتي، جرّب تاني أو ادخل بالإيميل.", true);
    if (btn) btn.disabled = false;
  }
}
// يقرا خطأ الدخول لو رجعنا من جوجل برسالة فشل في الرابط.
function takeAuthRedirectError() {
  const raw = location.hash && location.hash.length > 1 ? location.hash.slice(1) : "";
  if (!raw || raw.indexOf("error") === -1) return "";
  const params = new URLSearchParams(raw);
  const description = params.get("error_description") || params.get("error") || "";
  history.replaceState(null, "", location.pathname + location.search);
  return description.replace(/\+/g, " ");
}
// يحوّل أخطاء الدخول لرسالة عربي مفهومة.
function explainAuthError(message) {
  const text = String(message || "");
  if (/already|exists|registered|identity/i.test(text))
    return "الإيميل ده مسجل قبل كده بكلمة مرور. ادخل بكلمة المرور، أو استخدم نفس طريقة الدخول اللي سجلت بيها.";
  if (/invalid login credentials|invalid_grant/i.test(text)) return "الإيميل أو كلمة المرور غير صحيحة.";
  if (/email not confirmed/i.test(text)) return "لازم تأكد بريدك الأول من اللينك اللي بعتناه على إيميلك.";
  if (/rate limit|too many|over_email_send_rate_limit/i.test(text))
    return "محاولات كتير في وقت قصير. استنى دقيقة وجرّب تاني.";
  return text || "حصل خطأ أثناء الدخول، جرّب تاني.";
}
// يكمّل اسم وصورة الحساب من جوجل لو لسه فاضيين.
async function syncProfileFromProvider() {
  if (!client || !currentUser) return;
  const meta = currentUser.user_metadata || {};
  const fullName = (meta.full_name || meta.name || meta.display_name || "").trim();
  const avatar = (meta.avatar_url || meta.picture || "").trim();
  if (!fullName && !avatar) return;
  try {
    const { data: profile, error } = await client
      .from("profiles")
      .select("display_name,avatar_url")
      .eq("id", currentUser.id)
      .maybeSingle();
    if (error || !profile) return;
    const savedName = (profile.display_name || "").trim();
    const emailPrefix = (currentUser.email || "").split("@")[0].toLowerCase();
    const nameIsPlaceholder = !savedName || savedName.toLowerCase() === emailPrefix;
    const patch = {};
    if (fullName && nameIsPlaceholder) patch.display_name = fullName;
    if (avatar && !profile.avatar_url) patch.avatar_url = avatar;
    if (!Object.keys(patch).length) return;
    let { error: updateError } = await client.rpc("update_my_profile", {
      p_display_name: patch.display_name ?? null,
      p_phone: null,
      p_avatar_url: patch.avatar_url ?? null,
    });
    if (isMissingFunction(updateError))
      ({ error: updateError } = await client.from("profiles").update(patch).eq("id", currentUser.id));
    if (updateError) console.warn("NOQTA profile sync skipped:", updateError.message);
  } catch (err) {
    console.warn("NOQTA profile sync failed:", err);
  }
}
/* ---------------------- بوابة الدخول والزائر ---------------------- */

function readGuestFlag() {
  try {
    return localStorage.getItem(GUEST_KEY) === "1";
  } catch {
    return false;
  }
}

function setGuestFlag(on) {
  guestMode = Boolean(on);
  try {
    if (on) localStorage.setItem(GUEST_KEY, "1");
    else localStorage.removeItem(GUEST_KEY);
  } catch {
    // التخزين مقفول (تصفح خاص): الزيارة هتفضل في الذاكرة بس.
  }
}

function gateIsOpen() {
  const gate = $("#authGate");
  return Boolean(gate) && !gate.hidden;
}

// يبدّل بين ثلاث شاشات جوه البوابة: الدخول، طلب الاستعادة، تعيين كلمة مرور جديدة.
function setGatePanel(panel) {
  $("#gateForm").hidden = panel !== "auth";
  $("#resetForm").hidden = panel !== "reset";
  $("#newPassForm").hidden = panel !== "newpass";
  // بنخفي التبويبات والدخول كزائر وقت استعادة كلمة المرور.
  $("#authGate")?.classList.toggle("recovery-mode", panel === "newpass");
  const gate = $("#authGate");
  if (gate) gate.scrollTop = 0;
}

function setGateMode(mode) {
  gateMode = mode === "login" ? "login" : "signup";
  const isSignup = gateMode === "signup";
  $("#gateTabSignup")?.setAttribute("aria-selected", String(isSignup));
  $("#gateTabLogin")?.setAttribute("aria-selected", String(!isSignup));
  $("#gateTitle").textContent = isSignup ? "أنشئ حسابك في نقطة" : "أهلاً بيك تاني";
  $("#gateSub").textContent = isSignup
    ? "دقيقة واحدة، وتبقى قادر تتابع كل بلاغ كتبته من الاستلام لحد الحل."
    : "سجّل دخولك عشان تتابع بلاغاتك وتوصلك تنبيهاتها.";
  $("#authNameWrap").hidden = !isSignup;
  $("#authSubmit").textContent = isSignup ? "إنشاء الحساب" : "دخول";
  $("#forgotBtn").hidden = isSignup;
  $("#authPassword").setAttribute("autocomplete", isSignup ? "new-password" : "current-password");
  $("#authPassword").value = "";
  setMessage($("#authMessage"), "");
  setGatePanel("auth");
}

// البوابة بتفتح أول حاجة في التطبيق، أو لما المستخدم يحاول يعمل حاجة محتاجة حساب.
function showGate(mode = "signup") {
  if (!client) {
    toast("اربط Supabase أولاً من js/config.js ثم أعد تحميل الصفحة.");
    return;
  }
  setGateMode(mode);
  const gate = $("#authGate");
  if (!gate) return;
  gate.hidden = false;
  document.body.classList.add("gate-open");
  setTimeout(() => {
    const target = mode === "login" ? $("#authEmail") : $("#authName");
    if (target && !target.closest("[hidden]")) target.focus({ preventScroll: true });
  }, 160);
}

function hideGate() {
  const gate = $("#authGate");
  if (!gate) return;
  gate.hidden = true;
  document.body.classList.remove("gate-open");
}

function openAuth() {
  showGate("login");
}

function enterGuest() {
  setGuestFlag(true);
  hideGate();
  toast("داخل كزائر. تقدر تبلّغ عادي، ولو عايز تتابع بلاغاتك اعمل حساب في أي وقت.");
  refreshSession();
}

// يطلب لينك استعادة كلمة المرور من Supabase.
async function requestPasswordReset() {
  if (!requireClient()) return;
  const email = $("#resetEmail").value.trim();
  const message = $("#resetMessage");
  if (!email) {
    setMessage(message, "اكتب إيميلك الأول.", true);
    return;
  }
  const btn = $("#resetSubmit");
  btn.disabled = true;
  setMessage(message, "بنبعت اللينك…");
  try {
    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: WEB_BASE + "pages/reset.html",
    });
    if (error) throw error;
    setMessage(
      message,
      "لو الإيميل ده مسجل عندنا، هيوصلك لينك تعيّن بيه كلمة مرور جديدة خلال دقيقة. راجع الوارد والسبام.",
    );
  } catch (e) {
    setMessage(message, explainAuthError(e?.message || ""), true);
  } finally {
    btn.disabled = false;
  }
}

// يحفظ كلمة المرور الجديدة بعد ما المستخدم يفتح لينك الاستعادة.
async function saveNewPassword() {
  if (!requireClient()) return;
  const first = $("#newPass1").value,
    second = $("#newPass2").value,
    message = $("#newPassMessage");
  if (first.length < 6) {
    setMessage(message, "كلمة المرور لازم 6 أحرف على الأقل.", true);
    return;
  }
  if (first !== second) {
    setMessage(message, "كلمتين المرور مش زي بعض.", true);
    return;
  }
  const btn = $("#newPassSubmit");
  btn.disabled = true;
  try {
    const { error } = await client.auth.updateUser({ password: first });
    if (error) throw error;
    setMessage(message, "تم تغيير كلمة المرور. جارٍ فتح التطبيق…");
    setGuestFlag(false);
    recoveryPending = false;
    setTimeout(async () => {
      hideGate();
      if (location.hash) history.replaceState(null, "", location.pathname + location.search);
      await refreshSession();
    }, 900);
  } catch (e) {
    setMessage(message, explainAuthError(e?.message || ""), true);
  } finally {
    btn.disabled = false;
  }
}

function isNativeApp() {
  return Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

// يقرا الرجوع من جوجل جوه تطبيق الأندرويد (noqta://auth-callback#access_token=...)
async function handleNativeOAuthCallback(url) {
  if (!url || url.indexOf("auth-callback") === -1) return false;
  const raw = url.split("#")[1] || url.split("?")[1] || "";
  const params = new URLSearchParams(raw);
  const errorText = params.get("error_description") || params.get("error");
  if (errorText) {
    toast(explainAuthError(errorText));
    return true;
  }
  // supabase-js بيستخدم PKCE افتراضياً، فالرجوع بيبقى ?code=... مش #access_token
  const code = params.get("code");
  if (code) {
    const { error: codeError } = await client.auth.exchangeCodeForSession(code);
    if (codeError) {
      toast(explainAuthError(codeError.message));
      return true;
    }
    setGuestFlag(false);
    hideGate();
    await refreshSession();
    toast("تم تسجيل الدخول بجوجل");
    return true;
  }
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (!accessToken || !refreshToken) return false;
  const { error } = await client.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
  if (error) {
    toast(explainAuthError(error.message));
    return true;
  }
  setGuestFlag(false);
  hideGate();
  await refreshSession();
  toast("تم تسجيل الدخول بجوجل");
  return true;
}

/* ---------------------- إشعارات فورية (FCM) ---------------------- */
let pushReady = false;
async function initPush() {
  const P = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.PushNotifications;
  if (!P || !isNativeApp() || pushReady || !client || !currentUser) return;
  pushReady = true;
  try {
    await P.createChannel({
      id: "noqta_reports",
      name: "بلاغات نقطة",
      description: "تحديثات حالة البلاغات",
      importance: 5,
      visibility: 1,
      vibration: true,
    });
    let perm = await P.checkPermissions();
    if (perm.receive !== "granted") perm = await P.requestPermissions();
    if (perm.receive !== "granted") {
      pushReady = false;
      return;
    }
    P.addListener("registration", async (t) => {
      const value = t && t.value;
      if (!value || !client || !currentUser) return;
      const row = {
        user_id: currentUser.id,
        token: value,
        platform: "android",
        device_info: (navigator.userAgent || "").slice(0, 120),
        last_seen_at: new Date().toISOString(),
      };
      const { error } = await client.from("device_tokens").upsert(row, { onConflict: "token" });
      if (error) console.warn("NOQTA push token save failed:", error.message);
    });
    P.addListener("registrationError", (e) => console.warn("NOQTA push registration error:", e));
    P.addListener("pushNotificationActionPerformed", (ev) => {
      const rid = ev?.notification?.data?.report_id;
      if (rid) location.href = "index.html#report-" + encodeURIComponent(rid);
    });
    await P.register();
  } catch (e) {
    pushReady = false;
    console.warn("NOQTA push init skipped:", e && e.message);
  }
}

/* ---------------------- إحساس التطبيق الأصلي ---------------------- */

const RIPPLE_TARGETS = ".btn, .icon-btn, .tab-item, .text-btn, .gate-tab, .account-chip, .report-card, .info-link";

function haptic(kind = "light") {
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Haptics;
  if (!plugin) return;
  try {
    if (kind === "success") plugin.notification({ type: "SUCCESS" });
    else plugin.impact({ style: "LIGHT" });
  } catch (e) {
    // الجهاز مش بيدعم الهابتكس: نتجاهل بهدوء.
  }
}

// موجة ضغط (ripple) على أي عنصر قابل للضغط + هابتكس خفيفة.
function initRipple() {
  document.addEventListener(
    "pointerdown",
    (event) => {
      const el = event.target.closest(RIPPLE_TARGETS);
      if (!el || el.disabled) return;
      el.classList.add("ripple-host");
      const rect = el.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) || 40;
      const ink = document.createElement("span");
      ink.className = "ripple-ink";
      ink.style.width = ink.style.height = size + "px";
      ink.style.left = event.clientX - rect.left - size / 2 + "px";
      ink.style.top = event.clientY - rect.top - size / 2 + "px";
      el.appendChild(ink);
      setTimeout(() => ink.remove(), 620);
      haptic("light");
    },
    { passive: true },
  );
}

function initOffline() {
  const bar = $("#offlineBar");
  if (!bar) return;
  const sync = () => bar.classList.toggle("hidden", navigator.onLine);
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
  sync();
}

function initGate() {
  $("#gateTabSignup")?.addEventListener("click", () => setGateMode("signup"));
  $("#gateTabLogin")?.addEventListener("click", () => setGateMode("login"));
  $("#forgotBtn")?.addEventListener("click", () => {
    $("#resetEmail").value = $("#authEmail").value.trim();
    setMessage($("#resetMessage"), "");
    setGatePanel("reset");
    $("#resetEmail").focus({ preventScroll: true });
  });
  $("#resetBack")?.addEventListener("click", () => {
    setGateMode("login");
    setGatePanel("auth");
  });
  $("#resetSubmit")?.addEventListener("click", requestPasswordReset);
  $("#resetEmail")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      requestPasswordReset();
    }
  });
  $("#newPassSubmit")?.addEventListener("click", saveNewPassword);
  $("#guestBtn")?.addEventListener("click", enterGuest);
  if (isNativeApp()) {
    document.body.classList.add("is-native");
    const appPlugin = window.Capacitor.Plugins?.App;
    appPlugin?.addListener("appUrlOpen", async (event) => {
      const handled = await handleNativeOAuthCallback(event.url);
      if (handled) {
        // نقفل تاب المتصفح اللي فتح صفحة جوجل بعد ما رجعنا للتطبيق.
        try {
          await window.Capacitor.Plugins?.Browser?.close();
        } catch (e) {
          // مفيش تاب مفتوح: نتجاهل.
        }
      }
    });
  }
}
// تسجيل الدخول أو إنشاء حساب بالإيميل من بوابة الدخول.
async function handleAuth() {
  if (!requireClient()) return;
  const email = $("#authEmail").value.trim(),
    password = $("#authPassword").value;
  const message = $("#authMessage");
  if (!email || !password) {
    setMessage(message, "اكتب الإيميل وكلمة المرور.", true);
    return;
  }
  const displayName = ($("#authName")?.value || "").trim();
  if (gateMode === "signup" && displayName.length < 2) {
    setMessage(message, "اكتب اسمك (حرفين على الأقل) عشان يظهر جنب بلاغاتك.", true);
    return;
  }
  const btn = $("#authSubmit");
  btn.disabled = true;
  try {
    let result;
    if (gateMode === "login") {
      result = await client.auth.signInWithPassword({ email, password });
    } else {
      result = await client.auth.signUp({
        email,
        password,
        options: {
          data: { display_name: displayName },
          emailRedirectTo: WEB_BASE,
        },
      });
      const identities = result.data?.user?.identities;
      if (!result.error && Array.isArray(identities) && identities.length === 0)
        throw new Error("email already registered");
    }
    if (result.error) throw result.error;
    if (gateMode === "signup" && !result.data.session) {
      setGateMode("login");
      $("#authEmail").value = email;
      setMessage($("#authMessage"), "تم إنشاء حسابك. بعتنالك لينك تأكيد على " + email + "، افتحه وبعدها ادخل بكلمة المرور.");
      toast("تم إنشاء الحساب. أكّد الإيميل من بريدك.");
      return;
    }
    currentUser = result.data.user;
    setGuestFlag(false);
    hideGate();
    toast(gateMode === "signup" ? "تم إنشاء حسابك وتسجيل الدخول" : "تم تسجيل الدخول");
    takeFlash();
    await refreshSession();
  } catch (e) {
    console.error("NOQTA auth failed:", e);
    setMessage(message, explainAuthError(e?.message || ""), true);
  } finally {
    btn.disabled = false;
  }
}
// يرفع صورة البلاغ للبكت الخاص ويرجع مسارها.
async function uploadImage(file) {
  if (!file) return null;
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
    throw new Error("صيغة الصورة غير مدعومة.");
  if (file.size > MAX_IMAGE_BYTES) throw new Error("حجم الصورة يجب ألا يتجاوز 5 ميجابايت.");
  const prepared = await downscaleImage(file);
  const ext = prepared.type.split("/")[1].replace("jpeg", "jpg"),
    path = `reports/${crypto.randomUUID()}.${ext}`;
  const { error } = await client.storage
    .from(PUBLIC_IMAGE_BUCKET)
    .upload(path, prepared, { contentType: prepared.type, upsert: false });
  if (error) throw error;
  return path;
}
// يرسل بلاغ جديد (بيتراجع قبل النشر). بيشتغل بحساب أو من غير حساب.
async function submitReport(event) {
  event.preventDefault();
  if (!requireClient()) return;
  const message = $("#reportMessage");
  // فخ للبوتات: الحقل مخفي عن المستخدم، فلو اتملى يبقى مش إنسان.
  if ($("#reportWebsite").value.trim()) {
    setMessage(message, "تعذر إرسال البلاغ. جرّب تاني.", true);
    return;
  }
  if (formOpenedAt && Date.now() - formOpenedAt < 5000) {
    setMessage(message, "استنى لحظة صغيرة قبل الإرسال.", true);
    return;
  }
  const lat = Number($("#reportLat").value),
    lng = Number($("#reportLng").value);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 30.4 || lat > 31.9 || lng < 30.5 || lng > 32.2) {
    setMessage(message, "حدد موقعاً داخل نطاق الدقهلية بصورة صحيحة.", true);
    return;
  }
  const title = $("#reportTitle").value.trim(),
    description = $("#reportDescription").value.trim(),
    category = $("#reportCategory").value,
    area = $("#reportArea").value.trim() || "الدقهلية";
  if (title.length < 5) {
    setMessage(message, "عنوان البلاغ لازم يكون 5 حروف على الأقل.", true);
    return;
  }
  if (!category) {
    setMessage(message, "اختر تصنيف البلاغ.", true);
    return;
  }
  let phone = "";
  if (!currentUser) {
    phone = ($("#reportPhone").value || "").replace(/[^0-9+]/g, "");
    if (!/^(?:\+?20|0020|0)?1[0-9]{9}$/.test(phone)) {
      setMessage(message, "اكتب رقم موبايل مصري صحيح (مثال 01012345678).", true);
      return;
    }
  }
  if (!duplicateAcknowledged) {
    const similar = await findDuplicates(lat, lng, category);
    if (similar.length) {
      renderDuplicateWarning(similar);
      duplicateAcknowledged = true;
      setMessage(message, "راجع البلاغات القريبة. لو المشكلة مختلفة، اضغط إرسال تاني.", false);
      return;
    }
  }
  const submit = $("#submitReport");
  submit.disabled = true;
  submit.textContent = "جارٍ إرسال البلاغ…";
  try {
    const files = Array.from($("#reportImage").files || []).slice(0, 3);
    const photoPaths = [];
    for (const file of files) {
      const path = await uploadImage(file);
      if (path) photoPaths.push(path);
    }
    const storagePath = photoPaths[0] || null;
    if (currentUser) {
      const { error } = await client.from("reports").insert({
        user_id: currentUser.id,
        storage_path: storagePath,
        photo_paths: photoPaths.length ? photoPaths : null,
        title,
        category,
        description,
        latitude: lat,
        longitude: lng,
        area,
        status: "pending",
        visibility: "private",
      });
      if (error) {
        console.error("NOQTA report insert failed:", error);
        throw new Error(error.message || "رفضت قاعدة البيانات حفظ البلاغ. راجع صلاحيات reports وسياسات RLS.");
      }
    } else {
      const { error } = await client.rpc("submit_anonymous_report", {
        p_title: title,
        p_description: description,
        p_category: category,
        p_latitude: lat,
        p_longitude: lng,
        p_area: area,
        p_storage_path: storagePath,
        p_storage_paths: photoPaths.length ? photoPaths : null,
        p_phone: phone,
        p_name: $("#reportName").value.trim() || null,
      });
      if (error) {
        console.error("NOQTA anonymous report failed:", error);
        throw new Error(error.message || "تعذر إرسال البلاغ.");
      }
    }
    $("#reportForm").reset();
    hideDuplicateWarning();
    formOpenedAt = 0;
    haptic("success");
    setMessage(
      message,
      currentUser
        ? "تم استلام البلاغ وإرساله للمراجعة."
        : "تم استلام البلاغ وإرساله للمراجعة. لو عايز تتابعه وتوصلك تحديثاته، اعمل حساب في أي وقت.",
    );
    toast("تم إرسال البلاغ للمراجعة بنجاح");
    setTimeout(() => closeModal("#reportModal"), 1100);
  } catch (e) {
    console.error(e);
    setMessage(message, e.message || "تعذر إرسال البلاغ.", true);
  } finally {
    submit.disabled = false;
    submit.textContent = "إرسال البلاغ للمراجعة";
  }
}
function openReport() {
  if (!requireClient()) return;
  $("#reportMessage").textContent = "";
  hideDuplicateWarning();
  setIdentityBlocks();
  formOpenedAt = Date.now();
  showModal("#reportModal");
}
// التاب بار السفلي: تنقل سريع بين الخريطة والبلاغات على الموبايل.
function setActiveTab(selector) {
  document.querySelectorAll(".tab-item").forEach((el) => el.classList.toggle("active", el.matches(selector)));
}

function initTabbar() {
  $("#tabHome")?.addEventListener("click", () => {
    setActiveTab("#tabHome");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  $("#tabMap")?.addEventListener("click", () => {
    setActiveTab("#tabMap");
    document.getElementById("map-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#tabReports")?.addEventListener("click", () => {
    setActiveTab("#tabReports");
    document.getElementById("reports-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  if (!("IntersectionObserver" in window)) return;
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        if (entry.target.id === "map-section") setActiveTab("#tabMap");
        if (entry.target.id === "reports-section") setActiveTab("#tabReports");
      });
    },
    { rootMargin: "-45% 0px -50% 0px" },
  );
  ["map-section", "reports-section"].forEach((id) => {
    const section = document.getElementById(id);
    if (section) observer.observe(section);
  });
}

function initEvents() {
  ["#reportTopBtn", "#heroReportBtn", "#mapReportBtn", "#bannerReportBtn", "#mobileReportBtn"].forEach((s) =>
    $(s)?.addEventListener("click", openReport),
  );
  document.querySelectorAll("#loginBtn, #mobileLoginBtn").forEach((btn) =>
    btn.addEventListener("click", () => {
      if (currentUser) location.href = "pages/profile.html";
      else openAuth();
    }),
  );
  $("#gateForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    handleAuth();
  });
  $("#googleAuthBtn")?.addEventListener("click", signInWithGoogle);
  initGate();
  $("#reportForm").addEventListener("submit", submitReport);
  $("#closeReport").addEventListener("click", () => closeModal("#reportModal"));
  $("#detailShare")?.addEventListener("click", () => {
    const id = $("#reportDetailModal").dataset.reportId;
    if (id) shareReport(id);
  });
  $("#categoryFilter").addEventListener("change", applyFilters);
  $("#statusFilter").addEventListener("change", applyFilters);
  $("#clearFilters").addEventListener("click", () => {
    $("#categoryFilter").value = "";
    $("#statusFilter").value = "";
    applyFilters();
  });
  initTabbar();
  $$(".modal").forEach((d) =>
    d.addEventListener("click", (e) => {
      if (e.target === d) d.close();
    }),
  );
  // فتح تفاصيل البلاغ من الكارت أو من زرار «تفاصيل البلاغ».
  document.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-open-report]");
    if (trigger) {
      event.preventDefault();
      openReportDetail(trigger.dataset.openReport);
      return;
    }
    const card = event.target.closest(".report-card[data-report-id]");
    if (card) openReportDetail(card.dataset.reportId);
  });
  $("#detailVoteBtn").addEventListener("click", () => {
    const id = $("#reportDetailModal").dataset.reportId;
    if (id) toggleVote(id);
  });
  $("#closeDetail").addEventListener("click", () => closeModal("#reportDetailModal"));
  $("#bellBtn").addEventListener("click", (event) => {
    event.stopPropagation();
    toggleBell();
  });
  $("#mobileBellBtn")?.addEventListener("click", () => toggleBell(true));
  $("#bellMarkRead").addEventListener("click", markNotificationsRead);
  document.addEventListener("click", (event) => {
    if (
      !$("#bellPanel").classList.contains("hidden") &&
      !event.target.closest("#bellPanel") &&
      !event.target.closest("#bellBtn")
    )
      toggleBell(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") toggleBell(false);
  });
  initInstall();
}

/* ===================== v8: الصور والتصويت والتنبيهات ===================== */

const TIMELINE_LABELS = {
  pending: "بانتظار المراجعة",
  published: "تم النشر",
  in_progress: "قيد المعالجة",
  resolved: "تم الحل",
  rejected: "مرفوض",
  duplicate: "مكرر",
  needs_info: "محتاج معلومات",
};

// يجيب روابط مؤقتة (ساعة) لصور البلاغات المنشورة من البكت الخاص.
async function loadReportPhotos(rows) {
  if (!client) return;
  const pending = rows.filter((r) => !photoUrls.has(r.id));
  const paths = [];
  const owners = [];
  pending.forEach((r) => {
    const list = Array.isArray(r.photo_paths) && r.photo_paths.length ? r.photo_paths : r.photo_path ? [r.photo_path] : [];
    if (!list.length) return;
    owners.push({ id: r.id, list });
    paths.push(...list);
  });
  if (!paths.length) return;
  const bucket = client.storage.from(PUBLIC_IMAGE_BUCKET);
  const { data, error } = await bucket.createSignedUrls(paths, 3600);
  if (error || !data) return;
  const byPath = new Map(data.filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]));

  // الصورة المرفوعة للتو ممكن التخزين ياخد ثواني لحد ما يبقى ليها رابط موقّع:
  // بنعيد المحاولة مرة واحدة بعد لحظة بدل ما الصورة تختفي.
  const missing = [...new Set(paths)].filter((p) => !byPath.has(p));
  if (missing.length) {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const retry = await bucket.createSignedUrls(missing, 3600);
    if (retry.data) {
      retry.data.forEach((d) => {
        if (d.signedUrl) byPath.set(d.path, d.signedUrl);
      });
    }
  }

  owners.forEach(({ id, list }) => {
    const urls = list.map((p) => byPath.get(p)).filter(Boolean);
    if (urls.length) photoUrls.set(id, urls);
  });
}

// بيتحول لـfalse لو view الأصوات مش موجود (يعني ملف SQL لسه مااتنفذش).
let votesSchemaReady = true;

// رسالة مفهومة بدل «حصل خطأ» لما التصويت يفشل.
function voteErrorMessage(error) {
  const code = String(error?.code || "");
  const msg = String(error?.message || "").toLowerCase();
  if (code === "PGRST301" || code === "401" || msg.includes("jwt") || msg.includes("expired"))
    return "انتهت صلاحية الجلسة. سجّل الدخول تاني وجرّب.";
  if (!votesSchemaReady || code === "42P01" || code === "PGRST205" || msg.includes("does not exist") || msg.includes("schema cache"))
    return "التصويت محتاج تشغيل ملف migration-v8-features.sql (نسخة v8.1) في Supabase.";
  if (code === "42501" || msg.includes("row-level security") || msg.includes("permission denied"))
    return "مش مسموح بالتصويت على البلاغ ده دلوقتي. حدّث الصفحة وجرّب تاني.";
  if (code === "23503") return "البلاغ ده مش موجود دلوقتي. حدّث الصفحة.";
  return "تعذر تحديث «أنا كمان» دلوقتي. جرّب تاني بعد لحظة.";
}

// رسالة حالة التصويت جوه نافذة التفاصيل (التوست بيتغطى بالنافذة).
function setVoteMessage(text, isError) {
  const node = $("#detailVoteMessage");
  if (!node) return;
  node.textContent = text || "";
  node.classList.toggle("is-error", Boolean(isError));
}

// أعداد «أنا كمان» للجميع، وتصويتات المستخدم الحالي لنفسه فقط.
async function loadVoteData() {
  if (!client) return;
  voteCounts = new Map();
  const { data, error } = await client.from("public_report_votes").select("report_id,votes");
  votesSchemaReady = !error;
  if (error) console.warn("NOQTA vote counts unavailable:", error.message);
  (data || []).forEach((row) => voteCounts.set(row.report_id, row.votes));
  myVotes = new Set();
  if (currentUser) {
    const { data: mine } = await client.from("votes").select("report_id").eq("user_id", currentUser.id);
    (mine || []).forEach((row) => myVotes.add(row.report_id));
  }
}

function updateCardVote(reportId) {
  document.querySelectorAll(`[data-vote-count="${reportId}"]`).forEach((el) => {
    el.textContent = voteCounts.get(reportId) || 0;
  });
}

function updateVoteButton(reportId) {
  const btn = $("#detailVoteBtn");
  btn.setAttribute("aria-pressed", String(myVotes.has(reportId)));
  $("#detailVoteCount").textContent = voteCounts.get(reportId) || 0;
}

// يسجل «أنا كمان» أو يشيلها. محتاج تسجيل دخول، وكل مستخدم مرة واحدة.
async function toggleVote(reportId) {
  if (!currentUser) {
    closeModal("#reportDetailModal");
    openAuth();
    toast("سجّل الدخول الأول عشان تقول «أنا كمان».");
    return;
  }
  const btn = $("#detailVoteBtn");
  btn.disabled = true;
  try {
    if (myVotes.has(reportId)) {
      const { error } = await client.from("votes").delete().eq("report_id", reportId).eq("user_id", currentUser.id);
      if (error) throw error;
      myVotes.delete(reportId);
      voteCounts.set(reportId, Math.max(0, (voteCounts.get(reportId) || 1) - 1));
    } else {
      const { error } = await client.from("votes").insert({ report_id: reportId, user_id: currentUser.id });
      if (error && error.code !== "23505") throw error;
      myVotes.add(reportId);
      voteCounts.set(reportId, (voteCounts.get(reportId) || 0) + 1);
    }
    updateVoteButton(reportId);
    updateCardVote(reportId);
    setVoteMessage(
      myVotes.has(reportId) ? "تم تسجيل «أنا كمان»." : "تم إلغاء «أنا كمان».",
      false,
    );
    if (!votesSchemaReady)
      setVoteMessage(
        "تم تسجيل «أنا كمان»، بس العدّاد محتاج تشغيل ملف migration-v8-features.sql.",
        true,
      );
  } catch (e) {
    console.error("NOQTA vote failed:", e);
    const text = voteErrorMessage(e);
    setVoteMessage(text, true);
    toast(text);
  } finally {
    btn.disabled = false;
  }
}

// يفتح نافذة تفاصيل البلاغ: الصورة والوصف ومسار الحالة.
// التطبيق الأصلي بيقارن نسخته بنسخة الموقع: لو المطلوب أحدث بيظهر شريط تحديث.
async function checkForUpdate() {
  if (!isNativeApp()) return;
  try {
    const res = await fetch(`https://azmyehab21.github.io/NOQTA/version.json?cb=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    const info = await res.json();
    let installed = APP_VERSION;
    try {
      const info2 = await window.Capacitor?.Plugins?.App?.getInfo?.();
      if (info2 && info2.version) installed = info2.version;
    } catch (e) {
      // لو مقدرناش نقرا نسخة التطبيق، بنستخدم رقم نسخة الويب.
    }
    // المقارنة بين أرقام النسخة (1.2.3) مش أرقام البيلد، عشان الشريط يختفي أول ما النسخة تبقى مساوية.
    const parts = (v) => String(v || "0").split(".").map((n) => parseInt(n, 10) || 0);
    const current = parts(installed);
    const needed = parts(info.native_min);
    const older = [0, 1, 2].some((i) => (needed[i] || 0) > (current[i] || 0));
    if (!older) return;
    const bar = document.createElement("div");
    bar.className = "update-bar";
    bar.innerHTML = `<span>في نسخة أحدث من نقطة.</span><a href="${escapeHTML(info.apk_url || "#")}" target="_blank" rel="noopener">تنزيل التحديث</a>`;
    document.body.appendChild(bar);
  } catch (e) {
    // من غير نت أو الملف مش موجود: نتجاهل بهدوء.
  }
}

// لو الصفحة اتفتحت من لينك مشاركة (?report=... أو #report-...) نفتح البلاغ نفسه.
function openReportFromLink() {
  const params = new URLSearchParams(location.search);
  const fromQuery = params.get("report");
  const fromHash = (location.hash.match(/^#report-([0-9a-fA-F-]{8,})/) || [])[1];
  const reportId = fromQuery || fromHash;
  if (!reportId) return;
  const open = () => {
    if (!allReports.some((r) => r.id === reportId)) return false;
    openReportDetail(reportId);
    return true;
  };
  if (open()) return;
  // ممكن البلاغ لسه بيتحمّل: نستنى شوية ونجرب تاني.
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (open() || tries > 8) {
      clearInterval(timer);
      if (tries > 8) toast("البلاغ ده مش موجود أو مش منشور دلوقتي.");
    }
  }, 700);
}

async function openReportDetail(reportId) {
  const report = allReports.find((r) => r.id === reportId);
  if (!report) return;
  $("#detailCategory").textContent = CATEGORY_NAMES[report.category] || "بلاغ مجتمعي";
  $("#detailReportTitle").textContent = report.title;
  $("#detailMeta").textContent = `${report.area || "الدقهلية"} · ${formatDate(report.created_at, true)} · ${statusNames[report.status] || "جديد"}`;
  $("#detailDescription").textContent = report.description || "";
  const photos = photoUrls.get(report.id) || [];
  const gallery = $("#detailPhoto");
  gallery.hidden = !photos.length;
  gallery.classList.toggle("is-multi", photos.length > 1);
  gallery.classList.toggle("is-two", photos.length === 2);
  gallery.classList.toggle("is-three", photos.length >= 3);
  gallery.innerHTML = photos
    .map(
      (url, index) =>
        `<img src="${escapeHTML(url)}" alt="صورة ${index + 1} من البلاغ: ${escapeHTML(report.title)}" loading="lazy" decoding="async">`,
    )
    .join("");
  $("#reportDetailModal").dataset.reportId = report.id;
  setVoteMessage("");
  updateVoteButton(report.id);
  showModal("#reportDetailModal");
  await loadTimeline(report.id);
}

// لينك مباشر لبلاغ واحد يفتح التفاصيل على طول.
function reportShareUrl(reportId) {
  return `${WEB_BASE}?report=${encodeURIComponent(reportId)}`;
}

// مشاركة عبر Web Share API، ولو مش مدعومة ننسخ اللينك.
async function shareLink(url, title, text) {
  try {
    if (navigator.share) {
      await navigator.share({ title, text, url });
      return "shared";
    }
  } catch (e) {
    if (e && e.name === "AbortError") return "cancelled";
  }
  try {
    await navigator.clipboard.writeText(url);
    toast("اتنسخ لينك المشاركة");
    return "copied";
  } catch (e) {
    // متصفح قديم: نعرض اللينك للمستخدم ينسخه بنفسه.
    window.prompt("انسخ اللينك ده:", url);
    return "manual";
  }
}

async function shareReport(reportId) {
  const report = allReports.find((r) => r.id === reportId);
  const title = report ? report.title : "بلاغ على نقطة";
  const text = report
    ? `${report.title} — ${report.area || "الدقهلية"} · ${statusNames[report.status] || "بلاغ"}`
    : "بلاغ على نقطة";
  await shareLink(reportShareUrl(reportId), `${title} | نقطة`, text);
}

// سجل حالة البلاغ (بدون أي بيانات عن صاحب البلاغ).
async function loadTimeline(reportId) {
  const list = $("#detailTimeline");
  list.innerHTML = '<li class="timeline-empty">جارٍ تحميل المسار…</li>';
  if (!client) return;
  const { data, error } = await client
    .from("public_report_timeline")
    .select("old_status,new_status,note,created_at")
    .eq("report_id", reportId)
    .order("created_at", { ascending: true });
  if (error || !data || !data.length) {
    list.innerHTML = '<li class="timeline-empty">لا توجد تحديثات على البلاغ لسه.</li>';
    return;
  }
  list.innerHTML = data
    .map(
      (row) =>
        `<li><b>${escapeHTML(TIMELINE_LABELS[row.new_status] || row.new_status)}</b><span>${formatDate(row.created_at, true)}</span>${
          row.note ? `<p>${escapeHTML(row.note)}</p>` : ""
        }</li>`,
    )
    .join("");
}

// يسأل قاعدة البيانات عن بلاغات قريبة وشبه متطابقة قبل الإرسال.
async function findDuplicates(latitude, longitude, category) {
  if (!client) return [];
  const { data, error } = await client.rpc("similar_reports", {
    p_latitude: latitude,
    p_longitude: longitude,
    p_category: category || null,
    p_radius_m: 500,
    p_limit: 5,
  });
  if (error) {
    if (!isMissingFunction(error)) console.warn("NOQTA duplicate check skipped:", error.message);
    return [];
  }
  return data || [];
}

function renderDuplicateWarning(rows) {
  const box = $("#duplicateBox");
  $("#duplicateList").innerHTML = rows
    .map(
      (row) =>
        `<li>${escapeHTML(row.title)} — ${escapeHTML(row.area || "الدقهلية")} · ${escapeHTML(
          TIMELINE_LABELS[row.status] || row.status,
        )} · ${row.distance_m} متر تقريباً</li>`,
    )
    .join("");
  box.classList.remove("hidden");
}

function hideDuplicateWarning() {
  $("#duplicateBox").classList.add("hidden");
  duplicateAcknowledged = false;
}

// يوضح للمستخدم مين هيشوف بياناته حسب إنه داخل بحساب ولا لأ.
function setIdentityBlocks() {
  $("#reporterSignedIn").hidden = !currentUser;
  $("#reporterAnonymous").hidden = Boolean(currentUser);
  $("#reportPhone").required = !currentUser;
}

/* ------------------------- التنبيهات (الجرس) ------------------------- */

function setBellBadge(count) {
  ["#bellCount", "#mobileBellCount"].forEach((selector) => {
    const el = $(selector);
    if (!el) return;
    el.textContent = count > 9 ? "+9" : String(count);
    el.classList.toggle("hidden", count === 0);
  });
  ["#bellBtn", "#mobileBellBtn"].forEach((selector) => {
    const el = $(selector);
    if (el) el.classList.toggle("hidden", !currentUser);
  });
}

function renderNotifications() {
  const list = $("#bellList");
  if (!notifications.length) {
    list.innerHTML = '<li class="bell-empty">لا توجد تنبيهات جديدة.</li>';
    setBellBadge(0);
    return;
  }
  list.innerHTML = notifications
    .map(
      (n) =>
        `<li class="bell-item ${n.read_at ? "" : "is-unread"}"><b>${escapeHTML(n.title)}</b><p>${escapeHTML(n.body)}</p><small>${formatDate(
          n.created_at,
          true,
        )}</small></li>`,
    )
    .join("");
  setBellBadge(notifications.filter((n) => !n.read_at).length);
}

// تنبيهات صاحب البلاغ فقط (RLS على جدول notifications).
async function loadNotifications() {
  if (!client || !currentUser) {
    notifications = [];
    renderNotifications();
    return;
  }
  const { data } = await client
    .from("notifications")
    .select("id,title,body,report_id,read_at,created_at")
    .order("created_at", { ascending: false })
    .limit(20);
  notifications = data || [];
  renderNotifications();
}

async function markNotificationsRead() {
  if (!client || !currentUser) return;
  const unread = notifications.filter((n) => !n.read_at).map((n) => n.id);
  if (!unread.length) return;
  const { error } = await client.from("notifications").update({ read_at: new Date().toISOString() }).in("id", unread);
  if (error) return;
  notifications = notifications.map((n) => (n.read_at ? n : { ...n, read_at: new Date().toISOString() }));
  renderNotifications();
}

function toggleBell(open) {
  const panel = $("#bellPanel");
  const show = open ?? panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !show);
  $("#bellBtn").setAttribute("aria-expanded", String(show));
  if (show) markNotificationsRead();
}

// تنبيهات مباشرة: أي صف جديد للمستخدم الحالي يحدّث الجرس فوراً.
function subscribeNotifications() {
  if (!client || !currentUser) return;
  if (notificationsChannel) client.removeChannel(notificationsChannel);
  notificationsChannel = client
    .channel("noqta-notifications")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${currentUser.id}` },
      () => loadNotifications(),
    )
    .subscribe();
}

/* --------------------------- تثبيت التطبيق --------------------------- */

function showInstallButtons(show) {
  ["#installBtn", "#installBtn2", "#mobileInstallBtn"].forEach((selector) => {
    const el = $(selector);
    if (el) el.classList.toggle("hidden", !show);
  });
}

// زر «ثبّت التطبيق»: يظهر لما المتصفح يسمح بالتثبيت، وعلى iOS بنشرح الخطوات.
function initInstall() {
  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (isStandalone) return;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installEvent = event;
    showInstallButtons(true);
  });
  window.addEventListener("appinstalled", () => {
    installEvent = null;
    showInstallButtons(false);
    toast("تم تثبيت نقطة على جهازك.");
  });
  if (isIos) showInstallButtons(true);
  const run = async () => {
    if (installEvent) {
      installEvent.prompt();
      const choice = await installEvent.userChoice.catch(() => null);
      if (choice && choice.outcome === "accepted") showInstallButtons(false);
      installEvent = null;
      return;
    }
    toast(isIos ? "اضغط زر المشاركة في سفاري ثم «إضافة إلى الشاشة الرئيسية»." : "التثبيت مش متاح من المتصفح ده دلوقتي.");
  };
  $("#installBtn")?.addEventListener("click", run);
  $("#installBtn2")?.addEventListener("click", run);
  $("#mobileInstallBtn")?.addEventListener("click", run);
}

// يصغّر الصورة قبل الرفع (أقصى ضلع 1280 بكسل) عشان الكروت تحمّل أسرع.
async function downscaleImage(file, maxSide = 1280) {
  if (!file || !file.type.startsWith("image/")) return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  if (scale === 1) return file;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const type = file.type === "image/png" ? "image/png" : "image/jpeg";
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.85));
  if (!blob || blob.size >= file.size) return file;
  return new File([blob], file.name, { type });
}

async function boot() {
  initTheme();
  initContact();
  guestMode = readGuestFlag();
  $("#year").textContent = new Date().getFullYear();
  initEvents();
  initRipple();
  initOffline();
  initMap();
  const redirectError = takeAuthRedirectError();
  let recoveryInUrl = /(^|[#&])type=recovery/.test(location.hash);
  try {
    if (sessionStorage.getItem("noqta-recovery")) {
      recoveryInUrl = true;
      sessionStorage.removeItem("noqta-recovery");
    }
  } catch (e) {
    // التخزين مقفول: نكمل بالهاش بس.
  }
  if (!client) {
    await loadReports();
    document.body.classList.remove("booting");
    hideGate();
    return;
  }
  await refreshSession();
  if (recoveryInUrl) {
    recoveryPending = true;
    showGate("login");
    setGatePanel("newpass");
  } else if (!currentUser && !guestMode) {
    showGate("signup");
  }
  document.body.classList.remove("booting");
  const flash = takeFlash();
  if (flash && currentUser && !redirectError)
    toast(flash === "google" ? "تم تسجيل الدخول بجوجل بنجاح" : "تم تأكيد الإيميل وتسجيل الدخول بنجاح");
  if (redirectError) {
    openAuth();
    setMessage($("#authMessage"), explainAuthError(redirectError), true);
  }
  await loadReports();
  subscribeRealtime();
  openReportFromLink();
  checkForUpdate();
  client.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") {
      recoveryPending = true;
      showGate("login");
      setGatePanel("newpass");
      setMessage($("#newPassMessage"), "اكتب كلمة المرور الجديدة لحسابك.");
      return;
    }
    queueMicrotask(() => refreshSession());
  });
}
if ("serviceWorker" in navigator && location.protocol !== "file:" && !isNativeApp()) {
  navigator.serviceWorker
    .register("./service-worker.js")
    .catch((err) => console.warn("SW registration failed", err));
}
boot();
