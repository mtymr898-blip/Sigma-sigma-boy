// ===================================================================
// Cloudflare Worker — واسط امن بین داشبورد و API والکس (Wallex)
// -------------------------------------------------------------------
// • چندکاربره: هر کاربر (با شماره‌ی موبایل) فقط به حساب والکس خودش وصل می‌شود.
//   کلید API هر کاربر جداگانه با AES-GCM (کلید مشتق‌شده‌ی مخصوص همان کاربر) رمزنگاری و ذخیره می‌شود،
//   هرگز به مرورگر برنمی‌گردد و هیچ کلیدی در کد یا .env نیست.
//   توکن نشست شناسه‌ی کاربر را در خود دارد؛ سفارش‌ها، تنظیمات، موتور معاملاتی و کش هر کاربر جداست.
//   و هرگز در پاسخ، لاگ یا مرورگر ظاهر نمی‌شود.
// • مرورگر فقط با «توکن نشست» کوتاه‌مدت (امضاشده با SESSION_SECRET) کار می‌کند
//   که پس از وارد کردن رمز دسترسی (DASHBOARD_PASSCODE) صادر می‌شود.
// • فقط endpointهای فهرست‌شده در این فایل به نوبیتکس می‌رسند (allowlist).
//   endpoint برداشت وجه اصلاً وجود ندارد.
//
// ⚠ UNVERIFIED: در محیط ساخت این پروژه به مستندات والکس دسترسی نبود. endpointها و
//   نمونه‌های JSON از متن‌هایی است که کاربر از مستندات رسمی (api-docs.wallex.ir و
//   developers.wallex.ir) برای من آورد. آنچه در آن متن‌ها «نامشخص» بود با برچسب UNVERIFIED
//   مشخص شده و باید در محیط واقعی بررسی شود.
//   همه این فرض‌ها فقط در توابع normalize*/بدنه‌ی درخواست‌ها جمع شده‌اند و
//   اگر ساختار پاسخ با انتظار نخواند، خطای UNEXPECTED_RESPONSE برمی‌گردد
//   (به‌جای نمایش داده‌ی غلط یا ساختگی).
// ===================================================================

import { createTrading } from "./trading.js";
import { createAuth } from "./auth.js";
import { createRubika } from "./rubika.js";
import { seal, open as openSealed, fromB64u, deriveUserSecret, vaultAadFor, vaultSecretsFor, isStrongSecret } from "./vault.js";

const WALLEX_BASE = "https://api.wallex.ir";
const UA = "wallex-personal-dashboard/1.0";
const SESSION_TTL_SEC = 12 * 3600;
const CONFIRM_TTL_SEC = 120;

// فهرست ارزهای نمایش‌داده‌شده در بازار (فقط نام‌های فارسی نمایشی؛ قیمت‌ها همه از API می‌آیند)
const COINS = [
  { id: "btc", name: "بیت‌کوین" }, { id: "eth", name: "اتریوم" }, { id: "usdt", name: "تتر" },
  { id: "bnb", name: "بایننس کوین" }, { id: "sol", name: "سولانا" }, { id: "xrp", name: "ریپل" },
  { id: "doge", name: "دوج‌کوین" }, { id: "ada", name: "کاردانو" }, { id: "trx", name: "ترون" },
  { id: "ton", name: "تون‌کوین" },
];
const coinById = (id) => COINS.find((c) => c.id === id);
// COINS «فهرست منتخب» است: موتور تحلیل/معامله‌ی خودکار فقط روی همین‌ها کار می‌کند (ارزهای کم‌حجم برای سفارش خودکار پرریسک‌اند).
// بازار، نمودار، دفتر سفارش و ثبت سفارش دستی روی «همه‌ی جفت‌ارزهای تومانی والکس» کار می‌کنند (فهرست زنده از /v1/markets).
// نام فارسی فقط برای نمایش است؛ ارز بدون نام در این جدول با نماد انگلیسی نمایش داده می‌شود.
const EXTRA_NAMES = {
  ltc: "لایت‌کوین", dot: "پولکادات", link: "چین‌لینک", matic: "پلیگان", avax: "آوالانچ", shib: "شیبا اینو", uni: "یونی‌سواپ",
  atom: "کازماس", etc: "اتریوم کلاسیک", bch: "بیت‌کوین کش", xlm: "استلار", near: "نیر", apt: "آپتوس", arb: "آربیتروم", op: "آپتیمیزم",
  fil: "فایل‌کوین", icp: "اینترنت کامپیوتر", algo: "آلگوراند", vet: "وی‌چین", sand: "سندباکس", mana: "دیسنترالند", axs: "اکسی اینفینیتی",
  aave: "آوه", mkr: "میکر", crv: "کرو", sushi: "سوشی‌سواپ", comp: "کامپاوند", snx: "سینتتیکس", grt: "گراف", ftm: "فانتوم",
  hbar: "هدرا", egld: "الروند", xtz: "تزوس", eos: "ایاس", neo: "نئو", dash: "دش", zec: "زی‌کش", xmr: "مونرو", cake: "پنکیک‌سواپ",
  gala: "گالا", usdc: "یو‌اس‌دی‌کوین", dai: "دای", pepe: "پپه", floki: "فلوکی", ens: "ENS", ldo: "لیدو", inj: "اینجکتیو", sui: "سویی",
};
const COIN_ID_RE = /^[a-z0-9]{1,15}$/;
const coinName = (id) => (coinById(id) || {}).name || EXTRA_NAMES[id] || id.toUpperCase();
const tmnIdFromSymbol = (s) => { const m = /^([A-Z0-9]{1,15})TMN$/.exec(String(s)); return m ? m[1].toLowerCase() : null; };

class HttpError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
const unexpected = (what) => new HttpError(502, "UNEXPECTED_RESPONSE", `ساختار پاسخ نوبیتکس (${what}) با انتظار نمی‌خواند؛ لازم است با مستندات رسمی تطبیق داده شود.`);

// ---------- ابزارهای کوچک ----------
const enc = new TextEncoder();
const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
const scale = (x, f) => (Number.isFinite(x) ? x * f : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function b64u(bytes) {
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function hmacB64u(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data))));
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function decimalStr(n, maxDp = 8) {
  let s = Number(n).toFixed(maxDp);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}
function toIso(v) {
  if (!v) return null;
  const s = String(v).replace(/(\.\d{3})\d+/, "$1");
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function maskEmail(e) {
  if (!e || typeof e !== "string" || !e.includes("@")) return null;
  const [u, d] = e.split("@"); return `${u.slice(0, 2)}***@${d}`;
}
function maskPhone(p) {
  if (!p) return null;
  const d = String(p).replace(/\D/g, ""); if (d.length < 6) return null;
  return `${d.slice(0, 4)}***${d.slice(-3)}`;
}

// ---------- پاسخ‌ها و CORS ----------
function ok(data, meta, fetchedAtMs) {
  return new Response(JSON.stringify({ ok: true, data, meta: meta || null, fetchedAt: new Date(fetchedAtMs || Date.now()).toISOString() }), {
    status: 200, headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
function errorResponse(e) {
  if (e instanceof HttpError) {
    const headers = { "Content-Type": "application/json; charset=utf-8" };
    if (e.extra.retryAfter) headers["Retry-After"] = String(e.extra.retryAfter);
    const error = { code: e.code, message: e.message };
    if (e.extra.public) Object.assign(error, e.extra.public);
    return new Response(JSON.stringify({ ok: false, error }), { status: e.status, headers });
  }
  return new Response(JSON.stringify({ ok: false, error: { code: "INTERNAL", message: "خطای داخلی سرور." } }),
    { status: 500, headers: { "Content-Type": "application/json; charset=utf-8" } });
}
function withHeaders(res, extra) {
  const h = new Headers(res.headers);
  h.set("Cache-Control", "no-store"); h.set("X-Content-Type-Options", "nosniff");
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const h = { Vary: "Origin" };
  if (origin && allowed.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
    h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    h["Access-Control-Max-Age"] = "600";
  }
  return h;
}

// ---------- حافظه موقت درون‌ایزوله (برای کم‌کردن فشار روی نوبیتکس) ----------
const memoStore = new Map();
function memo(key, ttlMs, fn) {
  const now = Date.now(); const hit = memoStore.get(key);
  if (hit && hit.exp > now) return hit.p;
  const p = fn().catch((e) => { memoStore.delete(key); throw e; });
  memoStore.set(key, { exp: now + ttlMs, p });
  if (memoStore.size > 200) for (const [k, v] of memoStore) if (v.exp <= now) memoStore.delete(k);
  return p;
}
function memoClear(prefix) { for (const k of [...memoStore.keys()]) if (k.startsWith(prefix)) memoStore.delete(k); }

// ---------- Durable Object: ذخیره‌ی اتمیک (سفارش‌ها، تاریخچه پرتفو، محدودیت ورود) ----------
export class DashboardStore {
  constructor(state) { this.state = state; }
  async fetch(req) {
    const url = new URL(req.url); const s = this.state.storage;
    const body = req.method === "POST" ? await req.json() : {};
    const ns = body.uid ? `u:${body.uid}:` : ""; // هر کاربر فضای ذخیره‌ی جداگانه دارد
    const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
    switch (url.pathname) {
      case "/order/claim": {
        const k = "order:" + ns + body.id; const ex = await s.get(k);
        if (ex) return out({ claimed: false, record: ex });
        const rec = { state: "sending", at: Date.now(), order: body.order };
        await s.put(k, rec); return out({ claimed: true, record: rec });
      }
      case "/order/update": {
        const k = "order:" + ns + body.id; const ex = await s.get(k);
        if (!ex) return out({ ok: false }, 404);
        const rec = { ...ex, ...body.patch, updatedAt: Date.now() }; await s.put(k, rec); return out({ ok: true, record: rec });
      }
      case "/snap/add": {
        let arr = (await s.get("snaps:" + ns)) || []; const last = arr[arr.length - 1];
        if (last && body.t - last.t < body.minGapMs) return out({ added: false });
        arr.push({ t: body.t, v: body.v }); if (arr.length > 2500) arr = arr.slice(-2500);
        await s.put("snaps:" + ns, arr); return out({ added: true });
      }
      case "/snap/list": return out({ snaps: (await s.get("snaps:" + ns)) || [] });
      case "/rl/check": {
        const a = (await s.get("rl:" + body.key)) || []; const now = Date.now();
        const recent = a.filter((t) => now - t < body.windowMs);
        if (recent.length >= body.max) return out({ blocked: true, retryAfterSec: Math.ceil((recent[0] + body.windowMs - now) / 1000) });
        return out({ blocked: false });
      }
      case "/rl/fail": {
        const a = ((await s.get("rl:" + body.key)) || []).filter((t) => Date.now() - t < body.windowMs);
        a.push(Date.now()); await s.put("rl:" + body.key, a); return out({ ok: true });
      }
      case "/rl/clear": await s.delete("rl:" + body.key); return out({ ok: true });
      // ذخیره‌ی عمومی کلید/مقدار برای موتور معاملاتی (تنظیمات، سیگنال‌ها، معاملات، رخدادها)
      case "/kv/get": return out({ value: (await s.get("kv:" + ns + body.key)) ?? null });
      case "/kv/put": await s.put("kv:" + ns + body.key, body.value); return out({ ok: true });
      // مقایسه-و-جایگزینی اتمیک (مصرف یک‌بارمصرف کد اتصال روبیکا و ثبت chat_id): فقط اگر مقدار فعلی == expect
      case "/kv/cas": {
        const k = "kv:" + ns + body.key; const cur = (await s.get(k)) ?? null;
        if (JSON.stringify(cur) !== JSON.stringify(body.expect ?? null)) return out({ swapped: false });
        await s.put(k, body.value ?? null); return out({ swapped: true });
      }
      // فهرست اتمیک کاربرانی که کلید والکس دارند (برای موتور پس‌زمینه و نمونه‌برداری)
      case "/idx/add": { const k = "idx:" + body.name; const a = (await s.get(k)) || []; if (!a.includes(body.id)) { a.push(body.id); await s.put(k, a); } return out({ ok: true }); }
      case "/idx/remove": { const k = "idx:" + body.name; const a = ((await s.get(k)) || []).filter((x) => x !== body.id); await s.put(k, a); return out({ ok: true }); }
      case "/idx/list": return out({ ids: (await s.get("idx:" + body.name)) || [] });
      default: return out({ error: "not_found" }, 404);
    }
  }
}
async function store(env, path, body) {
  if (!env.STORE) throw new HttpError(503, "NO_STORE", "فضای ذخیره‌سازی (Durable Object) تنظیم نشده است.");
  const stub = env.STORE.get(env.STORE.idFromName("main"));
  const b = env.__uid ? { ...(body || {}), uid: env.__uid } : body; // env کاربر → همه‌ی داده‌ها در فضای همان کاربر
  const res = await stub.fetch("https://store.internal" + path, { method: b ? "POST" : "GET", body: b ? JSON.stringify(b) : undefined });
  return res.json();
}

// ---------- احراز هویت نشست ----------
function requireConfig(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32)
    throw new HttpError(503, "NOT_CONFIGURED", "Secret با نام SESSION_SECRET (حداقل ۳۲ کاراکتر) تنظیم نشده است.");
}
const uidOf = async (env, phone) => (await hmacB64u(env.SESSION_SECRET, "uid:" + phone)).slice(0, 24); // شناسه‌ی ناشناس و پایدار (شماره‌ی موبایل در داده‌ها نمی‌آید)
async function issueSession(env, phone) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(12)));
  const uid = await uidOf(env, phone);
  const sig = await hmacB64u(env.SESSION_SECRET, `s.${exp}.${nonce}.${uid}`);
  return { token: `${exp}.${nonce}.${uid}.${sig}`, expiresAt: exp * 1000 };
}
// نشست معتبر → شناسه‌ی کاربر؛ از اینجا به بعد هر چیزی فقط در محدوده‌ی همین کاربر خوانده/نوشته می‌شود
async function requireSession(request, env) {
  requireConfig(env);
  const m = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/);
  const parts = m ? m[1].split(".") : [];
  if (parts.length === 4 && /^[A-Za-z0-9_-]{16,40}$/.test(parts[2]) && Number(parts[0]) > Date.now() / 1000) {
    const want = await hmacB64u(env.SESSION_SECRET, `s.${parts[0]}.${parts[1]}.${parts[2]}`);
    if (safeEqual(want, parts[3])) return parts[2];
  }
  throw new HttpError(401, "SESSION_INVALID", "نشست معتبر نیست یا منقضی شده؛ دوباره وارد شوید.");
}
// محیط اختصاصی هر کاربر: همه‌ی حالت‌های درون‌حافظه (کلید، موتور، کش) بر اساس این شیء جدا نگه داشته می‌شوند
const userEnvs = new WeakMap();
function userEnv(env, uid) {
  let m = userEnvs.get(env); if (!m) { m = new Map(); userEnvs.set(env, m); }
  let u = m.get(uid); if (!u) { u = Object.create(env); Object.defineProperty(u, "__uid", { value: uid }); m.set(uid, u); }
  return u;
}
const um = (env, k) => `${env.__uid || ""}|${k}`; // کلید کش مخصوص کاربر

// ---------- کلید API والکس: ذخیره‌ی رمزنگاری‌شده روی سرور ----------
// کلیدی که کاربر در صفحه‌ی «اتصال» وارد می‌کند فقط یک‌بار به سرور می‌رسد؛ سرور آن را با والکس آزمایش و AES-GCM رمز می‌کند.
// هرگز به مرورگر برنمی‌گردد (فقط ۴ رقم آخر برای نمایش).
const vaults = new WeakMap();
const vaultOf = (env) => { let v = vaults.get(env); if (!v) { v = { loaded: false, key: null, source: null, savedAt: null, hint: null, corrupt: false, loading: null }; vaults.set(env, v); } return v; };
const vaultAad = (env) => vaultAadFor(env.__uid);
async function ensureKey(env) {
  const v = vaultOf(env); if (v.loaded) return v;
  if (!v.loading) v.loading = (async () => {
    let storeOk = true, rec = null;
    if (env.STORE) { try { rec = (await store(env, "/kv/get", { key: "secret:wallex" })).value; } catch (_) { storeOk = false; } }
    v.key = null; v.source = null; v.corrupt = false; v.secretUsed = null; v.corruptReason = null;
    if (rec && rec.sealed && env.__uid) {
      // رازها به ترتیب امتحان می‌شوند؛ اگر هیچ‌کدام باز نکرد، «ناخوانا» اعلام می‌شود (نه بی‌صدا معتبر و نه بی‌صدا حذف)
      const cands = vaultSecretsFor(env);
      if (!cands.length) { v.corrupt = true; v.corruptReason = "VAULT_SECRET_MISSING"; }
      else {
        for (const c of cands) {
          try { v.key = await openSealed(await deriveUserSecret(c.secret, env.__uid), rec.sealed, vaultAad(env)); v.source = "ui"; v.savedAt = rec.savedAt; v.hint = rec.hint; v.secretUsed = c.id; break; } catch (_) { /* راز بعدی */ }
        }
        if (!v.key) { v.corrupt = true; v.corruptReason = "VAULT_SECRET_MISMATCH"; }
      }
      if (v.corrupt) console.error(`[vault] کلید ذخیره‌شده‌ی یک کاربر خوانده نشد (${v.corruptReason}). راز رمزنگاری تغییر کرده؟ VAULT_SECRET_PREVIOUS را تنظیم کنید یا از پشتیبان بازیابی کنید؛ کلیدی حذف نشده است.`);
      else if (v.secretUsed !== "current") console.warn(`[vault] کلید یک کاربر با راز «${v.secretUsed}» خوانده شد؛ با اسکریپت scripts/vault-rotate.mjs (ابتدا dry-run و پشتیبان) به VAULT_SECRET فعلی منتقل کنید.`);
    }
    // عمداً هیچ کلیدی از .env یا کد خوانده نمی‌شود؛ فقط کلیدی که کاربر در برنامه وارد کرده (رمزنگاری‌شده در store)
    v.loaded = storeOk; v.loading = null; // اگر خواندن از store شکست خورد، دفعه‌ی بعد دوباره تلاش می‌شود
  })();
  await v.loading; return v;
}
const currentKey = (env) => { const v = vaults.get(env); return v && v.loaded ? v.key : null; };

// ---------- ارتباط با والکس ----------
// فاصله‌ی حداقلی بین درخواست‌های ارسالی به والکس (جلوگیری از موج درخواست که ممکن است قاعده‌ی مسدودسازی را فعال کند)
let nextSlot = 0;
async function throttle(env) {
  const gap = env.UPSTREAM_GAP_MS === undefined ? 200 : Number(env.UPSTREAM_GAP_MS);
  if (!(gap > 0)) return;
  const now = Date.now(); const at = Math.max(now, nextSlot); nextSlot = at + gap;
  if (at > now) await sleep(at - now);
}
// کلید باید «همین لحظه» برای همین کاربر قابل‌استفاده باشد؛ وگرنه از کش حافظه هم داده‌ی حساب برنمی‌گردد
// (بعد از قطع اتصال یا غیرقابل‌خواندن شدن کلید، داده‌ی کش‌شده نباید تا پایان TTL نمایش داده شود)
async function assertKey(env) {
  const v = await ensureKey(env);
  if (!v.key) throw new HttpError(503, "TOKEN_NOT_CONFIGURED", "کلید API والکس تنظیم نشده است؛ ابتدا از راهنمای اتصال، کلید خود را وارد کنید.");
}
async function wallexRaw(env, path, { method = "GET", query, body, auth = false, timeoutMs = 8000, attempts, apiKey } = {}) {
  const url = new URL(WALLEX_BASE + path);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const headers = { Accept: "application/json", "User-Agent": UA };
  if (auth) {
    const k = String(apiKey !== undefined ? apiKey : (await ensureKey(env)).key || "").trim(); // فاصله/خط جدید اضافی هنگام paste رایج است
    if (!k) throw new HttpError(503, "TOKEN_NOT_CONFIGURED", "کلید API والکس تنظیم نشده است؛ ابتدا از راهنمای اتصال، کلید خود را وارد کنید.");
    headers["X-API-Key"] = k;
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const maxAttempts = attempts || (method === "GET" ? 2 : 1); // POST/DELETE هرگز خودکار تکرار نمی‌شوند
  let lastErr;
  for (let i = 1; i <= maxAttempts; i++) {
    await throttle(env);
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: ctl.signal });
      clearTimeout(timer);
      if (res.status >= 500 && i < maxAttempts) { await sleep(300); continue; }
      const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (_) { /* غیر JSON */ }
      const snippet = json ? "" : text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
      const hdr = []; // فقط سربرگ‌های بی‌خطر و مفید برای شناسایی لایه‌ی مسدودکننده
      for (const k of ["server", "via", "cf-ray", "x-request-id", "x-cache", "x-served-by", "content-type"]) { const v = res.headers.get(k); if (v) hdr.push(`${k}=${String(v).slice(0, 60)}`); }
      return { httpStatus: res.status, json, retryAfter: res.headers.get("Retry-After"), snippet, hdr: hdr.join("; ") };
    } catch (e) {
      clearTimeout(timer);
      lastErr = new HttpError(504, e && e.name === "AbortError" ? "UPSTREAM_TIMEOUT" : "UPSTREAM_NETWORK", "ارتباط با والکس برقرار نشد یا زمان آن تمام شد.");
      if (i < maxAttempts) await sleep(300);
    }
  }
  throw lastErr;
}
// plain: پاسخ‌هایی مثل udf/history که فیلد success ندارند
async function wallex(env, path, opts = {}) {
  const { httpStatus, json, retryAfter, snippet, hdr } = await wallexRaw(env, path, opts);
  if (httpStatus === 429) throw new HttpError(429, "RATE_LIMITED", "محدودیت تعداد درخواست والکس اعمال شد؛ کمی بعد دوباره تلاش کنید.", { retryAfter: Number(retryAfter) || 5 });
  if (httpStatus === 401 || httpStatus === 403) {
    const detail = (json && json.message ? String(json.message) : snippet || "").slice(0, 120);
    throw new HttpError(502, opts.auth ? "UPSTREAM_AUTH" : "UPSTREAM_BLOCKED",
      (opts.auth ? "والکس درخواست خصوصی را رد کرد" : "والکس درخواست عمومی بازار را رد کرد (بدون کلید)") + ` (HTTP ${httpStatus})` + (detail ? ` — ${detail}` : "") + (hdr ? ` [${hdr}]` : "") +
      (opts.auth ? ". کلید نامعتبر/منقضی، مجوز ناکافی یا IP غیرمجاز ممکن است." : ". احتمالاً مسدودسازی بر اساس IP/شبکه."));
  }
  if (json && json.success === false) throw new HttpError(502, "UPSTREAM_FAILED", String(json.message || "درخواست توسط والکس ناموفق اعلام شد.").slice(0, 200));
  if (httpStatus < 200 || httpStatus >= 300 || !json) throw new HttpError(502, "UPSTREAM_ERROR", `پاسخ نامعتبر از والکس (HTTP ${httpStatus})${snippet ? " — " + snippet : ""}`);
  if (!opts.plain && json.success !== true) throw unexpected(path);
  return json;
}

// ---------- بازار (عمومی) ----------
// نمونه‌ی مستند: GET /v1/markets → {success, result:{symbols:{BTCTMN:{stats:{bidPrice,askPrice,"24h_ch","24h_volume",
//   lastPrice?, "24h_highPrice"?, "24h_lowPrice"?}, stepSize, tickSize, minQty, minNotional}}}}
// UNVERIFIED: دو نمونه‌ی مستندات یکسان نیستند؛ lastPrice/high/low ممکن است نباشند.
let lastGoodMarkets = null; // آخرین پاسخ موفق (فقط برای نمایش لیست بازار با برچسب «قدیمی»)
function getMarkets(env) {
  return memo("markets", 15000, async () => {
    const j = await wallex(env, "/v1/markets");
    const sym = j.result && j.result.symbols;
    if (!sym || typeof sym !== "object") throw unexpected("v1/markets");
    lastGoodMarkets = { t: Date.now(), sym };
    return sym;
  });
}
async function getMarketsForDisplay(env) {
  try { return { sym: await getMarkets(env), stale: false, t: Date.now() }; }
  catch (e) {
    const soft = ["UPSTREAM_BLOCKED", "UPSTREAM_NETWORK", "UPSTREAM_TIMEOUT", "UPSTREAM_ERROR", "RATE_LIMITED"].includes(e.code);
    if (soft && lastGoodMarkets && Date.now() - lastGoodMarkets.t < 30 * 60000) return { sym: lastGoodMarkets.sym, stale: true, t: lastGoodMarkets.t, reason: e.code };
    throw e;
  }
}
function priceOf(m) {
  const st = m && m.stats; if (!st) return null;
  const last = num(st.lastPrice); if (last > 0) return { price: last, source: "last" };
  const bid = num(st.bidPrice), ask = num(st.askPrice);
  if (bid > 0 && ask > 0) return { price: (bid + ask) / 2, source: "mid" }; // میانگین خرید/فروش، نه آخرین معامله
  return null;
}
function normMarket(m) {
  const p = priceOf(m); if (!p) return null; const st = m.stats;
  const ch = num(st["24h_ch"]); const baseVol = num(st["24h_volume"]);
  return { price: p.price, source: p.source, change: Number.isFinite(ch) ? ch : null,
    high: scale(num(st["24h_highPrice"]), 1), low: scale(num(st["24h_lowPrice"]), 1),
    bestBuy: scale(num(st.bidPrice), 1), bestSell: scale(num(st.askPrice), 1),
    // نمونه‌ی واقعی پاسخ والکس (اسکرین‌شات کاربر) فیلدهای 24h_tmnVolume و 24h_quoteVolume را دارد؛ فقط اگر نبودند تخمین می‌زنیم
    volume: Number.isFinite(num(st["24h_tmnVolume"])) ? num(st["24h_tmnVolume"]) : Number.isFinite(num(st["24h_quoteVolume"])) ? num(st["24h_quoteVolume"]) : (Number.isFinite(baseVol) ? baseVol * p.price : null) };
}
const tmnSymbol = (id) => `${id.toUpperCase()}TMN`;
async function getMarketCoins(env) {
  const { sym, stale, t, reason } = await getMarketsForDisplay(env); const sources = new Set();
  const seen = new Set(); const head = [], extra = [];
  const add = (id, name, into) => {
    const n = normMarket(sym[tmnSymbol(id)]); if (!n || seen.has(id)) return; seen.add(id); sources.add(n.source);
    const raw = sym[tmnSymbol(id)]; const sd = num(raw && raw.stepSize), td = num(raw && raw.tickSize); // تعداد رقم اعشار مجاز مقدار/قیمت (برای محاسبه‌ی خودکار در فرم سفارش)
    into.push({ id, name, symbol: `${id.toUpperCase()}/IRT`, stepDecimals: Number.isFinite(sd) ? sd : null, tickDecimals: Number.isFinite(td) ? td : null, price: n.price, change24h: n.change, high24h: n.high, low24h: n.low, volume24h: n.volume, bestBuy: n.bestBuy, bestSell: n.bestSell });
  };
  for (const c of COINS) add(c.id, c.name, head); // اول ارزهای منتخب (ترتیب ثابت)
  for (const k of Object.keys(sym)) { const id = tmnIdFromSymbol(k); if (id) add(id, coinName(id), extra); } // بعد همه‌ی جفت‌ارزهای تومانیِ دیگر
  extra.sort((a, b) => (Number.isFinite(b.volume24h) ? b.volume24h : -1) - (Number.isFinite(a.volume24h) ? a.volume24h : -1));
  const data = [...head, ...extra];
  if (!data.length) throw unexpected("v1/markets (هیچ جفت‌ارز تومانی معتبر نبود)");
  return { data, stale, t, reason, missing: COINS.filter((c) => !seen.has(c.id)).map((c) => c.id), total: data.length,
    priceSources: [...sources], note: "حجم ۲۴ساعته از فیلد حجم تومانی والکس؛ در نبود آن تخمین (حجم پایه × قیمت). اگر منبع قیمت mid باشد، قیمت میانگین خرید و فروش است." };
}
// ارز معتبر = جفت تومانیِ موجود در فهرست زنده‌ی والکس (یا ارز منتخب). برای اعتبارسنجی ورودی‌ها؛ از کش ۱۵ثانیه‌ای بازار استفاده می‌کند.
async function resolveCoin(env, rawId) {
  const id = String(rawId || "").toLowerCase(); if (!COIN_ID_RE.test(id)) return null;
  const c = coinById(id); if (c) return c;
  const { sym } = await getMarketsForDisplay(env);
  return sym[tmnSymbol(id)] ? { id, name: coinName(id) } : null;
}
async function knownCoinIds(env) { // ارزهای دارای جفت تومانی در والکس (منتخب‌ها اول)؛ اگر بازار در دسترس نبود فقط منتخب‌ها
  try {
    const { sym } = await getMarketsForDisplay(env);
    const live = new Set(Object.keys(sym).map(tmnIdFromSymbol).filter(Boolean));
    const ids = new Set(COINS.map((c) => c.id).filter((id) => live.has(id))); for (const id of live) ids.add(id);
    return ids;
  } catch (_) { return new Set(COINS.map((c) => c.id)); }
}
const RANGE_DAYS = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 };
let dailyResolutionOk = null; // UNVERIFIED: آیا resolution=D پذیرفته می‌شود؟
function downsampleDaily(pts) {
  const byDay = new Map(); for (const p of pts) byDay.set(p.t.slice(0, 10), p); return [...byDay.values()];
}
// نمونه‌ی مستند: GET /v1/udf/history?symbol=BTCTMN&resolution=60&from&to → {s:"ok", t:[...], c:[...]}
async function fetchCandles(env, symbol, resolution, from, to) {
  const j = await wallex(env, "/v1/udf/history", { query: { symbol, resolution, from, to }, plain: true });
  if (j.s === "no_data") return [];
  if (j.s !== "ok" || !Array.isArray(j.t) || !Array.isArray(j.c) || j.t.length !== j.c.length) throw unexpected("v1/udf/history");
  return j.t.map((t, i) => ({ t: new Date(t * 1000).toISOString(), v: Number(num(j.c[i]).toFixed(2)) })).filter((p) => Number.isFinite(p.v));
}
async function getHistory(env, id, days) {
  if (!(await resolveCoin(env, id))) throw new HttpError(404, "UNKNOWN_COIN", "ارز ناشناخته است.");
  return memo(`hist:${id}:${days}`, 10 * 60000, async () => {
    const to = Math.floor(Date.now() / 1000), from = to - days * 86400, symbol = tmnSymbol(id);
    if (days <= 7) return fetchCandles(env, symbol, "60", from, to);
    if (dailyResolutionOk !== false) {
      try { const r = await fetchCandles(env, symbol, "D", from, to); if (r.length) { dailyResolutionOk = true; return r; } dailyResolutionOk = false; }
      catch (e) { if (e.code === "RATE_LIMITED") throw e; dailyResolutionOk = false; }
    }
    return downsampleDaily(await fetchCandles(env, symbol, "60", from, to)); // مستند: resolution=60
  });
}
// نمونه‌ی مستند: GET /v1/depth?symbol=BTCUSDT → {result:{ask:[{price,quantity}], bid:[...]}}
async function getOrderbook(env, id) {
  if (!(await resolveCoin(env, id))) throw new HttpError(404, "UNKNOWN_COIN", "ارز ناشناخته است.");
  return memo(`ob:${id}`, 3000, async () => {
    const j = await wallex(env, "/v1/depth", { query: { symbol: tmnSymbol(id) } });
    const side = (a) => {
      if (!Array.isArray(a)) throw unexpected("v1/depth");
      return a.slice(0, 8).map((r) => ({ price: num(r.price), amount: num(r.quantity) })).filter((r) => Number.isFinite(r.price) && Number.isFinite(r.amount));
    };
    return { bids: side(j.result && j.result.bid), asks: side(j.result && j.result.ask) };
  });
}

// ---------- حساب (خصوصی) ----------
// نمونه‌ی مستند: GET /v1/account/balances → {result:{balances:{TMN:{asset,faName,fiat,value,locked}, USDT:{...}}}}
// UNVERIFIED: معلوم نیست «value» کل موجودی است یا فقط قابل‌استفاده. اینجا value = کل و قابل‌استفاده = value − locked
//   فرض شده؛ این فرض در محیط واقعی باید با یک سفارش باز (که locked را تغییر می‌دهد) بررسی شود.
function normalizeBalances(json) {
  const b = json && json.result && json.result.balances;
  if (!b || typeof b !== "object" || Array.isArray(b)) throw unexpected("v1/account/balances");
  const out = Object.entries(b).map(([k, w]) => {
    const total = num(w.value); const locked = Number.isFinite(num(w.locked)) ? num(w.locked) : 0;
    return { cur: String(w.asset || k).toLowerCase(), fa: w.faName, total, locked, available: Math.max(total - locked, 0) };
  }).filter((w) => w.cur && Number.isFinite(w.total));
  if (Object.keys(b).length && !out.length) throw unexpected("v1/account/balances");
  return out;
}
async function getPrices(env, curs) {
  const sym = await getMarkets(env); const usdt = normMarket(sym.USDTTMN); const out = {};
  for (const c of curs) {
    const C = c.toUpperCase();
    const tmn = normMarket(sym[`${C}TMN`]);
    if (tmn) { out[c] = { priceIrt: tmn.price, change24h: tmn.change }; continue; }
    const u = normMarket(sym[`${C}USDT`]);
    if (u && usdt) out[c] = { priceIrt: u.price * usdt.price, change24h: u.change }; // از جفت تتری × نرخ تتر
  }
  return out;
}
// موجودی همیشه زنده از والکس گرفته می‌شود (بدون کش با TTL). فقط درخواست‌های هم‌زمانِ در حال انجام یکی می‌شوند تا موجی از درخواست ساخته نشود.
const balInflight = new Map();
function liveBalances(env) {
  const k = um(env, "balances"); const cur = balInflight.get(k); if (cur) return cur;
  const p = wallex(env, "/v1/account/balances", { auth: true }).then(normalizeBalances).finally(() => balInflight.delete(k));
  balInflight.set(k, p); return p;
}
async function buildAssets(env) {
  await assertKey(env);
  const bal = await liveBalances(env);
  const held = bal.filter((w) => w.total > 0 || w.locked > 0);
  const curs = held.map((w) => w.cur).filter((c) => c !== "tmn");
  const prices = curs.length ? await getPrices(env, curs) : {};
  const assets = held.map((w) => {
    if (w.cur === "tmn") return { coinId: "irt", name: "تومان", symbol: "IRT", total: w.total, available: w.available, locked: w.locked, change24h: null, priceIrt: 1, valueIrt: w.total };
    const p = prices[w.cur];
    return { coinId: w.cur, name: (coinById(w.cur) || {}).name || EXTRA_NAMES[w.cur] || w.fa || w.cur.toUpperCase(), symbol: w.cur.toUpperCase(), total: w.total, available: w.available, locked: w.locked,
      change24h: p ? p.change24h : null, priceIrt: p ? p.priceIrt : null, valueIrt: p ? w.total * p.priceIrt : null };
  });
  assets.sort((a, b) => (b.valueIrt ?? -1) - (a.valueIrt ?? -1));
  return assets;
}
// نمونه‌ی مستند: {result:{orders:[{symbol,type,side,price,origQty,executedQty,status,active,clientOrderId,created_at}]}}
function normOrder(o) {
  const sym = String(o.symbol || ""); const m = sym.match(/^(.*?)(TMN|USDT)$/);
  const price = num(o.price);
  return { id: String(o.clientOrderId || "—"), side: String(o.side || "").toLowerCase(), execution: String(o.type || ""), status: String(o.status || ""),
    active: o.active === true, src: (m ? m[1] : sym).toLowerCase(), dst: m ? m[2].toLowerCase() : "", price: Number.isFinite(price) ? price : null,
    amount: num(o.origQty), matched: num(o.executedQty), createdAt: toIso(o.created_at),
    // UNVERIFIED: نام این دو فیلد در مستندات والکس تأیید نشده؛ اگر نبودند NaN می‌مانند و موتور از قیمت تخمینی استفاده می‌کند
    execPrice: num(o.executedPrice), execSum: num(o.executedSum) };
}
function normalizeOrders(json) {
  const list = json && json.result && json.result.orders;
  if (!Array.isArray(list)) throw unexpected("v1/account/openOrders");
  return list.map(normOrder);
}
// UNVERIFIED: page/per_page در مستندات مقدار نمونه‌ی 0 دارند و پیش‌فرض‌هایشان نامشخص است؛ بنابراین ارسال نمی‌شوند.
const fetchOpenOrders = async (env) => { await assertKey(env); return memo(um(env, "orders:open"), 5000, async () => normalizeOrders(await wallex(env, "/v1/account/openOrders", { auth: true }))); };
function orderToRow(o, forceOpen) {
  const st = o.status.toUpperCase(); const open = forceOpen || o.active;
  const status = open ? "در انتظار" : st.includes("CANCEL") ? "لغو شده" : st.includes("FILL") ? "موفق" : o.status || "—";
  const pair = `${o.src.toUpperCase()}/${o.dst === "tmn" ? "IRT" : o.dst.toUpperCase()}`;
  const parts = [`${o.execution || "سفارش"} ${pair}`];
  if (o.price !== null) parts.push(`قیمت ${o.price.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${o.dst === "tmn" ? "تومان" : o.dst.toUpperCase()}`);
  if (open && o.matched > 0) parts.push("اجرای جزئی");
  return { id: o.id, date: o.createdAt, type: o.side === "buy" ? "خرید" : o.side === "sell" ? "فروش" : o.side || "—",
    coin: o.src.toUpperCase(), amount: o.matched > 0 && !open ? o.matched : o.amount, status, desc: parts.join(" · "), side: o.side, open: !!open };
}
// نمونه‌ی مستند: GET /v1/account/profile → {result:{tracking_id, first_name, mobile_number:"0912****789", email:"as***@g***.com"}}
function normalizeProfile(json) {
  const p = json && json.result; if (!p || typeof p !== "object") throw unexpected("v1/account/profile");
  const masked = (v, fn) => (typeof v === "string" && v ? (v.includes("*") ? v : fn(v)) : null);
  return { username: p.first_name || null, accountId: p.tracking_id !== undefined ? String(p.tracking_id) : null,
    phoneMasked: masked(p.mobile_number, maskPhone), emailMasked: masked(p.email, maskEmail) };
}

// ---------- پرتفو ----------
async function buildPortfolio(env, { snapshot } = {}) {
  const assets = await buildAssets(env);
  let openOrders = null; let ordersError = null;
  try { openOrders = (await fetchOpenOrders(env)).length; } catch (e) { ordersError = e.code || "ERROR"; }
  const priced = assets.filter((a) => a.valueIrt !== null);
  const total = priced.reduce((s, a) => s + a.valueIrt, 0);
  const available = priced.reduce((s, a) => s + a.available * a.priceIrt, 0);
  let nowSum = 0, openSum = 0;
  for (const a of priced) if (a.change24h !== null) { nowSum += a.valueIrt; openSum += a.valueIrt / (1 + a.change24h / 100); }
  const unpriced = assets.length - priced.length;
  if (snapshot && unpriced === 0 && env.STORE) await store(env, "/snap/add", { t: Date.now(), v: Math.round(total), minGapMs: 20 * 60000 }).catch(() => {});
  return { summary: { totalValueIrt: total, availableValueIrt: available, assetCount: assets.length, openOrders, change24hPercent: openSum > 0 ? ((nowSum - openSum) / openSum) * 100 : null },
    meta: { unpricedAssets: unpriced, ordersError, changeNote: "تغییر ۲۴ساعته بر اساس موجودی فعلی و قیمت‌های امروز محاسبه می‌شود، نه تاریخچه واقعی ارزش پرتفو." } };
}
// اجرای کار پس‌زمینه برای تک‌تک کاربرانی که کلید دارند؛ خطای یک کاربر بقیه را متوقف نمی‌کند
async function forEachKeyedUser(env, fn) {
  if (!env.STORE) return;
  let ids = []; try { ids = (await store(env, "/idx/list", { name: "keyed" })).ids || []; } catch (_) { return; }
  for (const uid of ids) { try { await fn(userEnv(env, uid)); } catch (e) { console.error("user task:", e && e.code ? e.code : "error"); } }
}
async function takeSnapshot(env) { await forEachKeyedUser(env, async (u) => { await ensureKey(u); if (currentKey(u)) await buildPortfolio(u, { snapshot: true }); }); }
let engineLoopBusy = false, btcLoopBusy = false;

// ---------- سفارش‌گذاری ----------
function tradingState(env) {
  const reasons = [];
  if (env.TRADING_ENABLED !== "true") reasons.push("TRADING_DISABLED");
  if (!env.STORE) reasons.push("NO_STORE");
  if (!currentKey(env)) reasons.push("NO_TOKEN");
  const cap = Number(env.MAX_ORDER_VALUE_IRT); if (!(cap > 0)) reasons.push("NO_CAP");
  return { enabled: reasons.length === 0, reasons, cap: cap > 0 ? cap : null };
}
async function parseOrder(env, o) {
  const bad = (m) => new HttpError(400, "INVALID_ORDER", m);
  const coin = await resolveCoin(env, o && o.coinId); if (!coin) throw bad("ارز نامعتبر است.");
  const side = o.side; if (!["buy", "sell"].includes(side)) throw bad("جهت سفارش باید خرید یا فروش باشد.");
  const execution = o.execution; if (!["limit", "market"].includes(execution)) throw bad("نوع سفارش باید محدود یا بازار باشد.");
  const amount = Number(o.amount); if (!(amount > 0) || !Number.isFinite(amount)) throw bad("مقدار نامعتبر است.");
  let price = null;
  if (execution === "limit") {
    const p = Number(o.price); if (!(p > 0) || !Number.isFinite(p)) throw bad("قیمت سفارش محدود نامعتبر است.");
    price = decimalStr(p, 8);
  }
  return { coinId: coin.id, side, execution, amount: decimalStr(amount, 8), price };
}
const decimals = (str) => (String(str).split(".")[1] || "").length;
async function evaluateOrder(env, order, { skipCap = false } = {}) {
  const m = (await getMarkets(env))[tmnSymbol(order.coinId)]; const ref = priceOf(m);
  if (!m || !ref) throw new HttpError(502, "NO_PRICE", "قیمت بازار برای این ارز در دسترس نیست.");
  const bad = (msg) => new HttpError(400, "INVALID_ORDER", msg); const warnings = [];
  const step = num(m.stepSize), tick = num(m.tickSize), minQty = num(m.minQty), minNotional = num(m.minNotional);
  if (Number.isFinite(step) && decimals(order.amount) > step) throw bad(`حداکثر ${step} رقم اعشار برای مقدار مجاز است.`);
  if (minQty > 0 && Number(order.amount) < minQty) throw bad(`حداقل مقدار سفارش ${minQty} است.`);
  let unit;
  if (order.execution === "limit") {
    unit = Number(order.price);
    if (Number.isFinite(tick) && decimals(order.price) > tick) throw bad(`حداکثر ${tick} رقم اعشار برای قیمت مجاز است.`);
    const band = Number(env.PRICE_BAND_PCT || 20); const dev = Math.abs(unit - ref.price) / ref.price * 100;
    if (dev > band) throw new HttpError(400, "PRICE_FAR_FROM_MARKET", `قیمت وارد‌شده ${dev.toFixed(1)}٪ با قیمت بازار فاصله دارد (سقف مجاز ${band}٪).`);
  } else {
    const st = m.stats || {}; unit = (order.side === "buy" ? num(st.askPrice) : num(st.bidPrice)); if (!(unit > 0)) unit = ref.price;
    warnings.push("سفارش بازار با بهترین قیمت لحظه‌ای اجرا می‌شود و مبلغ نهایی ممکن است تفاوت کند.");
  }
  if (ref.source === "mid") warnings.push("قیمت مرجع بازار میانگین خرید و فروش است (آخرین قیمت معامله در پاسخ والکس نبود).");
  const estimate = Number(order.amount) * unit;
  if (minNotional > 0 && estimate < minNotional) throw bad(`حداقل ارزش سفارش ${minNotional.toLocaleString("en-US")} تومان است.`);
  const { cap } = tradingState(env);
  if (!skipCap && cap && estimate > cap) throw new HttpError(400, "ORDER_OVER_CAP", `مبلغ سفارش از سقف تنظیم‌شده‌ی سرور (${cap.toLocaleString("en-US")} تومان) بیشتر است.`);
  return { estimateIrt: estimate, marketPriceIrt: ref.price, warnings };
}
const canon = (o) => JSON.stringify([o.coinId, o.side, o.execution, o.amount, o.price]);
async function confirmSig(env, clientOrderId, exp, order) { return hmacB64u(env.SESSION_SECRET, `c.${env.__uid}.${clientOrderId}.${exp}.${canon(order)}`); }

// موجودی زنده‌ی والکس برای سفارش دستی (خرید: تومان، فروش: همان ارز). اگر دریافت نشد null: در آن حالت خود والکس سفارش ناکافی را رد می‌کند.
async function liveAvailableFor(env, order) {
  try { const w = (await liveBalances(env)).find((x) => x.cur === (order.side === "buy" ? "tmn" : order.coinId)); return w ? w.available : 0; } catch (_) { return null; }
}
const insufficientMsg = (order, avail, estimate) => (order.side === "buy"
  ? `موجودی تومانی شما (${Math.floor(avail).toLocaleString("en-US")} تومان) از مبلغ سفارش (${Math.ceil(estimate).toLocaleString("en-US")} تومان) کمتر است.`
  : `موجودی ${order.coinId.toUpperCase()} شما (${avail}) از مقدار سفارش (${order.amount}) کمتر است.`);
const needOf = (order, estimate) => (order.side === "buy" ? estimate : Number(order.amount));
async function tradePreview(env, body) {
  const order = await parseOrder(env, body.order);
  const ev = await evaluateOrder(env, order); const ts = tradingState(env);
  const avail = await liveAvailableFor(env, order);
  if (avail !== null && avail < needOf(order, ev.estimateIrt)) ev.warnings.push(insufficientMsg(order, avail, ev.estimateIrt));
  const res = { order, summary: { market: `${order.coinId.toUpperCase()}/IRT`, side: order.side, execution: order.execution, amount: order.amount, price: order.price, estimateIrt: ev.estimateIrt, marketPriceIrt: ev.marketPriceIrt },
    warnings: ev.warnings, tradingEnabled: ts.enabled, disabledReasons: ts.reasons };
  if (ts.enabled) {
    const clientOrderId = "d" + b64u(crypto.getRandomValues(new Uint8Array(12))).replace(/[-_]/g, "x");
    const exp = Math.floor(Date.now() / 1000) + CONFIRM_TTL_SEC;
    res.clientOrderId = clientOrderId; res.expiresAt = exp * 1000; res.confirmToken = `${exp}.${await confirmSig(env, clientOrderId, exp, order)}`;
  }
  return res;
}
async function tradeSubmit(env, body) {
  const ts = tradingState(env);
  if (!ts.enabled) throw new HttpError(403, "TRADING_DISABLED", "ثبت سفارش واقعی در سرور غیرفعال است.", { public: { reasons: ts.reasons } });
  const order = await parseOrder(env, body.order);
  const id = String(body.clientOrderId || ""); const [exp, sig] = String(body.confirmToken || "").split(".");
  if (!/^[A-Za-z0-9]{8,40}$/.test(id) || !exp || !sig || !(Number(exp) > Date.now() / 1000) || !safeEqual(await confirmSig(env, id, exp, order), sig))
    throw new HttpError(400, "CONFIRM_INVALID", "تأیید سفارش نامعتبر یا منقضی است؛ پیش‌نمایش را دوباره بسازید.");
  const ev = await evaluateOrder(env, order); const avail = await liveAvailableFor(env, order); // موجودی زنده درست پیش از ارسال
  if (avail !== null && avail < needOf(order, ev.estimateIrt)) throw new HttpError(400, "INSUFFICIENT_BALANCE", insufficientMsg(order, avail, ev.estimateIrt));
  return executeOrder(env, order, id);
}
// مسیر مشترک ثبت سفارش واقعی (دستی و خودکار). skipCap فقط برای خروج‌های خودکار (کاهش ریسک) استفاده می‌شود
// تا حد ضرر به‌دلیل بالا رفتن ارزش موقعیت از سقف مبلغ سفارش مسدود نشود.
async function executeOrder(env, order, id, { skipCap = false } = {}) {
  const ts = tradingState(env);
  if (!ts.enabled) throw new HttpError(403, "TRADING_DISABLED", "ثبت سفارش واقعی در سرور غیرفعال است.", { public: { reasons: ts.reasons } });
  await evaluateOrder(env, order, { skipCap }); // سقف مبلغ، دقت و فاصله قیمت یک‌بار دیگر
  const claim = await store(env, "/order/claim", { id, order });
  if (!claim.claimed) throw new HttpError(409, "DUPLICATE_ORDER", "این سفارش قبلاً ارسال شده است و دوباره ارسال نمی‌شود. وضعیت را در تاریخچه بررسی کنید.", { public: { record: { state: claim.record.state, orderId: claim.record.orderId || null } } });
  const reqBody = { symbol: tmnSymbol(order.coinId), type: order.execution.toUpperCase(), side: order.side.toUpperCase(), quantity: order.amount, client_id: id };
  if (order.execution === "limit") reqBody.price = order.price; // سفارش MARKET نباید قیمت داشته باشد (خطای مستند ۱۰۰۳)
  let raw;
  try { raw = await wallexRaw(env, "/v1/account/orders", { method: "POST", body: reqBody, auth: true, attempts: 1, timeoutMs: 15000 }); }
  catch (e) {
    await store(env, "/order/update", { id, patch: { state: "unknown" } });
    throw new HttpError(504, "UNKNOWN_OUTCOME", "نتیجه‌ی ارسال سفارش نامشخص است (زمان پاسخ تمام شد یا شبکه قطع شد). سفارش را دوباره ارسال نکنید؛ ابتدا سفارش‌های باز را در داشبورد یا پنل والکس بررسی کنید.", { public: { clientOrderId: id } });
  }
  memoClear(um(env, "balances")); memoClear(um(env, "orders:"));
  const j = raw.json;
  if (raw.httpStatus === 429) { await store(env, "/order/update", { id, patch: { state: "rate_limited" } }); throw new HttpError(429, "RATE_LIMITED", "والکس محدودیت نرخ اعمال کرد؛ برای اطمینان سفارش‌های باز را ببینید. برای تلاش دوباره پیش‌نمایش جدید بسازید."); }
  if (j && j.success === false) { await store(env, "/order/update", { id, patch: { state: "rejected" } }); throw new HttpError(422, "ORDER_REJECTED", String(j.message || "سفارش توسط والکس رد شد.").slice(0, 200)); }
  if (raw.httpStatus >= 200 && raw.httpStatus < 300 && j && j.success === true && j.result && j.result.clientOrderId) {
    const orderId = String(j.result.clientOrderId);
    await store(env, "/order/update", { id, patch: { state: "accepted", orderId } });
    let verified = false, final = null;
    try { final = await verifyOrder(env, orderId); verified = true; } catch (_) { /* تأیید وضعیت ممکن نشد */ }
    return { accepted: true, orderId, clientOrderId: id, verified, order: final ? orderToRow(final) : null,
      fill: final ? { status: final.status, active: final.active, matched: final.matched, amount: final.amount, execPrice: final.execPrice, execSum: final.execSum } : null,
      message: verified ? "سفارش ثبت و وضعیت آن از والکس تأیید شد." : "والکس ثبت سفارش را اعلام کرد، اما بررسی وضعیت ممکن نشد؛ سفارش‌های باز را بررسی کنید." };
  }
  await store(env, "/order/update", { id, patch: { state: "unknown", httpStatus: raw.httpStatus } });
  throw new HttpError(502, "UNKNOWN_OUTCOME", "پاسخ والکس قابل تفسیر نبود و نتیجه‌ی سفارش نامشخص است. دوباره ارسال نکنید و سفارش‌های باز را بررسی کنید.", { public: { clientOrderId: id } });
}
// نمونه‌ی مستند: GET /v1/account/orders/{clientOrderId} → {result:{symbol,type,side,status,active,clientOrderId,...}}
async function verifyOrder(env, clientOrderId) {
  const j = await wallex(env, `/v1/account/orders/${encodeURIComponent(clientOrderId)}`, { auth: true, attempts: 1 });
  if (!j.result || typeof j.result !== "object") throw unexpected("v1/account/orders/{id}");
  return normOrder(j.result);
}

// ---------- داده‌ی OHLCV برای موتور معاملاتی ----------
// فقط resolution=60 در مستندات والکس آمده است؛ تایم‌فریم ۴ساعته از روی کندل‌های ۱ساعته ساخته می‌شود.
// UNVERIFIED: وجود آرایه‌های o/h/l/v در پاسخ udf/history تأیید نشده. اگر نبودند، meta.hasOhlc/hasVolume=false می‌شود و موتور همین را گزارش می‌کند.
async function fetchOhlc(env, coinId, tf, days) {
  if (!coinById(coinId)) throw new HttpError(404, "UNKNOWN_COIN", "ارز ناشناخته است.");
  return memo(`ohlc:${coinId}:${tf}:${days}`, 60000, async () => {
    const to = Math.floor(Date.now() / 1000), from = to - days * 86400;
    const j = await wallex(env, "/v1/udf/history", { query: { symbol: tmnSymbol(coinId), resolution: "60", from, to }, plain: true });
    if (j.s === "no_data") return { candles: [], meta: { hasOhlc: false, hasVolume: false } };
    if (j.s !== "ok" || !Array.isArray(j.t) || !Array.isArray(j.c) || j.t.length !== j.c.length) throw unexpected("v1/udf/history");
    const arr = (k) => (Array.isArray(j[k]) && j[k].length === j.t.length ? j[k].map(num) : null);
    const o = arr("o"), h = arr("h"), l = arr("l"), v = arr("v"), c = j.c.map(num);
    const hasOhlc = !!(o && h && l && [...o, ...h, ...l].every(Number.isFinite));
    const hasVolume = !!(v && v.every(Number.isFinite));
    let candles = j.t.map((t, i) => ({ t: t * 1000, o: hasOhlc ? o[i] : c[i], h: hasOhlc ? h[i] : c[i], l: hasOhlc ? l[i] : c[i], c: c[i], v: hasVolume ? v[i] : NaN }))
      .filter((k) => Number.isFinite(k.c) && k.c > 0);
    if (tf === "4h") {
      const B = 14400000, m = new Map();
      for (const k of candles) { const b = Math.floor(k.t / B) * B; const g = m.get(b);
        if (!g) m.set(b, { t: b, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, n: 1 });
        else { g.h = Math.max(g.h, k.h); g.l = Math.min(g.l, k.l); g.c = k.c; g.v = g.v + k.v; g.n++; } }
      candles = [...m.values()].filter((g) => g.n === 4).map(({ n, ...rest }) => rest); // فقط بازه‌های کامل
    }
    return { candles, meta: { hasOhlc, hasVolume } };
  });
}

// ---------- موتور معاملاتی (تحلیل، Paper، Live، مدیریت ریسک) ----------
const kvApi = (env) => ({
  get: async (key) => (await store(env, "/kv/get", { key })).value,
  put: async (key, value) => { await store(env, "/kv/put", { key, value }); },
  cas: async (key, expect, value) => (await store(env, "/kv/cas", { key, expect, value })).swapped === true,
});
const tradingByEnv = new WeakMap(); // یک موتور مستقل برای هر کاربر
function getTrading(env) {
  const cached = tradingByEnv.get(env); if (cached) return cached;
  const api = createTrading({
    env, HttpError, hasStore: !!env.STORE, hasApiKey: () => !!currentKey(env), kv: kvApi(env), coins: COINS, tmnSymbol, priceOf, num, decimalStr,
    tradingState: () => tradingState(env), getMarkets: () => getMarketsForDisplay(env),
    // قیمت تازه‌ی بیتکوین برای حلقه‌ی ۱ثانیه‌ای (بدون حافظه‌ی نهان): میانگین بهترین خرید و فروش از دفتر سفارش
    fastQuote: async (coinId) => {
      const j = await wallex(env, "/v1/depth", { query: { symbol: tmnSymbol(coinId) }, attempts: 1, timeoutMs: 3000 });
      const side = (a) => (Array.isArray(a) ? a.map((r) => num(r.price)).filter((x) => Number.isFinite(x) && x > 0) : []);
      const bids = side(j.result && j.result.bid), asks = side(j.result && j.result.ask);
      if (!bids.length || !asks.length) throw unexpected("v1/depth");
      const bid = Math.max(...bids), ask = Math.min(...asks);
      return { price: (bid + ask) / 2, bid, ask };
    },
    fetchOhlc: (coinId, tf, days) => fetchOhlc(env, coinId, tf, days),
    getBalances: async () => { await assertKey(env); return liveBalances(env); },
    // سفارش واقعی خودکار (فقط بازار). همه‌ی بررسی‌های مسیر دستی + claim یکتا + استعلام وضعیت اعمال می‌شود.
    placeLiveOrder: async ({ coinId, side, amount, id, isExit }) => {
      const order = { coinId, side, execution: "market", amount: decimalStr(Number(amount), 8), price: null };
      const res = await executeOrder(env, order, id, { skipCap: !!isExit });
      return res;
    },
  });
  tradingByEnv.set(env, api);
  return api;
}

// ---------- اتصال روبیکا (ارسال کد ورود از طریق ربات؛ جزئیات در src/rubika.js) ----------
const rlApi = (env) => ({ check: (key, max, windowMs) => store(env, "/rl/check", { key, max, windowMs }), hit: (key, windowMs) => store(env, "/rl/fail", { key, windowMs }), clear: (key) => store(env, "/rl/clear", { key }) });
const rubikaSingles = new WeakMap();
function getRubika(env) {
  let r = rubikaSingles.get(env); if (r) return r;
  r = createRubika({ env, HttpError, kv: kvApi(env), rl: rlApi(env), hmac: hmacB64u, safeEqual, uidOf: (phone) => uidOf(env, phone) });
  rubikaSingles.set(env, r); return r;
}

// ---------- احراز هویت حساب (شماره موبایل) ----------
const authSingles = new WeakMap();
function getAuth(env) {
  let a = authSingles.get(env); if (a) return a;
  a = createAuth({ env, HttpError, kv: kvApi(env), hmac: hmacB64u, b64u, fromB64u, safeEqual, sleep, issueSession, rubika: getRubika(env),
    rl: { check: (key, max, windowMs) => store(env, "/rl/check", { key, max, windowMs }), hit: (key, windowMs) => store(env, "/rl/fail", { key, windowMs }), clear: (key) => store(env, "/rl/clear", { key }) } });
  authSingles.set(env, a); return a;
}

// ---------- مسیریابی ----------
async function readJson(request) { try { return await request.json(); } catch (_) { throw new HttpError(400, "BAD_JSON", "بدنه‌ی درخواست JSON معتبر نیست."); } }

async function route(request, env, ctx, url) {
  const p = url.pathname.replace(/\/+$/, ""); const m = request.method;

  // ---- ورود و ثبت‌نام واقعی (شماره موبایل → پیامک → رمز) ----
  if (p.startsWith("/api/auth/")) {
    if (m !== "POST") throw new HttpError(405, "METHOD_NOT_ALLOWED", "روش درخواست مجاز نیست.");
    requireConfig(env);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown"; const b = await readJson(request); const a = getAuth(env);
    if (p === "/api/auth/otp/send") return ok(await a.otpSend(b.phone, ip));
    if (p === "/api/auth/otp/verify") return ok(await a.otpVerify(b.phone, b.code, ip));
    if (p === "/api/auth/register") return ok(await a.register(b.phone, b.otpToken, b.password, ip));
    if (p === "/api/auth/login") return ok(await a.login(b.phone, b.otpToken, b.password, ip));
    if (p === "/api/auth/reset") return ok(await a.reset(b.phone, b.otpToken, b.password, ip));
    // اتصال روبیکا از صفحه‌ی ورود: مالکیت شماره با otpToken (و برای حساب موجود، رمز) اثبات می‌شود؛ بقیه‌ی منطق همان src/rubika.js است
    if (p === "/api/auth/rubika/status") { const g = await a.rubikaGate(b.phone, b.otpToken, ip); return ok({ ...(await getRubika(env).status(await uidOf(env, g.phone))), hasAccount: g.hasAccount }); }
    if (p === "/api/auth/rubika/start") { const g = await a.rubikaGateStart(b.phone, b.otpToken, b.password, ip); return ok({ ...(await getRubika(env).startLink(await uidOf(env, g.phone), ip)), hasAccount: g.hasAccount }); }
    throw new HttpError(404, "NOT_FOUND", "مسیر یافت نشد.");
  }

  // ---- endpointهای داخلی ربات روبیکا (فقط با راز مشترک و فقط از خود سرور؛ از اینترنت عمومی پاسخ 404 می‌دهند) ----
  if (p.startsWith("/api/internal/rubika/")) {
    if (m !== "POST") throw new HttpError(405, "METHOD_NOT_ALLOWED", "روش درخواست مجاز نیست.");
    requireConfig(env); const rb = getRubika(env); await rb.assertInternal(request.headers); const b = await readJson(request);
    if (p === "/api/internal/rubika/consume") return ok(await rb.consume(b.code, b.chatId));
    if (p === "/api/internal/rubika/verify-chat") return ok(await rb.verifyChat(b.chatId));
    if (p === "/api/internal/rubika/chat-stopped") return ok(await rb.chatStopped(b.chatId));
    throw new HttpError(404, "NOT_FOUND", "مسیر یافت نشد.");
  }

  // ورود با رمز ثابت عمداً و برای همیشه حذف شده؛ پاسخ صریح برای کلاینت‌های قدیمی (هرگز نشست صادر نمی‌کند)
  if (p === "/api/session") throw new HttpError(403, "PASSCODE_LOGIN_DISABLED", "ورود با رمز ثابت حذف شده است؛ با شماره موبایل و کد پیامکی وارد شوید.");
  if (p === "/api/health" && m === "GET") return ok({ status: "ok" }); // عمداً بدون جزئیات و بدون نیاز به نشست

  const rootEnv = env; // env سراسری (بدون فضای کاربر) برای داده‌های اتصال روبیکا
  const uid = await requireSession(request, env);
  env = userEnv(env, uid); // از اینجا به بعد، env فقط متعلق به همین کاربر است

  // ---- اتصال حساب روبیکا (فقط کاربر واردشده؛ همه چیز بر اساس uid نشست) ----
  if (p === "/api/rubika/status" && m === "GET") return ok(await getRubika(rootEnv).status(uid));
  if (p === "/api/rubika/link/start" && m === "POST") return ok(await getRubika(rootEnv).startLink(uid, request.headers.get("CF-Connecting-IP") || "unknown"));
  if (p === "/api/rubika/disconnect" && m === "POST") return ok(await getRubika(rootEnv).disconnect(uid));

  await ensureKey(env);

  if (p === "/api/connect" && m === "POST") {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown"; const rl = { key: "connect:" + ip, max: 10, windowMs: 15 * 60000 };
    const rlu = { key: "connect-u:" + env.__uid, max: 10, windowMs: 15 * 60000 };
    for (const r of [rl, rlu]) { const c = await store(env, "/rl/check", r); if (c.blocked) throw new HttpError(429, "TOO_MANY_ATTEMPTS", "تعداد تلاش‌های اتصال زیاد است؛ بعداً دوباره امتحان کنید.", { retryAfter: c.retryAfterSec }); await store(env, "/rl/fail", r); }
    if (!isStrongSecret(env.VAULT_SECRET)) throw new HttpError(503, "VAULT_NOT_CONFIGURED", "ذخیره‌ی کلید غیرفعال است: مدیر سرور باید VAULT_SECRET (حداقل ۳۲ کاراکتر، جدا از SESSION_SECRET) را تنظیم کند. هیچ کلیدی ذخیره نشد.");
    const key = String((await readJson(request)).apiKey || "").trim();
    if (key.length < 8 || key.length > 400 || /\s/.test(key)) throw new HttpError(400, "INVALID_KEY", "قالب کلید API معتبر نیست (بدون فاصله، حداقل ۸ و حداکثر ۴۰۰ کاراکتر).");
    let balances;
    try { balances = normalizeBalances(await wallex(env, "/v1/account/balances", { auth: true, apiKey: key })); } // درخواست واقعی به والکس با همین کلید
    catch (e) {
      if (e && e.code === "UPSTREAM_AUTH") throw new HttpError(400, "BAD_API_KEY", "والکس این کلید را نپذیرفت. " + e.message);
      throw e;
    }
    const savedAt = new Date().toISOString(); const hint = key.slice(-4);
    await store(env, "/kv/put", { key: "secret:wallex", value: { sealed: await seal(await deriveUserSecret(env.VAULT_SECRET, env.__uid), key, vaultAad(env)), savedAt, hint } });
    await store(env, "/idx/add", { name: "keyed", id: env.__uid });
    Object.assign(vaultOf(env), { loaded: true, key, source: "ui", savedAt, hint, corrupt: false }); memoClear("");
    return ok({ connected: true, source: "ui", hint, assets: balances.filter((b) => b.total > 0).length });
  }
  if (p === "/api/disconnect" && m === "POST") {
    const live = (await store(env, "/kv/get", { key: "eng:trades" })).value || [];
    if (live.some((t) => t.mode === "live" && ["open", "holding", "closing", "pending_entry", "needs_review"].includes(t.status)))
      throw new HttpError(409, "OPEN_LIVE_POSITIONS", "موقعیت واقعی باز یا نامشخص وجود دارد؛ با حذف کلید، حد سود/ضرر آن‌ها پایش نمی‌شود. ابتدا آن‌ها را ببندید.");
    await store(env, "/kv/put", { key: "secret:wallex", value: null }); await store(env, "/idx/remove", { name: "keyed", id: env.__uid }); vaults.delete(env); memoClear(um(env, "")); memoClear(""); await ensureKey(env);
    const v = vaultOf(env); return ok({ connected: !!v.key, source: v.source });
  }

  if (p === "/api/trading" || p.startsWith("/api/trading/")) {
    const sub = p.slice("/api/trading".length) || "/";
    const body = m === "GET" || m === "DELETE" ? {} : await readJson(request);
    return ok(await getTrading(env).handle(m, sub, url.searchParams, body));
  }
  if (p === "/api/session/check" && m === "GET") { const v = vaultOf(env); return ok({ authenticated: true, exchangeKeyConfigured: !!v.key, serverIp: env.PUBLIC_SERVER_IP || null, keySource: v.source, keyHint: v.key ? v.hint : null, keyConnectedAt: v.savedAt, keyUnreadable: v.corrupt && !v.key, keyUnreadableReason: v.corrupt && !v.key ? v.corruptReason : null, vaultStatus: v.corrupt && !v.key ? "unreadable" : v.key && v.secretUsed && v.secretUsed !== "current" ? "needs_rotation" : "ok", canStoreKey: isStrongSecret(env.VAULT_SECRET), tradingEnabled: tradingState(env).enabled }); }
  if (p === "/api/market" && m === "GET") { const r = await getMarketCoins(env); return ok(r.data, { missing: r.missing, total: r.total, priceSources: r.priceSources, note: r.note, stale: r.stale, staleReason: r.stale ? r.reason : undefined }, r.t); }
  let mt;
  if ((mt = p.match(/^\/api\/history\/([a-z0-9]+)$/)) && m === "GET") {
    const range = url.searchParams.get("range") || "30d"; if (!RANGE_DAYS[range]) throw new HttpError(400, "BAD_RANGE", "بازه نامعتبر است.");
    return ok(await getHistory(env, mt[1], RANGE_DAYS[range]), { range });
  }
  if (p === "/api/sparklines" && m === "GET") {
    const known = await knownCoinIds(env); const ids = (url.searchParams.get("ids") || "").split(",").filter((x) => known.has(x)).slice(0, 12);
    const out = await memo(`spark:${ids.join(",")}`, 30 * 60000, async () => {
      const res = {};
      for (const id of ids) { // ترتیبی؛ با اولین خطا متوقف می‌شود تا موج درخواست ساخته نشود
        try { const h = await getHistory(env, id, 14); if (h.length > 1) res[id] = h.slice(-14); } catch (e) { break; }
      }
      return res;
    });
    return ok(out);
  }
  if ((mt = p.match(/^\/api\/orderbook\/([a-z0-9]+)$/)) && m === "GET") return ok(await getOrderbook(env, mt[1]));
  if (p === "/api/wallets" && m === "GET") return ok(await buildAssets(env));
  if (p === "/api/portfolio" && m === "GET") { const r = await buildPortfolio(env, { snapshot: true }); return ok(r.summary, r.meta); }
  if (p === "/api/portfolio/history" && m === "GET") {
    const range = url.searchParams.get("range") || "7d"; if (!RANGE_DAYS[range]) throw new HttpError(400, "BAD_RANGE", "بازه نامعتبر است.");
    if (!env.STORE) return ok([], { available: false, note: "ذخیره‌سازی تنظیم نشده است." });
    const { snaps } = await store(env, "/snap/list"); const since = Date.now() - RANGE_DAYS[range] * 86400000;
    return ok(snaps.filter((s) => s.t >= since).map((s) => ({ t: new Date(s.t).toISOString(), v: s.v })),
      { available: true, collectedSince: snaps[0] ? new Date(snaps[0].t).toISOString() : null, note: "نوبیتکس تاریخچه ارزش پرتفو ارائه نمی‌کند؛ این نمودار فقط از نمونه‌هایی ساخته می‌شود که این سرور ذخیره کرده است." });
  }
  if (p === "/api/orders/open" && m === "GET") return ok((await fetchOpenOrders(env)).map((o) => orderToRow(o, true)));
  if (p === "/api/orders/history" && m === "GET") return ok((await fetchOpenOrders(env)).map((o) => orderToRow(o, true)), { note: "مستندات والکس endpoint تاریخچه‌ی سفارش‌ها را مشخص نکرده؛ فقط سفارش‌های باز نمایش داده می‌شوند." });
  if (p === "/api/profile" && m === "GET") { await assertKey(env); return ok(normalizeProfile(await memo(um(env, "profile"), 60000, () => wallex(env, "/v1/account/profile", { auth: true }))));  }
  if (p === "/api/trade/config" && m === "GET") { const ts = tradingState(env); return ok({ tradingEnabled: ts.enabled, reasons: ts.reasons, maxOrderValueIrt: ts.cap, markets: [...(await knownCoinIds(env))].map((id) => ({ id, name: coinName(id) })) }); }
  if (p === "/api/trade/preview" && m === "POST") return ok(await tradePreview(env, await readJson(request)));
  if (p === "/api/trade/submit" && m === "POST") return ok(await tradeSubmit(env, await readJson(request)));
  if (p === "/api/trade/status" && m === "POST") {
    const b = await readJson(request); if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(b.id || ""))) throw new HttpError(400, "BAD_ID", "شناسه سفارش نامعتبر است.");
    return ok(orderToRow(await verifyOrder(env, String(b.id))));
  }
  throw new HttpError(404, "NOT_FOUND", "مسیر یافت نشد.");
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    try { return withHeaders(await route(request, env, ctx, url), cors); }
    catch (e) { return withHeaders(errorResponse(e), cors); }
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(takeSnapshot(env).catch(() => {})); },
  // تیک موتور معاملاتی؛ server.js هر چند ثانیه صدا می‌زند (خود موتور فواصل را رعایت می‌کند)
  async btcTick(event, env, ctx) {
    if (!env.STORE || btcLoopBusy) return; btcLoopBusy = true;
    try { await forEachKeyedUser(env, async (u) => { await ensureKey(u); if (currentKey(u)) await getTrading(u).btcTick(); }); }
    catch (e) { console.error("btc tick:", e && e.message); } finally { btcLoopBusy = false; }
  },
  async engineTick(event, env, ctx) {
    if (!env.STORE || engineLoopBusy) return; engineLoopBusy = true;
    try { await forEachKeyedUser(env, async (u) => { await ensureKey(u); if (currentKey(u)) await getTrading(u).tick(); }); }
    catch (e) { console.error("engine tick:", e && e.message); } finally { engineLoopBusy = false; }
  },
};

