import {
  CATEGORY_NAMES,
  createSupabaseClient,
  escapeHTML,
  formatDate,
  isMissingFunction,
  showToast,
} from "./shared.js";

const $ = (s) => document.querySelector(s);
const client = createSupabaseClient();

const statuses = {
  pending: ["قيد المراجعة", ""],
  needs_info: ["مطلوب معلومات إضافية", "info"],
  published: ["منشور", "ok"],
  in_progress: ["قيد المتابعة", "info"],
  resolved: ["تم الحل", "ok"],
  rejected: ["مرفوض", "bad"],
  duplicate: ["مكرر", "bad"],
};
function toast(message) {
  showToast($("#toast"), message);
}
function setMsg(m, err = false) {
  const el = $("#profileMessage");
  el.textContent = m;
  el.classList.toggle("is-error", err);
}

const saved = localStorage.getItem("noqta-theme");
if (saved) document.documentElement.dataset.theme = saved;
$("#themeToggle").addEventListener("click", () => {
  const n = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = n;
  localStorage.setItem("noqta-theme", n);
});

let user = null,
  profile = null,
  phoneSupported = true;

function renderAvatar(name, url) {
  const box = $("#profileAvatar");
  box.textContent = "";
  if (url && /^https:\/\//i.test(url)) {
    const img = document.createElement("img");
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.src = url;
    img.onerror = () => {
      box.textContent = (name || "؟").trim().charAt(0) || "؟";
    };
    box.appendChild(img);
  } else box.textContent = (name || "؟").trim().charAt(0) || "؟";
}

async function loadProfile() {
  const meta = user.user_metadata || {};
  let res = await client
    .from("profiles")
    .select("display_name,avatar_url,phone,role")
    .eq("id", user.id)
    .maybeSingle();
  if (res.error) {
    // phone column not created yet (migration-profile-phone.sql not run)
    phoneSupported = false;
    res = await client.from("profiles").select("display_name,avatar_url,role").eq("id", user.id).maybeSingle();
    $("#profilePhoneInput").disabled = true;
    $("#profilePhoneHint").textContent = "خانة التليفون لسه مش مفعّلة. شغّل ملف SQL الخاص بها من Supabase.";
  }
  profile = res.data || {};
  // مدخل الإدارة بيظهر للأدمن/المشرف بس
  const staff = ["admin", "moderator"].includes(profile.role);
  $("#adminEntry")?.classList.toggle("hidden", !staff);
  $("#profilePhoneInput").value = profile.phone || "";
  const name = profile.display_name || meta.full_name || meta.name || (user.email || "").split("@")[0];
  const avatar = profile.avatar_url || meta.avatar_url || meta.picture || "";
  $("#profileName").textContent = name;
  $("#profileNameInput").value = name;
  $("#profileEmail").textContent = user.email || "";
  $("#profileJoined").textContent = user.created_at ? formatDate(user.created_at) : "—";
  renderAvatar(name, avatar);
}

async function loadMyReports() {
  const box = $("#myReports");
  // Never select latitude/longitude here: those columns are not readable from the table.
  const { data, error } = await client
    .from("reports")
    .select("id,title,category,status,area,created_at,moderation_note")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    console.error(error);
    box.innerHTML = '<div class="empty-state">تعذر تحميل بلاغاتك الآن. حاول مرة تانية.</div>';
    return;
  }
  const countEl = $("#profileReportCount");
  if (countEl) countEl.textContent = Number(data.length).toLocaleString("ar-EG-u-nu-latn");
  if (!data.length) {
    box.innerHTML = '<div class="empty-state">لسه ما بعتّش أي بلاغ.</div>';
    return;
  }
  box.innerHTML = data
    .map((r) => {
      const [label, cls] = statuses[r.status] || [r.status, ""];
      const note = r.moderation_note
        ? `<div class="note">ملاحظة الإدارة: ${escapeHTML(r.moderation_note)}</div>`
        : "";
      return `<article class="my-report"><div class="my-report-top"><b>${escapeHTML(r.title)}</b><span class="pill ${cls}">${escapeHTML(label)}</span></div><small>${escapeHTML(CATEGORY_NAMES[r.category] || r.category)} · ${escapeHTML(r.area || "")} · ${formatDate(r.created_at)}</small>${note}</article>`;
    })
    .join("");
}

$("#profileForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#profileNameInput").value.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 60) {
    setMsg("الاسم لازم يكون من 2 إلى 60 حرف.", true);
    return;
  }
  let phone = null;
  if (phoneSupported) {
    const rawPhone = $("#profilePhoneInput")
      .value.trim()
      .replace(/[\s-]+/g, "");
    if (rawPhone && !/^\+?[0-9]{7,15}$/.test(rawPhone)) {
      setMsg("رقم التليفون غير صحيح. اكتب أرقام بس (ويمكن + في الأول).", true);
      return;
    }
    phone = rawPhone;
  }
  const btn = $("#profileSave");
  btn.disabled = true;
  setMsg("جارٍ الحفظ…");
  // update_my_profile only changes display_name/phone/avatar of the caller's own row, never role.
  let { error } = await client.rpc("update_my_profile", {
    p_display_name: name,
    p_phone: phone,
    p_avatar_url: null,
  });
  if (isMissingFunction(error)) {
    // function not installed yet: fall back to a direct update (works for normal users only)
    const patch = { display_name: name };
    if (phoneSupported) patch.phone = phone || null;
    const r = await client.from("profiles").update(patch).eq("id", user.id).select("display_name");
    error = r.error || (!r.data || !r.data.length ? { message: "no row updated" } : null);
  }
  btn.disabled = false;
  if (error) {
    console.error(error);
    setMsg(
      error.code === "22023" && error.message ? error.message : "تعذر حفظ البيانات. حاول تاني بعد شوية.",
      true,
    );
    return;
  }
  setMsg("تم حفظ بياناتك.");
  toast("تم حفظ بياناتك");
  $("#profileName").textContent = name;
  if (!$("#profileAvatar img")) $("#profileAvatar").textContent = name.charAt(0);
});

$("#profileSignOut").addEventListener("click", async () => {
  await client.auth.signOut();
  location.href = "../index.html";
});

(async function boot() {
  if (!client) {
    $("#profileSignedOut").hidden = false;
    return;
  }
  const { data } = await client.auth.getSession();
  user = data.session?.user || null;
  if (!user) {
    $("#profileSignedOut").hidden = false;
    return;
  }
  $("#profileSignedIn").hidden = false;
  await Promise.all([loadProfile(), loadMyReports()]);
})();
