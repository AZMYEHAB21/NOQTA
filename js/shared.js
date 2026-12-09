// قيم ودوال مشتركة بين الموقع ولوحة الإدارة وصفحة الحساب (مكان واحد لكل قيمة).
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

export const CATEGORY_NAMES = {
  waste: "نظافة ومخلفات",
  lighting: "إنارة",
  roads: "طرق وأرصفة",
  water: "مياه وصرف",
  accessibility: "إتاحة لذوي الإعاقة",
  parks: "حدائق ومساحات عامة",
  other: "أخرى",
};

// ينشئ عميل Supabase بمفتاح anon العام فقط. يرجع null لو الإعدادات ناقصة.
export function createSupabaseClient() {
  const configured =
    SUPABASE_URL.startsWith("https://") &&
    !SUPABASE_URL.includes("YOUR_") &&
    SUPABASE_ANON_KEY.length > 20 &&
    !SUPABASE_ANON_KEY.includes("YOUR_");
  if (!configured || !window.supabase) return null;
  return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
}

// يمنع إدخال HTML داخل النصوص اللي بتتعرض بـ innerHTML.
export function escapeHTML(value = "") {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

export function formatDate(value, withTime = false) {
  const options = withTime ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" };
  return new Intl.DateTimeFormat("ar-EG", options).format(new Date(value));
}

// يعرض رسالة قصيرة في عنصر الـtoast ويخفيها بعد ms.
export function showToast(el, message, ms = 3600) {
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => el.classList.remove("show"), ms);
}

// true لو الدالة (RPC) لسه مش متسطبة في قاعدة البيانات.
export function isMissingFunction(error) {
  return Boolean(error) && (error.code === "PGRST202" || error.code === "42883");
}
