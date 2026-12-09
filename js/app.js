import { DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM, PUBLIC_IMAGE_BUCKET, MAX_IMAGE_BYTES } from "./config.js";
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
    grid.innerHTML = '<div class="empty-state">لا توجد بلاغات منشورة تطابق عوامل التصفية حالياً.</div>';
    return;
  }
  grid.innerHTML = reports
    .slice(0, 9)
    .map((r) => {
      const photo = photoUrls.get(r.id);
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
  $("#statTotal").textContent = reports.length.toLocaleString("ar-EG");
  $("#statResolved").textContent = reports
    .filter((r) => r.status === "resolved")
    .length.toLocaleString("ar-EG");
  $("#statActive").textContent = reports
    .filter((r) => ["published", "in_progress"].includes(r.status))
    .length.toLocaleString("ar-EG");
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
    .select("id,title,description,category,status,latitude,longitude,area,created_at")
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
  document
    .querySelectorAll("#loginBtn, #mobileLoginBtn")
    .forEach((b) => (b.textContent = currentUser ? "حسابي" : "تسجيل الدخول"));
  setIdentityBlocks();
  if (currentUser) {
    await loadNotifications();
    subscribeNotifications();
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
  const { error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: "select_account" } },
  });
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
function openAuth() {
  if (!requireClient()) return;
  authMode = "login";
  $("#authTitle").textContent = "تسجيل الدخول";
  $("#authSubmit").textContent = "دخول";
  $("#switchAuth").textContent = "ليس لديك حساب؟ أنشئ حساباً";
  $("#authMessage").textContent = "";
  $("#authMessage").classList.remove("is-error");
  $("#authNameWrap")?.classList.add("hidden");
  const googleBtn = $("#googleAuthBtn");
  if (googleBtn) googleBtn.disabled = false;
  showModal("#authModal");
}
// تسجيل الدخول أو إنشاء حساب بالإيميل.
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
  if (authMode === "signup" && displayName.length < 2) {
    setMessage(message, "اكتب اسمك (حرفين على الأقل) عشان يظهر جنب بلاغاتك.", true);
    return;
  }
  const btn = $("#authSubmit");
  btn.disabled = true;
  try {
    let result;
    if (authMode === "login") {
      result = await client.auth.signInWithPassword({ email, password });
    } else {
      result = await client.auth.signUp({
        email,
        password,
        options: {
          data: { display_name: displayName },
          emailRedirectTo: location.origin + location.pathname,
        },
      });
      const identities = result.data?.user?.identities;
      if (!result.error && Array.isArray(identities) && identities.length === 0)
        throw new Error("email already registered");
    }
    if (result.error) throw result.error;
    if (authMode === "signup" && !result.data.session) {
      setFlash("signup");
      setMessage(
        message,
        "تم إنشاء حسابك بنجاح. افتح بريدك واضغط على لينك التأكيد أولاً، وبعدها ارجع سجّل الدخول.",
      );
      toast("تم إنشاء الحساب. أكّد الإيميل من بريدك قبل تسجيل الدخول.");
    } else {
      currentUser = result.data.user;
      closeModal("#authModal");
      toast("تم تسجيل الدخول بنجاح");
      takeFlash();
      await refreshSession();
    }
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
    const file = $("#reportImage").files[0];
    const storagePath = file ? await uploadImage(file) : null;
    if (currentUser) {
      const { error } = await client.from("reports").insert({
        user_id: currentUser.id,
        storage_path: storagePath,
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
    setMessage(message, "تم استلام البلاغ وإرساله للمراجعة.");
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
// قائمة الموبايل: تفتح بالزر، وتتقفل بالضغط على لينك أو Esc أو الضغط بره القائمة.
function initMobileNav() {
  const nav = $("#mobileNav"),
    btn = $("#mobileMenuBtn");
  const setOpen = (open) => {
    nav.classList.toggle("hidden", !open);
    btn.setAttribute("aria-expanded", String(open));
    btn.setAttribute("aria-label", open ? "إغلاق القائمة" : "فتح القائمة");
  };
  btn.addEventListener("click", () => setOpen(nav.classList.contains("hidden")));
  nav.querySelectorAll("a, button").forEach((el) => el.addEventListener("click", () => setOpen(false)));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setOpen(false);
  });
  document.addEventListener("click", (e) => {
    if (!nav.classList.contains("hidden") && !nav.contains(e.target) && !btn.contains(e.target))
      setOpen(false);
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
  $("#authSubmit").addEventListener("click", handleAuth);
  $("#googleAuthBtn")?.addEventListener("click", signInWithGoogle);
  $("#switchAuth").addEventListener("click", () => {
    authMode = authMode === "login" ? "signup" : "login";
    const isSignup = authMode === "signup";
    $("#authTitle").textContent = isSignup ? "إنشاء حساب" : "تسجيل الدخول";
    $("#authSubmit").textContent = isSignup ? "إنشاء الحساب" : "دخول";
    $("#switchAuth").textContent = isSignup ? "لديك حساب بالفعل؟ سجّل الدخول" : "ليس لديك حساب؟ أنشئ حساباً";
    $("#authNameWrap")?.classList.toggle("hidden", !isSignup);
    $("#authMessage").textContent = "";
  });
  $("#reportForm").addEventListener("submit", submitReport);
  $("#closeReport").addEventListener("click", () => closeModal("#reportModal"));
  $("#categoryFilter").addEventListener("change", applyFilters);
  $("#statusFilter").addEventListener("change", applyFilters);
  $("#clearFilters").addEventListener("click", () => {
    $("#categoryFilter").value = "";
    $("#statusFilter").value = "";
    applyFilters();
  });
  initMobileNav();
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
  $("#mobileBellBtn").addEventListener("click", () => {
    $("#mobileNav").classList.add("hidden");
    toggleBell(true);
  });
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
  const pending = rows.filter((r) => r.photo_path && !photoUrls.has(r.id));
  if (!pending.length) return;
  const { data, error } = await client.storage
    .from(PUBLIC_IMAGE_BUCKET)
    .createSignedUrls(pending.map((r) => r.photo_path), 3600);
  if (error || !data) return;
  data.forEach((item) => {
    if (!item.signedUrl) return;
    const row = pending.find((r) => r.photo_path === item.path);
    if (row) photoUrls.set(row.id, item.signedUrl);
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
async function openReportDetail(reportId) {
  const report = allReports.find((r) => r.id === reportId);
  if (!report) return;
  $("#detailCategory").textContent = CATEGORY_NAMES[report.category] || "بلاغ مجتمعي";
  $("#detailReportTitle").textContent = report.title;
  $("#detailMeta").textContent = `${report.area || "الدقهلية"} · ${formatDate(report.created_at, true)} · ${statusNames[report.status] || "جديد"}`;
  $("#detailDescription").textContent = report.description || "";
  const photo = photoUrls.get(report.id);
  $("#detailPhoto").hidden = !photo;
  $("#detailPhoto").innerHTML = photo
    ? `<img src="${escapeHTML(photo)}" alt="صورة البلاغ: ${escapeHTML(report.title)}" loading="lazy" decoding="async">`
    : "";
  $("#reportDetailModal").dataset.reportId = report.id;
  setVoteMessage("");
  updateVoteButton(report.id);
  showModal("#reportDetailModal");
  await loadTimeline(report.id);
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
  ["#installBtn", "#mobileInstallBtn"].forEach((selector) => {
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
  $("#year").textContent = new Date().getFullYear();
  initEvents();
  initMap();
  const redirectError = takeAuthRedirectError();
  if (!client) {
    await loadReports();
    return;
  }
  await refreshSession();
  const flash = takeFlash();
  if (flash && currentUser && !redirectError)
    toast(flash === "google" ? "تم تسجيل الدخول بجوجل بنجاح" : "تم تأكيد الإيميل وتسجيل الدخول بنجاح");
  if (redirectError) {
    openAuth();
    setMessage($("#authMessage"), explainAuthError(redirectError), true);
  }
  await loadReports();
  subscribeRealtime();
  client.auth.onAuthStateChange(() => {
    queueMicrotask(() => refreshSession());
  });
}
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker
    .register("./service-worker.js")
    .catch((err) => console.warn("SW registration failed", err));
}
boot();
