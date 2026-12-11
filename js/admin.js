import { PUBLIC_IMAGE_BUCKET } from "./config.js";
import { CATEGORY_NAMES, createSupabaseClient, escapeHTML, formatDate, showToast } from "./shared.js";

const $ = (selector) => document.querySelector(selector);
const STATUS = {
  pending: "بانتظار المراجعة",
  needs_info: "يحتاج معلومات",
  published: "منشور",
  in_progress: "قيد المعالجة",
  resolved: "تم الحل",
  rejected: "مرفوض",
  duplicate: "مكرر",
};
const db = createSupabaseClient();

let currentUser = null;
let reports = [];
let activeReport = null;
let liveChannel = null;

function toast(message) {
  showToast($("#adminToast"), message, 3800);
}
// يعرض بوابة الدخول بدل لوحة الإدارة.
function setGate(title, description, showForm = false) {
  $("#adminApp").classList.add("hidden");
  $("#authGate").classList.remove("hidden");
  $("#gateTitle").textContent = title;
  $("#gateDescription").textContent = description;
  $("#gateForm").classList.toggle("hidden", !showForm);
}
// اسم كلاس الحالة (أي حالة غير معروفة تتعامل كـ pending).
function statusClass(status) {
  if (["published", "in_progress", "resolved", "rejected", "duplicate", "needs_info"].includes(status))
    return status;
  return "pending";
}
// يحدّث أرقام البطاقات العلوية وعداد الجانب.
function renderMetrics() {
  $("#metricTotal").textContent = reports.length.toLocaleString("ar-EG");
  $("#metricPending").textContent = reports
    .filter((r) => ["pending", "needs_info"].includes(r.status))
    .length.toLocaleString("ar-EG");
  $("#metricProgress").textContent = reports
    .filter((r) => r.status === "in_progress")
    .length.toLocaleString("ar-EG");
  $("#metricResolved").textContent = reports
    .filter((r) => r.status === "resolved")
    .length.toLocaleString("ar-EG");
  $("#pendingSideCount").textContent = reports
    .filter((r) => ["pending", "needs_info"].includes(r.status))
    .length.toLocaleString("ar-EG");
}
// يطبق البحث وفلتر الحالة والتصنيف على الجدول.
function filteredReports() {
  const q = $("#adminSearch").value.trim().toLocaleLowerCase("ar");
  const status = $("#adminStatus").value;
  const category = $("#adminCategory").value;
  const area = $("#adminArea")?.value || "all";
  const range = $("#adminDate")?.value || "all";
  const sort = $("#adminSort")?.value || "newest";
  const now = Date.now();
  const windowMs = range === "today" ? 24 * 3600 * 1000 : range === "all" ? 0 : Number(range) * 24 * 3600 * 1000;
  const rows = reports.filter((report) => {
    const haystack = [report.title, report.description, report.area, report.id]
      .join(" ")
      .toLocaleLowerCase("ar");
    const created = new Date(report.created_at).getTime();
    return (
      (!q || haystack.includes(q)) &&
      (status === "all" || report.status === status) &&
      (category === "all" || report.category === category) &&
      (area === "all" || (report.area || "الدقهلية") === area) &&
      (!windowMs || (Number.isFinite(created) && now - created <= windowMs))
    );
  });
  rows.sort((a, b) => {
    const da = new Date(a.created_at).getTime() || 0;
    const dbb = new Date(b.created_at).getTime() || 0;
    return sort === "oldest" ? da - dbb : dbb - da;
  });
  return rows;
}

// يملأ قائمة المناطق من البلاغات المحمّلة (بدون تكرار).
function populateAreaFilter() {
  const select = $("#adminArea");
  if (!select) return;
  const current = select.value;
  const areas = [...new Set(reports.map((r) => (r.area || "الدقهلية").trim()).filter(Boolean))].sort((x, y) =>
    x.localeCompare(y, "ar"),
  );
  select.innerHTML =
    '<option value="all">كل المناطق</option>' +
    areas.map((a) => `<option value="${escapeHTML(a)}">${escapeHTML(a)}</option>`).join("");
  select.value = areas.includes(current) ? current : "all";
}

function resetAdminFilters() {
  ["#adminSearch", "#adminStatus", "#adminCategory", "#adminArea", "#adminDate", "#adminSort"].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.value = sel === "#adminSearch" ? "" : sel === "#adminSort" ? "newest" : "all";
  });
  renderRows();
}
function renderRows() {
  const body = $("#adminReportsBody");
  const rows = filteredReports();
  $("#resultsCount").textContent = `${rows.length.toLocaleString("ar-EG")} بلاغ`;
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="6" class="table-empty">لا توجد بلاغات تطابق عوامل البحث.</td></tr>';
    return;
  }
  body.innerHTML = rows
    .map(
      (r) => `
    <tr>
      <td><div class="report-cell"><div class="report-thumb">⌖</div><div><b>${escapeHTML(r.title)}</b><small>#${escapeHTML(r.id.slice(0, 8))}</small></div></div></td>
      <td>${escapeHTML(CATEGORY_NAMES[r.category] || "أخرى")}</td>
      <td>${escapeHTML(r.area || "الدقهلية")}</td>
      <td>${escapeHTML(formatDate(r.created_at, true))}</td>
      <td><span class="admin-status ${statusClass(r.status)}">${escapeHTML(STATUS[r.status] || r.status)}</span></td>
      <td><button class="table-action" data-open-report="${escapeHTML(r.id)}">مراجعة التفاصيل</button></td>
    </tr>`,
    )
    .join("");
}
// أعمدة أفقية بسيطة للإحصائيات (تتناسب مع أكبر قيمة).
function barRows(entries) {
  const max = Math.max(1, ...entries.map((e) => e[1]));
  return (
    entries
      .map(
        ([label, n]) =>
          `<div class="bar-row"><span>${escapeHTML(label)}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.round((n / max) * 100)}%"></div></div><b>${n.toLocaleString("ar-EG")}</b></div>`,
      )
      .join("") || '<div class="table-empty">لا توجد بيانات بعد.</div>'
  );
}
// يبني شاشة النظرة العامة: حالات، تصنيفات، آخر 7 أيام، ومؤشرات.
function renderOverview() {
  const byStatus = Object.entries(STATUS).map(([key, label]) => [
    label,
    reports.filter((r) => r.status === key).length,
  ]);
  $("#ovStatusBars").innerHTML = barRows(byStatus);
  const byCat = Object.entries(CATEGORY_NAMES)
    .map(([key, label]) => [
      label,
      reports.filter((r) => (CATEGORY_NAMES[r.category] ? r.category : "other") === key).length,
    ])
    .filter((e) => e[1] > 0)
    .sort((a, b) => b[1] - a[1]);
  $("#ovCategoryBars").innerHTML = barRows(byCat);
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    days.push(d);
  }
  const counts = days.map(
    (d) =>
      reports.filter((r) => {
        const t = new Date(r.created_at);
        return t >= d && t < new Date(d.getTime() + 86400000);
      }).length,
  );
  const max = Math.max(1, ...counts);
  $("#ovWeek").innerHTML = days
    .map(
      (d, i) =>
        `<div class="week-col"><b>${counts[i].toLocaleString("ar-EG")}</b><i style="height:${Math.round((counts[i] / max) * 100)}px"></i><span>${new Intl.DateTimeFormat("ar-EG", { weekday: "short" }).format(d)}</span></div>`,
    )
    .join("");
  $("#ovWeekTotal").textContent = `${counts.reduce((a, b) => a + b, 0).toLocaleString("ar-EG")} بلاغ`;
  const pending = reports.filter((r) => ["pending", "needs_info"].includes(r.status));
  const resolved = reports.filter((r) => r.status === "resolved").length;
  $("#ovResolveRate").textContent = reports.length
    ? `${Math.round((resolved / reports.length) * 100).toLocaleString("ar-EG")}٪`
    : "—";
  $("#ovPendingCount").textContent = pending.length.toLocaleString("ar-EG");
  const oldest = pending.map((r) => new Date(r.created_at)).sort((a, b) => a - b)[0];
  $("#ovOldestPending").textContent = oldest ? formatDate(oldest, true) : "لا يوجد";
  const latest = reports.slice(0, 6);
  $("#ovLatest").innerHTML = latest.length
    ? latest
        .map(
          (r) =>
            `<div class="latest-item"><div><b>${escapeHTML(r.title)}</b><small>${escapeHTML(CATEGORY_NAMES[r.category] || "أخرى")} · ${escapeHTML(r.area || "الدقهلية")} · ${escapeHTML(formatDate(r.created_at, true))}</small></div><div><span class="admin-status ${statusClass(r.status)}">${escapeHTML(STATUS[r.status] || r.status)}</span> <button class="table-action" data-open-report="${escapeHTML(r.id)}">مراجعة</button></div></div>`,
        )
        .join("")
    : '<div class="table-empty">لا توجد بلاغات بعد.</div>';
}
// ===== v8: تحليلات، تنبيهات الإدارة، تصدير CSV =====
// آخر 8 أسابيع + متوسط زمن الحل + توزيع المناطق.
function renderAnalytics() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const end = new Date(today.getTime() - i * 7 * 86400000 + 86400000);
    weeks.push({ start: new Date(end.getTime() - 7 * 86400000), end });
  }
  const counts = weeks.map(
    (w) =>
      reports.filter((r) => {
        const t = new Date(r.created_at);
        return t >= w.start && t < w.end;
      }).length,
  );
  const max = Math.max(1, ...counts);
  const fmt = new Intl.DateTimeFormat("ar-EG", { day: "2-digit", month: "2-digit" });
  $("#ovWeeks").innerHTML = weeks
    .map(
      (w, i) =>
        `<div class="week-col"><b>${counts[i].toLocaleString("ar-EG")}</b><i style="height:${Math.round((counts[i] / max) * 100)}px"></i><span>${fmt.format(w.start)}</span></div>`,
    )
    .join("");
  const resolved = reports.filter((r) => r.status === "resolved" && r.moderated_at);
  if (!resolved.length) {
    $("#ovAvgResolve").textContent = "—";
    $("#ovAvgResolveNote").textContent = "مفيش بلاغات اتقفلت كـ«تم الحل» لحد الآن.";
  } else {
    const avg =
      resolved.reduce(
        (sum, r) => sum + Math.max(0, new Date(r.moderated_at) - new Date(r.created_at)),
        0,
      ) / resolved.length;
    const days = avg / 86400000;
    const ar = (n) => n.toLocaleString("ar-EG", { maximumFractionDigits: 1 });
    $("#ovAvgResolve").textContent =
      days >= 1 ? `${ar(days)} يوم` : `${ar(Math.max(1, Math.round(avg / 3600000)))} ساعة`;
    $("#ovAvgResolveNote").textContent = `متوسط على ${resolved.length.toLocaleString("ar-EG")} بلاغ محلول (من الإرسال لحد تأكيد الحل).`;
  }
  const areas = {};
  reports.forEach((r) => {
    const name = (r.area || "الدقهلية").trim() || "الدقهلية";
    areas[name] = (areas[name] || 0) + 1;
  });
  $("#ovAreaBars").innerHTML = barRows(
    Object.entries(areas)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6),
  );
}
// تنبيهات الإدارة: جرس بعدد البلاغات الجديدة، مع تعليم كمقروء.
let staffNotifications = [];
let staffChannel = null;
function renderStaffBell() {
  const unread = staffNotifications.filter((n) => !n.read_at).length;
  const badge = $("#adminBellCount");
  badge.textContent = unread > 99 ? "99+" : unread.toLocaleString("ar-EG");
  badge.classList.toggle("hidden", unread === 0);
  $("#adminBellBtn").setAttribute(
    "aria-label",
    unread ? `تنبيهات الإدارة، ${unread} غير مقروء` : "تنبيهات الإدارة",
  );
  $("#adminBellList").innerHTML = staffNotifications.length
    ? staffNotifications
        .map(
          (n) =>
            `<li class="bell-item${n.read_at ? "" : " is-unread"}"><b>${escapeHTML(n.title)}</b><p>${escapeHTML(n.body)}</p><small>${escapeHTML(formatDate(n.created_at, true))}</small>${n.report_id ? `<button class="table-action" data-open-report="${escapeHTML(n.report_id)}">فتح البلاغ</button>` : ""}</li>`,
        )
        .join("")
    : '<li class="bell-empty">لا توجد تنبيهات جديدة.</li>';
}
async function loadStaffNotifications() {
  if (!db || !currentUser) return;
  const { data, error } = await db
    .from("notifications")
    .select("id,report_id,title,body,read_at,created_at")
    .eq("user_id", currentUser.id)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) {
    console.error("Staff notifications query failed:", error);
    return;
  }
  staffNotifications = data || [];
  renderStaffBell();
}
async function markStaffNotificationsRead() {
  if (!db || !currentUser) return;
  const unread = staffNotifications.filter((n) => !n.read_at).map((n) => n.id);
  if (!unread.length) return;
  const stamp = new Date().toISOString();
  const { error } = await db.from("notifications").update({ read_at: stamp }).in("id", unread);
  if (error) {
    console.error("Mark notifications read failed:", error);
    toast("تعذر تعليم التنبيهات كمقروءة.");
    return;
  }
  staffNotifications = staffNotifications.map((n) =>
    unread.includes(n.id) ? { ...n, read_at: stamp } : n,
  );
  renderStaffBell();
}
function toggleStaffBell(force) {
  const panel = $("#adminBellPanel");
  const open = typeof force === "boolean" ? force : panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !open);
  $("#adminBellBtn").setAttribute("aria-expanded", open ? "true" : "false");
  if (open) loadStaffNotifications();
}
function subscribeStaffNotifications() {
  if (!db || !currentUser) return;
  if (staffChannel) db.removeChannel(staffChannel);
  staffChannel = db
    .channel("noqta-admin-notifications")
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "notifications",
        filter: `user_id=eq.${currentUser.id}`,
      },
      () => loadStaffNotifications(),
    )
    .subscribe();
}
// تصدير الجدول المفلتر إلى CSV بترميز UTF-8 (يفتح صح في Excel العربي).
function exportReportsCsv() {
  const rows = filteredReports();
  if (!rows.length) {
    toast("مفيش بلاغات في الفلتر الحالي.");
    return;
  }
  const head = [
    "id",
    "title",
    "category",
    "area",
    "status",
    "created_at",
    "moderated_at",
    "moderation_note",
  ];
  const cell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const lines = [head.join(",")];
  rows.forEach((r) => {
    lines.push(
      [
        r.id,
        r.title,
        CATEGORY_NAMES[r.category] || "أخرى",
        r.area || "الدقهلية",
        STATUS[r.status] || r.status,
        r.created_at,
        r.moderated_at || "",
        r.moderation_note || "",
      ]
        .map(cell)
        .join(","),
    );
  });
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `noqta-reports-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  toast(`تم تصدير ${rows.length.toLocaleString("ar-EG")} بلاغ إلى CSV.`);
}
const VIEWS = {
  overview: ["نظرة عامة", "ملخص سريع لحالة البلاغات وآخر ما وصل."],
  reports: ["إدارة البلاغات", "اعتمد البلاغات المناسبة، أو اطلب معلومات إضافية، أو ارفض المحتوى المخالف."],
  notify: ["إرسال إشعار", "اكتب الإشعار وشوف شكله على الموبايل قبل ما تبعته."],
};
// يبدّل بين شاشتي «نظرة عامة» و«إدارة البلاغات» ويحدّث الرابط (#overview / #reports).
function showView(name) {
  const view = VIEWS[name] ? name : "overview";
  $("#viewOverview").classList.toggle("hidden", view !== "overview");
  $("#viewReports").classList.toggle("hidden", view !== "reports");
  $("#viewNotify")?.classList.toggle("hidden", view !== "notify");
  if (view === "notify") loadNotifyTargets();
  document
    .querySelectorAll(".side-link[data-view-link]")
    .forEach((a) => a.classList.toggle("active", a.dataset.viewLink === view));
  $("#adminViewTitle").textContent = VIEWS[view][0];
  $("#adminViewDesc").textContent = VIEWS[view][1];
  if (location.hash.slice(1) !== view) history.replaceState(null, "", `#${view}`);
  window.scrollTo({ top: 0 });
}
function routeFromHash() {
  showView(location.hash.slice(1));
}
// يقرا البلاغات بالإحداثيات الدقيقة من view الإدارة (للموظفين فقط).
async function loadReports(showToast = false) {
  if (!db) return;
  $("#adminReportsBody").innerHTML = '<tr><td colspan="6" class="table-empty">جارٍ تحميل البلاغات…</td></tr>';
  const { data, error } = await db
    .from("admin_reports_exact")
    .select(
      "id,user_id,title,description,category,status,visibility,latitude,longitude,area,storage_path,image_url,created_at,moderation_note,moderated_at",
    )
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) {
    console.error("Admin reports query failed:", error);
    $("#adminReportsBody").innerHTML =
      '<tr><td colspan="6" class="table-empty">تعذر تحميل البلاغات. تأكد من تشغيل ملف admin-panel-migration.sql ومن صلاحيات حسابك.</td></tr>';
    toast("تعذر تحميل البلاغات من Supabase.");
    return;
  }
  reports = data || [];
  populateAreaFilter();
  renderMetrics();
  renderOverview();
  renderAnalytics();
  renderRows();
  if (showToast) toast("تم تحديث البلاغات.");
}
/* ---------------------- إرسال إشعار ---------------------- */
async function loadNotifyTargets() {
  const el = $("#notifyCount");
  if (!el || !db) return;
  const { count, error } = await db.from("device_tokens").select("id", { count: "exact", head: true });
  el.textContent = error ? "عدد الأجهزة غير متاح" : `${(count || 0).toLocaleString("ar-EG-u-nu-latn")} جهاز مفعّل الإشعارات`;
}

function updateNotifyPreview() {
  const title = $("#notifyTitle").value.trim();
  const body = $("#notifyBody").value.trim();
  $("#previewTitle").textContent = title || "عنوان الإشعار";
  $("#previewBody").textContent = body || "نص الإشعار هيظهر هنا زي ما المستخدم هيشوفه بالظبط.";
  $("#previewTitle").classList.toggle("is-placeholder", !title);
  $("#previewBody").classList.toggle("is-placeholder", !body);
}

function setNotifyMessage(text, isError = false) {
  const el = $("#notifyMessage");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("is-error", Boolean(isError));
}

async function sendBroadcast() {
  if (!db) return;
  const title = $("#notifyTitle").value.trim();
  const body = $("#notifyBody").value.trim();
  if (title.length < 3) return setNotifyMessage("اكتب عنوان الإشعار الأول.", true);
  if (body.length < 3) return setNotifyMessage("اكتب نص الإشعار.", true);
  const btn = $("#notifySend");
  btn.disabled = true;
  setNotifyMessage("جارٍ الإرسال…");
  const { data, error } = await db.rpc("broadcast_notification", { p_title: title, p_body: body });
  btn.disabled = false;
  if (error) {
    console.error("broadcast failed:", error);
    return setNotifyMessage(error.message || "تعذر إرسال الإشعار.", true);
  }
  const n = data?.sent_to ?? 0;
  setNotifyMessage(n ? `تم إرسال الإشعار إلى ${n.toLocaleString("ar-EG-u-nu-latn")} جهاز.` : "مفيش أجهزة مفعّلة الإشعارات لحد الآن.");
  if (n) {
    $("#notifyTitle").value = "";
    $("#notifyBody").value = "";
    updateNotifyPreview();
    loadNotifyTargets();
  }
}

// يتأكد إن الحساب admin أو moderator قبل ما يفتح اللوحة.
async function verifyAccess() {
  if (!db) {
    setGate(
      "اربط Supabase أولاً",
      "أضف Project URL وPublishable/Anon Key داخل js/config.js ثم أعد تحميل الصفحة.",
    );
    return false;
  }
  const { data: sessionData, error: sessionError } = await db.auth.getSession();
  if (sessionError) console.error(sessionError);
  currentUser = sessionData?.session?.user || null;
  if (!currentUser) {
    setGate("تسجيل دخول الإدارة", "استخدم حساب نقطة الذي تم منحه صلاحية admin في Supabase.", true);
    return false;
  }
  const { data: profile, error } = await db
    .from("profiles")
    .select("id,display_name,role")
    .eq("id", currentUser.id)
    .maybeSingle();
  if (error) {
    console.error("Profile role check failed:", error);
    setGate("تعذر التحقق من الصلاحيات", "شغّل ترحيل لوحة الإدارة وتأكد من سياسات profiles ثم أعد المحاولة.");
    return false;
  }
  if (!profile || !["admin", "moderator"].includes(profile.role)) {
    setGate(
      "ليس لديك تصريح دخول",
      "هذا الحساب ليس مديراً أو مشرفاً. امنح حسابك صلاحية admin من ملف SQL المرفق، ثم سجّل الخروج والدخول مرة أخرى.",
    );
    return false;
  }
  $("#authGate").classList.add("hidden");
  $("#adminApp").classList.remove("hidden");
  const displayName = profile.display_name || currentUser.email || "مدير المنصة";
  $("#adminName").textContent = displayName;
  $("#adminAvatar").textContent = displayName.trim().charAt(0).toUpperCase() || "A";
  $("#adminRole").textContent = profile.role === "admin" ? "Administrator" : "Moderator";
  return true;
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
// يقرا خطأ الدخول لو رجعنا من جوجل برسالة فشل في الرابط.
function takeRedirectError() {
  const raw = location.hash && location.hash.length > 1 ? location.hash.slice(1) : "";
  if (!raw || raw.indexOf("error") === -1) return "";
  const params = new URLSearchParams(raw);
  const description = params.get("error_description") || params.get("error") || "";
  history.replaceState(null, "", location.pathname + location.search);
  return description.replace(/\+/g, " ");
}
async function signInWithGoogleAdmin() {
  if (!db) return;
  const button = $("#gateGoogle");
  const message = $("#gateMessage");
  if (button) button.disabled = true;
  message.classList.remove("is-error");
  message.textContent = "جارٍ تحويلك إلى جوجل…";
  const { error } = await db.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: "select_account" } },
  });
  if (error) {
    console.error("NOQTA admin google sign-in failed:", error);
    message.textContent = "مش قادرين ندخلك بجوجل دلوقتي، جرّب تاني أو ادخل بالإيميل.";
    message.classList.add("is-error");
    if (button) button.disabled = false;
  }
}
async function login() {
  if (!db) return;
  const email = $("#gateEmail").value.trim();
  const password = $("#gatePassword").value;
  if (!email || !password) {
    $("#gateMessage").textContent = "أدخل البريد الإلكتروني وكلمة المرور.";
    return;
  }
  const button = $("#gateLogin");
  button.disabled = true;
  button.textContent = "جارٍ تسجيل الدخول…";
  const { error } = await db.auth.signInWithPassword({ email, password });
  button.disabled = false;
  button.textContent = "تسجيل الدخول";
  if (error) {
    console.error("NOQTA admin login failed:", error);
    $("#gateMessage").textContent = explainAuthError(error.message);
    $("#gateMessage").classList.add("is-error");
    return;
  }
  $("#gateMessage").classList.remove("is-error");
  await initializeAdmin();
}
async function signOut() {
  if (db) await db.auth.signOut();
  currentUser = null;
  if (liveChannel) await db.removeChannel(liveChannel);
  if (staffChannel) await db.removeChannel(staffChannel);
  staffNotifications = [];
  renderStaffBell();
  setGate("تسجيل دخول الإدارة", "سجّل الدخول بحساب نقطة المصرّح له بالإدارة.", true);
}
// يفتح نافذة تفاصيل البلاغ مع الصورة (رابط مؤقت) وسجل التغييرات.
async function openReport(reportId) {
  const report = reports.find((item) => item.id === reportId);
  if (!report) return;
  activeReport = report;
  $("#detailTitle").textContent = report.title;
  $("#detailMeta").innerHTML =
    `<span class="admin-status ${statusClass(report.status)}">${escapeHTML(STATUS[report.status] || report.status)}</span><span class="tag">${escapeHTML(CATEGORY_NAMES[report.category] || "أخرى")}</span>`;
  $("#detailDescription").textContent = report.description;
  $("#detailFacts").innerHTML = `
    <div class="fact-box"><small>المنطقة</small><b>${escapeHTML(report.area || "الدقهلية")}</b></div>
    <div class="fact-box"><small>تاريخ البلاغ</small><b>${escapeHTML(formatDate(report.created_at, true))}</b></div>
    <div class="fact-box"><small>معرّف البلاغ</small><b>${escapeHTML(report.id)}</b></div>
    <div class="fact-box"><small>معرّف الحساب</small><b>${escapeHTML(report.user_id || "بدون حساب")}</b></div>`;
  $("#moderationNote").value = report.moderation_note || "";
  $("#duplicateRef").value = "";
  await loadReporter(report.id);
  $("#moderationMessage").textContent = "";
  $("#detailMapLink").href =
    `https://www.openstreetmap.org/?mlat=${encodeURIComponent(report.latitude)}&mlon=${encodeURIComponent(report.longitude)}#map=18/${encodeURIComponent(report.latitude)}/${encodeURIComponent(report.longitude)}`;
  $("#detailImageWrap").classList.add("hidden");
  $("#detailImage").removeAttribute("src");
  if (report.storage_path) {
    const { data, error } = await db.storage
      .from(PUBLIC_IMAGE_BUCKET)
      .createSignedUrl(report.storage_path, 300);
    if (!error && data?.signedUrl) {
      $("#detailImage").src = data.signedUrl;
      $("#detailImageWrap").classList.remove("hidden");
    }
  }
  await loadHistory(report.id);
  $("#detailModal").showModal();
}
// بيانات المُبلّغ (اسم/إيميل/تليفون) للمشرفين فقط عن طريق دالة محمية.
async function loadReporter(reportId) {
  const box = $("#detailReporter");
  box.innerHTML = '<span class="reporter-note">جارٍ تحميل بيانات المُبلّغ…</span>';
  if (!db) return;
  const { data, error } = await db.rpc("admin_report_reporter", { p_report_id: reportId });
  if (error) {
    console.error("Reporter RPC failed:", error);
    box.innerHTML = '<span class="reporter-note">تعذر تحميل بيانات المُبلّغ.</span>';
    return;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    box.innerHTML = '<span class="reporter-note">لا توجد بيانات مُبلّغ لهذا البلاغ.</span>';
    return;
  }
  const phoneDigits = (row.phone || "").replace(/[^0-9]/g, "");
  const parts = [
    `<div class="reporter-line"><small>المُبلّغ</small><b>${escapeHTML(row.display_name || "—")}</b>${row.is_anonymous ? '<span class="tag tag-anon">بلاغ مجهول</span>' : ""}</div>`,
  ];
  if (row.email)
    parts.push(
      `<div class="reporter-line"><small>الإيميل</small><a dir="ltr" href="mailto:${escapeHTML(row.email)}">${escapeHTML(row.email)}</a></div>`,
    );
  if (row.phone)
    parts.push(
      `<div class="reporter-line"><small>الموبايل</small><a dir="ltr" href="tel:${escapeHTML(row.phone)}">${escapeHTML(row.phone)}</a><a class="btn-mini" href="https://wa.me/${escapeHTML(phoneDigits)}" target="_blank" rel="noopener">واتساب</a><a class="btn-mini" href="tel:${escapeHTML(row.phone)}">اتصال</a></div>`,
    );
  if (row.is_anonymous)
    parts.push(
      '<p class="reporter-note">الرقم غير موثّق (بدون كود تحقق) ومخفي عن الجمهور، للمتابعة والتحقق من صحة البلاغ فقط.</p>',
    );
  box.innerHTML = parts.join("");
}
// يجيب سجل تغييرات حالة البلاغ.
async function loadHistory(reportId) {
  const history = $("#detailHistory");
  history.textContent = "جارٍ تحميل سجل المراجعة…";
  const { data, error } = await db
    .from("report_updates")
    .select("old_status,new_status,note,created_at")
    .eq("report_id", reportId)
    .order("created_at", { ascending: false })
    .limit(12);
  if (error) {
    history.textContent = "لا يتوفر سجل سابق لهذا البلاغ.";
    return;
  }
  if (!data?.length) {
    history.textContent = "لا توجد تحديثات سابقة. هذا البلاغ لم تتم مراجعته بعد.";
    return;
  }
  history.innerHTML = `<b>سجل التغييرات</b><div class="history-items">${data.map((item) => `<p>• ${escapeHTML(STATUS[item.old_status] || "بداية البلاغ")} ← ${escapeHTML(STATUS[item.new_status] || item.new_status)} <small>${escapeHTML(formatDate(item.created_at, true))}</small>${item.note ? `<br>${escapeHTML(item.note)}` : ""}</p>`).join("")}</div>`;
}
// يغيّر حالة البلاغ عبر الدالة moderate_report (التحقق من الصلاحية جوه قاعدة البيانات).
async function moderateReport(nextStatus) {
  if (!activeReport || !db) return;
  let note = $("#moderationNote").value.trim();
  if (nextStatus === "duplicate") {
    const ref = $("#duplicateRef").value.trim();
    if (ref && !note) {
      note = `مكرر من البلاغ ${ref}`;
      $("#moderationNote").value = note;
    }
  }
  if (["rejected", "duplicate", "needs_info"].includes(nextStatus) && !note) {
    $("#moderationMessage").textContent = "اكتب ملاحظة توضح سبب الرفض أو التكرار أو المعلومات المطلوبة.";
    return;
  }
  const button = document.querySelector(`[data-status="${CSS.escape(nextStatus)}"]`);
  const originalText = button?.textContent || "تنفيذ";
  if (button) {
    button.disabled = true;
    button.textContent = "جارٍ الحفظ…";
  }
  $("#moderationMessage").textContent = "";
  const { error } = await db.rpc("moderate_report", {
    p_report_id: activeReport.id,
    p_new_status: nextStatus,
    p_note: note || null,
  });
  if (button) {
    button.disabled = false;
    button.textContent = originalText;
  }
  if (error) {
    console.error("Moderation RPC failed:", error);
    $("#moderationMessage").textContent = error.message || "تعذر حفظ قرار المراجعة.";
    return;
  }
  $("#detailModal").close();
  activeReport = null;
  toast(`تم تحديث حالة البلاغ: ${STATUS[nextStatus]}.`);
  await loadReports();
}
// يعيد تحميل القائمة عند أي تغيير مباشر.
function subscribeRealtime() {
  if (!db || !currentUser) return;
  if (liveChannel) db.removeChannel(liveChannel);
  liveChannel = db
    .channel("noqta-admin-reports")
    .on("postgres_changes", { event: "*", schema: "public", table: "reports" }, () => loadReports())
    .subscribe((status) => {
      const indicator = document.querySelector(".live-indicator");
      if (indicator)
        indicator.innerHTML = status === "SUBSCRIBED" ? "<i></i> اتصال مباشر" : "<i></i> إعادة الاتصال";
    });
}
function initializeTheme() {
  const saved = localStorage.getItem("noqta-theme");
  if (saved) document.documentElement.dataset.theme = saved;
  $("#adminThemeToggle").addEventListener("click", () => {
    const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("noqta-theme", theme);
  });
}
// فتح وقفل الدرج الجانبي على التابلت والموبايل.
function setNav(open) {
  $("#adminShell").classList.toggle("nav-open", open);
  const btn = $("#adminMenuBtn");
  btn.setAttribute("aria-expanded", String(open));
  btn.setAttribute("aria-label", open ? "إغلاق القائمة" : "فتح القائمة");
}
function bindNav() {
  $("#adminMenuBtn").addEventListener("click", () =>
    setNav(!$("#adminShell").classList.contains("nav-open")),
  );
  $("#adminBackdrop").addEventListener("click", () => setNav(false));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setNav(false);
  });
  document
    .querySelectorAll("#adminSidebar a")
    .forEach((a) => a.addEventListener("click", () => setNav(false)));
}
function bindEvents() {
  bindNav();
  $("#gateLogin").addEventListener("click", login);
  $("#gateGoogle").addEventListener("click", signInWithGoogleAdmin);
  $("#gatePassword").addEventListener("keydown", (event) => {
    if (event.key === "Enter") login();
  });
  $("#adminSignOut").addEventListener("click", signOut);
  $("#refreshReports").addEventListener("click", () => loadReports(true));
  $("#adminSearch").addEventListener("input", renderRows);
  $("#adminStatus").addEventListener("change", renderRows);
  $("#adminCategory").addEventListener("change", renderRows);
  $("#adminArea")?.addEventListener("change", renderRows);
  $("#adminDate")?.addEventListener("change", renderRows);
  $("#adminSort")?.addEventListener("change", renderRows);
  $("#adminResetFilters")?.addEventListener("click", resetAdminFilters);
  $("#viewOverview").addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-report]");
    if (button) openReport(button.dataset.openReport);
  });
  document.querySelectorAll("[data-view-link]").forEach((a) =>
    a.addEventListener("click", (event) => {
      event.preventDefault();
      showView(a.dataset.viewLink);
    }),
  );
  window.addEventListener("hashchange", routeFromHash);
  $("#ovGoPending").addEventListener("click", () => {
    $("#adminStatus").value = "pending";
    renderRows();
    showView("reports");
  });
  $("#adminReportsBody").addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-report]");
    if (button) openReport(button.dataset.openReport);
  });
  $("#closeDetail").addEventListener("click", () => $("#detailModal").close());
  $("#detailModal").addEventListener("click", (event) => {
    if (event.target === $("#detailModal")) $("#detailModal").close();
  });
  ["#notifyTitle", "#notifyBody"].forEach((sel) => $(sel)?.addEventListener("input", updateNotifyPreview));
  $("#notifySend")?.addEventListener("click", sendBroadcast);
  $("#exportCsv").addEventListener("click", exportReportsCsv);
  $("#printReports").addEventListener("click", () => window.print());
  $("#adminBellBtn").addEventListener("click", (event) => {
    event.stopPropagation();
    toggleStaffBell();
  });
  $("#adminBellMarkRead").addEventListener("click", markStaffNotificationsRead);
  $("#adminBellPanel").addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-report]");
    if (!button) return;
    toggleStaffBell(false);
    showView("reports");
    openReport(button.dataset.openReport);
  });
  document.addEventListener("click", (event) => {
    if (
      !$("#adminBellPanel").classList.contains("hidden") &&
      !event.target.closest("#adminBellPanel") &&
      !event.target.closest("#adminBellBtn")
    )
      toggleStaffBell(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") toggleStaffBell(false);
  });
  document
    .querySelectorAll("[data-status]")
    .forEach((button) => button.addEventListener("click", () => moderateReport(button.dataset.status)));
}
async function initializeAdmin() {
  const allowed = await verifyAccess();
  if (!allowed) return;
  routeFromHash();
  await loadReports();
  subscribeRealtime();
  await loadStaffNotifications();
  subscribeStaffNotifications();
}

initializeTheme();
bindEvents();
$("#adminYear").textContent = new Date().getFullYear();
const redirectError = takeRedirectError();
initializeAdmin().then(() => {
  if (!redirectError) return;
  const node = $("#gateMessage");
  if (!node) return;
  node.textContent = explainAuthError(redirectError);
  node.classList.add("is-error");
});
