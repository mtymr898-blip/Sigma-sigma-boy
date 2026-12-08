// ===================================================================
// src/engine.js — هسته‌ی خالص موتور معاملاتی (بدون شبکه، بدون دیسک)
// -------------------------------------------------------------------
// • اندیکاتورها: EMA / RSI / ATR / میانگین حجم
// • استراتژی: trend_breakout_atr_v2 (دنبال‌کردن روند + شکست مقاومت + مدیریت ریسک با ATR)
//     روند: EMA200 چهارساعته | ورود: شکست سقف ۲۰ کندل | تأیید: EMA50 و RSI یک‌ساعته + حجم
//     خروج: حد ضرر ۲×ATR، حد ضرر متحرک ۳×ATR، یا بسته‌شدن زیر کف ۱۰ کندل قبلی
//   سودآوری این استراتژی اثبات‌شده نیست؛ فقط بک‌تست و Paper/آزمایش کوچک می‌تواند نشان دهد.
// • دروازه‌ی مدیریت ریسک — هیچ سیگنالی نمی‌تواند آن را دور بزند
// • اعتبارسنجی تنظیمات سمت سرور
// • بک‌تست کندل‌به‌کندل با کارمزد و لغزش، بدون نشت اطلاعات آینده
// همه‌ی توابع این فایل خالص‌اند و با تست خودکار پوشش داده می‌شوند.
// ===================================================================

export const TF_MS = { "1h": 3600000, "4h": 14400000 };
export const PRIMARY_TF = "4h";   // تایم‌فریم تحلیل و سیگنال
export const HTF = "1h";          // تایم‌فریم تأیید
export const STRATEGIES = ["trend_breakout_atr_v2"];

export const DEFAULT_SETTINGS = {
  strategy: "trend_breakout_atr_v2",
  coins: ["btc", "eth"],
  timeframe: "4h",                // ثابت: این استراتژی فقط روی ۴ساعته تعریف شده است
  analysisIntervalSec: 300,       // فاصله‌ی اجرای تحلیل (سیگنال فقط روی کندل بسته‌شده)
  monitorIntervalSec: 30,         // فاصله‌ی پایش حد ضرر موقعیت‌های باز (قیمت لحظه‌ای)
  maxOpenTrades: 3,               // حداکثر ۳ معامله‌ی هم‌زمان روی ارزهای مختلف
  capitalIrt: 2_000_000,          // «کل سرمایه» برای محاسبه‌ی ریسک (تومان)
  maxOrderIrt: 500_000,           // سقف مبلغ هر معامله (سقف ایمنی روی حجم محاسبه‌شده)
  maxTotalExposureIrt: 1_500_000, // سقف مجموع موقعیت‌های باز
  riskPerTradePct: 0.5,           // حداکثر ریسک هر معامله (٪ سرمایه)
  maxTotalRiskPct: 1.5,           // سقف مجموع ریسک معاملات باز (٪ سرمایه)
  stopAtrMult: 2,                 // حد ضرر اولیه = ورود − ۲×ATR
  trailingAtrMult: 3,             // حد ضرر متحرک = بالاترین قیمت پس از ورود − ۳×ATR
  maxConsecutiveLosses: 3,        // بعد از این تعداد زیان پیاپی، خرید جدید متوقف می‌شود
  lossPauseHours: 24,             // مدت توقف خرید پس از زیان‌های پیاپی
  cooldownAfterExitHours: 4,      // بعد از فروش یک ارز، حداقل این مدت سیگنال جدید همان ارز بررسی نمی‌شود
  maxSignalLagMin: 45,            // سیگنال خرید فقط تا این تعداد دقیقه بعد از بسته‌شدن کندل معتبر است
  minEdgeMult: 2,                 // حرکت مورد انتظار (فاصله‌ی حد ضرر متحرک) باید حداقل این برابر هزینه‌ی رفت‌وبرگشت باشد
  maxDailyLossIrt: 100_000,
  maxDrawdownPct: 3,              // افت ۳٪ از اوج → معاملات جدید متوقف تا بررسی
  autoBuy: true,
  autoSell: true,
  sellExternal: false,            // true: سیگنال فروش، موجودی کیف پول (نه فقط موقعیت‌های خودِ موتور) را هم می‌فروشد
  feePct: 0.25,                   // کارمزد هر سمت (خرید و فروش)
  slippagePct: 0.1,               // لغزش/اسپرد فرضی هر سمت
  priceStaleSec: 90,
  onStop: "manage",               // manage: پایش حد ضرر ادامه دارد | freeze: هیچ اقدامی انجام نشود
  params: { emaTrend: 200, slopeBars: 5, breakoutLookback: 20, breakoutBufferPct: 0.1, exitLookback: 10, atrPeriod: 14, volPeriod: 20, volMult: 1.5, htfEma: 50, rsiPeriod: 14, rsiMin: 50, rsiMax: 75 },
};

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// ---------- مهاجرت تنظیمات ذخیره‌شده از نسخه‌های قبلی ----------
// تنظیمات قدیمی (استراتژی EMA/RSI قبلی، کلیدهای نگهبان بیتکوین، minScore، takeProfitAtrMult …) دیگر معتبر نیستند.
// نسخه‌ی قدیمی: پارامترهای استراتژی به پیش‌فرض‌های جدید برمی‌گردند و فقط انتخاب‌های ایمنی/سرمایه‌ی کاربر حفظ می‌شود.
// نسخه‌ی جدید: فقط کلیدهای ناشناخته حذف می‌شوند.
const KEEP_FROM_LEGACY = ["coins", "capitalIrt", "maxOrderIrt", "maxTotalExposureIrt", "maxDailyLossIrt", "autoBuy", "autoSell", "sellExternal", "onStop"];
export function migrateSettings(stored) {
  const out = structuredClone(DEFAULT_SETTINGS);
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return out;
  const legacy = stored.strategy !== STRATEGIES[0];
  if (legacy) {
    for (const k of KEEP_FROM_LEGACY) if (k in stored) out[k] = stored[k];
    const okCoins = Array.isArray(out.coins) && out.coins.length >= 1 && out.coins.length <= 10 && out.coins.every((c) => typeof c === "string");
    if (!okCoins) out.coins = [...DEFAULT_SETTINGS.coins];
    for (const k of ["autoBuy", "autoSell", "sellExternal"]) if (typeof out[k] !== "boolean") out[k] = DEFAULT_SETTINGS[k];
    if (!["manage", "freeze"].includes(out.onStop)) out.onStop = DEFAULT_SETTINGS.onStop;
    for (const k of ["capitalIrt", "maxOrderIrt", "maxTotalExposureIrt", "maxDailyLossIrt"]) { const [lo, hi] = NUM_RULES[k]; if (!Number.isFinite(out[k]) || out[k] < lo || out[k] > hi) out[k] = DEFAULT_SETTINGS[k]; }
  } else {
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (k !== "params" && k in stored) out[k] = stored[k];
    const P = stored.params && typeof stored.params === "object" ? stored.params : {};
    for (const k of Object.keys(DEFAULT_SETTINGS.params)) if (k in P) out.params[k] = P[k];
  }
  if (out.maxOrderIrt > out.capitalIrt || out.maxTotalExposureIrt > out.capitalIrt || out.maxOrderIrt > out.maxTotalExposureIrt) {
    out.capitalIrt = DEFAULT_SETTINGS.capitalIrt; out.maxOrderIrt = DEFAULT_SETTINGS.maxOrderIrt; out.maxTotalExposureIrt = DEFAULT_SETTINGS.maxTotalExposureIrt;
  }
  out.strategy = STRATEGIES[0]; out.timeframe = PRIMARY_TF;
  return out;
}

// ---------- اعتبارسنجی تنظیمات (سمت سرور؛ اعتبارسنجی فرانت کافی نیست) ----------
const NUM_RULES = {
  analysisIntervalSec: [60, 86400, true], monitorIntervalSec: [10, 600, true], maxOpenTrades: [1, 10, true],
  capitalIrt: [100_000, 1e12], maxOrderIrt: [50_000, 1e11], maxTotalExposureIrt: [50_000, 1e12],
  riskPerTradePct: [0.05, 5], maxTotalRiskPct: [0.1, 20], stopAtrMult: [0.5, 10], trailingAtrMult: [0.5, 10],
  maxConsecutiveLosses: [1, 20, true], lossPauseHours: [1, 720], cooldownAfterExitHours: [0, 168], maxSignalLagMin: [5, 230, true], minEdgeMult: [0, 10],
  maxDailyLossIrt: [1000, 1e12], maxDrawdownPct: [0.5, 50],
  feePct: [0, 2], slippagePct: [0, 2], priceStaleSec: [15, 600, true],
};
const PARAM_RULES = {
  emaTrend: [20, 400, true], slopeBars: [1, 50, true], breakoutLookback: [2, 100, true], breakoutBufferPct: [0, 5], exitLookback: [2, 100, true],
  atrPeriod: [2, 50, true], volPeriod: [2, 100, true], volMult: [0, 10], htfEma: [5, 200, true], rsiPeriod: [2, 50, true], rsiMin: [10, 90], rsiMax: [10, 95],
};
const BOOL_KEYS = ["autoBuy", "autoSell", "sellExternal"];

export function validateSettings(input, { current = DEFAULT_SETTINGS, allowedCoins = [], envCapIrt = null } = {}) {
  const errors = [];
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const s = structuredClone(current);
  s.params = { ...DEFAULT_SETTINGS.params, ...(current.params || {}) };
  const known = new Set([...Object.keys(NUM_RULES), ...BOOL_KEYS, "coins", "timeframe", "onStop", "strategy", "params"]);
  for (const k of Object.keys(src)) if (!known.has(k)) errors.push(`کلید ناشناخته: ${k}`);

  for (const [k, [min, max, int]] of Object.entries(NUM_RULES)) {
    if (!(k in src)) continue;
    const v = typeof src[k] === "string" && src[k].trim() === "" ? NaN : Number(src[k]);
    if (!Number.isFinite(v) || v < min || v > max || (int && !Number.isInteger(v))) errors.push(`${k}: باید ${int ? "عدد صحیح" : "عدد"} بین ${min} و ${max} باشد.`);
    else s[k] = v;
  }
  for (const k of BOOL_KEYS) if (k in src) { if (typeof src[k] !== "boolean") errors.push(`${k}: باید true یا false باشد.`); else s[k] = src[k]; }
  if ("timeframe" in src && src.timeframe !== PRIMARY_TF) errors.push(`timeframe: این استراتژی فقط روی ${PRIMARY_TF} کار می‌کند.`);
  s.timeframe = PRIMARY_TF;
  if ("onStop" in src) { if (!["manage", "freeze"].includes(src.onStop)) errors.push("onStop: فقط manage یا freeze مجاز است."); else s.onStop = src.onStop; }
  if ("strategy" in src) { if (!STRATEGIES.includes(src.strategy)) errors.push("strategy: استراتژی ناشناخته است."); else s.strategy = src.strategy; }
  s.strategy = STRATEGIES.includes(s.strategy) ? s.strategy : STRATEGIES[0];
  if ("coins" in src) {
    const list = Array.isArray(src.coins) ? [...new Set(src.coins.map((c) => String(c).toLowerCase()))] : null;
    if (!list || !list.length || list.length > 10) errors.push("coins: فهرست ۱ تا ۱۰ ارز لازم است.");
    else if (list.some((c) => !allowedCoins.includes(c))) errors.push(`coins: ارز غیرمجاز در فهرست (مجاز: ${allowedCoins.join(", ")}).`);
    else s.coins = list;
  }
  if ("params" in src) {
    if (!src.params || typeof src.params !== "object" || Array.isArray(src.params)) errors.push("params: باید شیء باشد.");
    else for (const [k, v0] of Object.entries(src.params)) {
      const r = PARAM_RULES[k]; if (!r) { errors.push(`params.${k}: ناشناخته است.`); continue; }
      const v = Number(v0); if (!Number.isFinite(v) || v < r[0] || v > r[1] || (r[2] && !Number.isInteger(v))) errors.push(`params.${k}: باید بین ${r[0]} و ${r[1]} باشد.`); else s.params[k] = v;
    }
  }
  if (!errors.length) {
    const P = s.params;
    if (P.rsiMin >= P.rsiMax) errors.push("params: rsiMin باید کوچک‌تر از rsiMax باشد.");
    if (s.maxOrderIrt > s.capitalIrt) errors.push("maxOrderIrt نباید از capitalIrt بیشتر باشد.");
    if (s.maxTotalExposureIrt > s.capitalIrt) errors.push("maxTotalExposureIrt نباید از capitalIrt بیشتر باشد.");
    if (s.maxOrderIrt > s.maxTotalExposureIrt) errors.push("maxOrderIrt نباید از maxTotalExposureIrt بیشتر باشد.");
    if (envCapIrt && s.maxOrderIrt > envCapIrt) errors.push(`maxOrderIrt از سقف سرور (MAX_ORDER_VALUE_IRT=${envCapIrt}) بیشتر است.`);
    if (s.riskPerTradePct > s.maxTotalRiskPct) errors.push("riskPerTradePct نباید از maxTotalRiskPct بیشتر باشد.");
  }
  return { ok: errors.length === 0, settings: s, errors };
}

// ---------- اندیکاتورها ----------
export function emaSeries(values, n) {
  const out = new Array(values.length).fill(null);
  if (values.length < n) return out;
  let sum = 0; for (let i = 0; i < n; i++) sum += values[i];
  let prev = sum / n; out[n - 1] = prev; const k = 2 / (n + 1);
  for (let i = n; i < values.length; i++) { prev = values[i] * k + prev * (1 - k); out[i] = prev; }
  return out;
}
export function smaSeries(values, n) {
  const out = new Array(values.length).fill(null); let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]; if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}
// RSI با هموارسازی Wilder
export function rsiSeries(closes, n) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= n) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) { const d = closes[i] - closes[i - 1]; if (d >= 0) g += d; else l -= d; }
  let ag = g / n, al = l / n;
  const val = () => (ag === 0 && al === 0 ? 50 : al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  out[n] = val();
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (n - 1) + Math.max(d, 0)) / n; al = (al * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = val();
  }
  return out;
}
// ATR با هموارسازی Wilder
export function atrSeries(candles, n) {
  const out = new Array(candles.length).fill(null);
  if (candles.length <= n) return out;
  const tr = candles.map((c, i) => (i === 0 ? c.h - c.l : Math.max(c.h - c.l, Math.abs(c.h - candles[i - 1].c), Math.abs(c.l - candles[i - 1].c))));
  let a = 0; for (let i = 1; i <= n; i++) a += tr[i];
  a /= n; out[n] = a;
  for (let i = n + 1; i < candles.length; i++) { a = (a * (n - 1) + tr[i]) / n; out[i] = a; }
  return out;
}


// تجمیع کندل‌های ۱ساعته به تایم‌فریم بزرگ‌تر (فقط بازه‌های کامل)
export function aggregateCandles(candles1h, tfMs) {
  const per = tfMs / TF_MS["1h"]; const m = new Map();
  for (const k of candles1h) {
    const b = Math.floor(k.t / tfMs) * tfMs; const g = m.get(b);
    if (!g) m.set(b, { t: b, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, n: 1 });
    else { g.h = Math.max(g.h, k.h); g.l = Math.min(g.l, k.l); g.c = k.c; g.v = g.v + k.v; g.n++; }
  }
  return [...m.values()].filter((g) => g.n === per).sort((a, b) => a.t - b.t).map(({ n, ...rest }) => rest);
}

export function computeSeries(candles, P) {
  const close = candles.map((c) => c.c);
  const vol = candles.map((c) => c.v);
  const hasVolume = vol.every(isNum) && vol.some((v) => v > 0);
  return { close, emaT: emaSeries(close, P.emaTrend), atr: atrSeries(candles, P.atrPeriod), volSma: hasVolume ? smaSeries(vol, P.volPeriod) : candles.map(() => null), hasVolume };
}
export function computeHtfSeries(candles1h, P) {
  const close = candles1h.map((c) => c.c);
  return { close, ema: emaSeries(close, P.htfEma), rsi: rsiSeries(close, P.rsiPeriod) };
}
// آخرین کندل ۱ساعته‌ای که تا closeMs کاملاً بسته شده (بدون نگاه به آینده)
export function htfAt(H, candles1h, closeMs) {
  const lim = closeMs - TF_MS["1h"]; let lo = 0, hi = candles1h.length - 1, j = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (candles1h[mid].t <= lim) { j = mid; lo = mid + 1; } else hi = mid - 1; }
  if (j < 0 || !isNum(H.ema[j]) || !isNum(H.rsi[j])) return null;
  return { idx: j, t: candles1h[j].t, close: H.close[j], ema: H.ema[j], rsi: H.rsi[j] };
}

export const warmupBars = (P) => Math.max(P.emaTrend + P.slopeBars, P.breakoutLookback, P.exitLookback, P.atrPeriod, P.volPeriod) + 2;
export const MIN_BARS_4H = 250; // برای دقت EMA200

// ---------- اعتبار داده ----------
export function assessData(candles, meta, tfMs, nowMs, minBars) {
  const issues = [];
  if (!candles.length) issues.push("هیچ کندلی دریافت نشد.");
  else {
    if (candles.length < minBars) issues.push(`داده ناکافی: ${candles.length} کندل (حداقل ${minBars} لازم است).`);
    const ageMs = nowMs - (candles[candles.length - 1].t + tfMs);
    if (ageMs > 2 * tfMs) issues.push("آخرین کندل قدیمی است (داده تازه نیست).");
    let gaps = 0; const from = Math.max(1, candles.length - minBars);
    for (let i = from; i < candles.length; i++) if (candles[i].t - candles[i - 1].t > 1.5 * tfMs) gaps++;
    if (gaps > 2) issues.push(`${gaps} فاصله‌ی زمانی در داده‌ی اخیر وجود دارد.`);
  }
  const warnings = [];
  if (meta && meta.hasOhlc === false) warnings.push("والکس فقط قیمت بسته‌شدن داد (بدون high/low)؛ ATR، سقف/کف کندل‌ها و بررسی داخل‌کندلی دقیق نیست.");
  if (meta && meta.hasVolume === false) warnings.push("داده‌ی حجم کندل در پاسخ والکس نبود؛ فیلتر حجم غیرفعال شد و در گزارش معامله ثبت می‌شود.");
  return { ok: issues.length === 0, issues, warnings, bars: candles.length, lastCandleAt: candles.length ? new Date(candles[candles.length - 1].t).toISOString() : null,
    hasOhlc: !(meta && meta.hasOhlc === false), hasVolume: !(meta && meta.hasVolume === false) };
}

export const SCORE_NOTE = "امتیاز = نسبت وزنی شرایط برقرارشده‌ی قوانین استراتژی (۰ تا ۱۰۰). خرید فقط وقتی انجام می‌شود که همه‌ی شرط‌های الزامی هم‌زمان برقرار باشند؛ این عدد احتمال واقعی موفقیت نیست.";

// ---------- ارزیابی سیگنال در یک اندیس مشخص (فقط با داده تا همان اندیس) ----------
// htf: خروجی htfAt (وضعیت ۱ساعته در لحظه‌ی بسته‌شدن همین کندل)، یا null
// lagMin: چند دقیقه از بسته‌شدن کندل گذشته؛ null یعنی محدودیت زمانی ندارد (بک‌تست)
export function evaluateAt(S, candles, i, settings, { holding = false, price = null, htf = null, lagMin = null } = {}) {
  const P = settings.params;
  const c = S.close[i], et = S.emaT[i], etPrev = S.emaT[i - P.slopeBars], a = S.atr[i];
  if (i < Math.max(P.breakoutLookback, P.exitLookback, P.slopeBars) + 1 || ![c, et, etPrev, a].every(isNum) || a <= 0) return { ready: false };
  let resistance = -Infinity, lowest = Infinity;
  for (let k = 1; k <= P.breakoutLookback; k++) resistance = Math.max(resistance, candles[i - k].h);   // کندل فعلی در سقف لحاظ نمی‌شود
  for (let k = 1; k <= P.exitLookback; k++) lowest = Math.min(lowest, candles[i - k].l);
  const hasVol = S.hasVolume && isNum(S.volSma[i - 1]) && S.volSma[i - 1] > 0;             // میانگین ۲۰ کندل قبل از کندل فعلی
  const volRatio = hasVol ? candles[i].v / S.volSma[i - 1] : null;
  const entry = isNum(price) && price > 0 ? price : c;
  const stop = entry - settings.stopAtrMult * a;
  const roundTripPct = 2 * settings.feePct + 2 * settings.slippagePct;
  const expectedMovePct = ((settings.trailingAtrMult * a) / entry) * 100;
  const needPct = settings.minEdgeMult * roundTripPct;
  const buffer = 1 + P.breakoutBufferPct / 100;
  const breakoutPct = resistance > 0 ? (c / resistance - 1) * 100 : null;
  const conds = [
    { key: "above_ema", w: 15, required: true, ok: c > et, label: `قیمت بسته‌شدن ۴ساعته بالاتر از EMA${P.emaTrend}` },
    { key: "ema_slope", w: 10, required: true, ok: et > etPrev, label: `EMA${P.emaTrend} از ${P.slopeBars} کندل قبل بالاتر است (شیب نزولی ندارد)` },
    { key: "breakout", w: 15, required: true, ok: c > resistance, label: `بسته‌شدن بالاتر از سقف ${P.breakoutLookback} کندل قبلی` },
    { key: "buffer", w: 10, required: true, ok: c >= resistance * buffer, label: `حداقل ${P.breakoutBufferPct}٪ بالاتر از مقاومت (فیلتر شکست کاذب)` },
    { key: "htf_ema", w: 10, required: true, ok: htf ? htf.close > htf.ema : false, label: `قیمت ۱ساعته بالاتر از EMA${P.htfEma} یک‌ساعته${htf ? "" : " (داده‌ی ۱ساعته در دسترس نیست)"}` },
    { key: "htf_rsi", w: 15, required: true, ok: htf ? htf.rsi > P.rsiMin && htf.rsi < P.rsiMax : false, label: `RSI(${P.rsiPeriod}) یک‌ساعته بین ${P.rsiMin} و ${P.rsiMax}` },
    { key: "volume", w: 15, required: true, ok: hasVol ? volRatio >= P.volMult : null, label: hasVol ? `حجم کندل شکست حداقل ${P.volMult} برابر میانگین ${P.volPeriod} کندل قبل` : "فیلتر حجم غیرفعال است (داده‌ی حجم موجود نیست)" },
    { key: "edge", w: 10, required: true, ok: expectedMovePct >= needPct, label: `سود احتمالی نسبت به هزینه کافی است (حرکت ${expectedMovePct.toFixed(2)}٪ ≥ ${settings.minEdgeMult}× هزینه‌ی رفت‌وبرگشت ${roundTripPct.toFixed(2)}٪)` },
  ];
  const evald = conds.filter((x) => x.ok !== null);
  const score = Math.round((100 * evald.filter((x) => x.ok).reduce((s, x) => s + x.w, 0)) / evald.reduce((s, x) => s + x.w, 0));
  const fresh = lagMin === null || lagMin <= settings.maxSignalLagMin;
  const buyOk = conds.filter((x) => x.required).every((x) => x.ok !== false);
  const exitReasons = [];
  if (c < lowest) exitReasons.push(`قیمت بسته‌شدن ۴ساعته پایین‌تر از کمترین قیمت ${P.exitLookback} کندل قبلی بسته شد (شکست روند).`);
  let signal = "none"; const reasons = [];
  if (holding && exitReasons.length) { signal = "sell"; reasons.push(...exitReasons); }
  else if (!holding && buyOk && fresh) {
    signal = "buy"; reasons.push(...conds.filter((x) => x.ok).map((x) => x.label));
    if (!hasVol) reasons.push("⚠️ فیلتر حجم غیرفعال بود (داده‌ی حجم از والکس نیامد)؛ ورود بدون تأیید حجم.");
  }
  else if (!holding && buyOk && !fresh) reasons.push(`همه‌ی شرط‌ها برقرار است ولی ${Math.round(lagMin)} دقیقه از بسته‌شدن کندل گذشته (حداکثر ${settings.maxSignalLagMin}) — سیگنال کهنه است.`);
  else if (holding) reasons.push("موقعیت باز است و شرط خروج (شکست کف کندل‌های قبلی) برقرار نیست.");
  else reasons.push("عدم معامله؛ شرط‌های ناقص: " + conds.filter((x) => x.required && x.ok === false).map((x) => x.label).join(" | "));
  return { ready: true, signal, trend: c > et && et > etPrev ? "up" : c < et ? "down" : "sideways", score, scoreNote: SCORE_NOTE, conditions: conds.map(({ key, label, ok, w }) => ({ key, label, ok, weight: w })),
    indicators: { close: c, emaTrend: et, emaTrendPrev: etPrev, resistance, breakoutPct, lowestExit: lowest, atr: a, volRatio, htfClose: htf ? htf.close : null, htfEma: htf ? htf.ema : null, htfRsi: htf ? htf.rsi : null, roundTripCostPct: roundTripPct, expectedMovePct },
    entry, stop, takeProfit: null, rr: null, riskPct: stop > 0 ? ((entry - stop) / entry) * 100 : null, volumeFilterActive: hasVol, reasons, exitReasons };
}

// ---------- تحلیل یک ارز (آخرین کندل ۴ساعته‌ی بسته‌شده) ----------
export function analyzeCandles(candles, meta, settings, { holding = false, price = null, nowMs = Date.now(), candles1h = [], meta1h = null } = {}) {
  const tfMs = TF_MS[PRIMARY_TF];
  const closed = candles.filter((c) => c.t + tfMs <= nowMs); // کندل در حال تشکیل هرگز استفاده نمی‌شود
  const data = assessData(closed, meta, tfMs, nowMs, Math.max(warmupBars(settings.params), MIN_BARS_4H));
  const base = { analyzedAt: new Date(nowMs).toISOString(), timeframe: PRIMARY_TF, strategy: settings.strategy, dataQuality: data, signal: "none", scoreNote: SCORE_NOTE };
  if (!data.ok) return { ...base, reasons: ["داده برای تحلیل معتبر نیست: " + data.issues.join(" ")] };
  const S = computeSeries(closed, settings.params); const i = closed.length - 1;
  const closed1h = candles1h.filter((c) => c.t + TF_MS[HTF] <= nowMs);
  const H = computeHtfSeries(closed1h, settings.params);
  const closeMs = closed[i].t + tfMs;
  const htf = htfAt(H, closed1h, closeMs);
  if (meta1h && meta1h.hasOhlc === false) data.warnings.push("کندل ۱ساعته فقط قیمت بسته‌شدن دارد؛ EMA و RSI یک‌ساعته از همین قیمت‌ها محاسبه شد.");
  const lagMin = (nowMs - closeMs) / 60000;
  const ev = evaluateAt(S, closed, i, settings, { holding, price, htf, lagMin });
  if (!ev.ready) return { ...base, reasons: ["اندیکاتورها هنوز آماده نیستند."] };
  const first = Math.max(0, closed.length - 1 - Math.round(86400000 / tfMs));
  const changePct = closed[first].c > 0 ? ((closed[i].c / closed[first].c) - 1) * 100 : null;
  return { ...base, ...ev, candleT: closed[i].t, changePct24h: changePct, entry: ev.entry, price: isNum(price) ? price : closed[i].c };
}

// ---------- ارزیابی نتیجه‌ی بعدی یک سیگنال خرید (فقط حد ضرر اولیه؛ حد سود ندارد) ----------
export function evaluateSignalOutcome(sig, candles, tfMs, maxBars = 48) {
  if (!sig || sig.signal !== "buy" || !isNum(sig.stop)) return { status: "n/a" };
  const after = candles.filter((c) => c.t > sig.candleT && c.t + tfMs <= Date.now() + 1).slice(0, maxBars);
  for (const c of after) if (c.l <= sig.stop) return { status: "stop", pct: ((sig.stop / sig.entry) - 1) * 100, at: new Date(c.t).toISOString() };
  if (after.length >= maxBars) return { status: "expired", pct: ((after[after.length - 1].c / sig.entry) - 1) * 100, at: new Date(after[after.length - 1].t).toISOString() };
  return { status: "pending" };
}

// ---------- حجم خرید بر اساس ریسک ----------
// Risk Amount = سرمایه × ٪ریسک ؛ Position Size = Risk Amount / (Entry − Stop) ؛ سپس سقف‌های مبلغ/موجودی/مجموع موقعیت‌ها
export function sizePosition({ capitalIrt, riskPct, entry, stop, maxOrderIrt, freeIrt = Infinity, exposureLeftIrt = Infinity, feePct = 0 }) {
  if (!(capitalIrt > 0) || !(entry > 0) || !(stop > 0) || !(stop < entry)) return { ok: false, error: "ورودی نامعتبر برای محاسبه‌ی حجم." };
  const riskAmountIrt = capitalIrt * (riskPct / 100);
  const qty = riskAmountIrt / (entry - stop);
  const wantedIrt = qty * entry;
  const caps = [["maxOrderIrt", maxOrderIrt], ["freeBalance", freeIrt / (1 + feePct / 100)], ["exposureLeft", exposureLeftIrt]];
  let amountIrt = wantedIrt, limitedBy = null;
  for (const [name, v] of caps) if (Number.isFinite(v) && v < amountIrt) { amountIrt = v; limitedBy = name; }
  const actualRiskIrt = amountIrt > 0 ? (amountIrt / entry) * (entry - stop) : 0;
  return { ok: amountIrt > 0, riskAmountIrt, wantedIrt, amountIrt, actualRiskIrt, limitedBy };
}

// ---------- قوانین ورود مربوط به تاریخچه‌ی معاملات ----------
// closedTrades: معاملات بسته‌شده‌ی استراتژی (با pnlIrt, closedAt, coinId)؛ openTrades: معاملات باز (entry.price, entry.qty, stop)
export function entryGuards({ nowMs, coinId, signalCloseMs, closedTrades, openTrades, newRiskIrt, settings: s }) {
  const f = []; const ts = (x) => Date.parse(x.closedAt);
  const sorted = closedTrades.filter((x) => Number.isFinite(x.pnlIrt) && x.closedAt).sort((a, b) => ts(a) - ts(b));
  let streak = 0; for (let k = sorted.length - 1; k >= 0 && sorted[k].pnlIrt < 0; k--) streak++;
  if (streak >= s.maxConsecutiveLosses) {
    const until = ts(sorted[sorted.length - 1]) + s.lossPauseHours * 3600000;
    if (nowMs < until) f.push({ code: "CONSECUTIVE_LOSSES", message: `${streak} معامله‌ی زیان‌ده‌ی پیاپی؛ خرید جدید تا ${new Date(until).toISOString()} متوقف است.` });
  }
  const last = sorted.filter((x) => x.coinId === coinId).pop();
  if (last && s.cooldownAfterExitHours > 0) {
    const gap = (signalCloseMs ?? nowMs) - ts(last); const tol = 15 * 60000; // تحلیل هر چند دقیقه یک‌بار اجرا می‌شود؛ ۱۵ دقیقه تلورانس
    if (gap < s.cooldownAfterExitHours * 3600000 - tol) f.push({ code: "EXIT_COOLDOWN", message: `کمتر از ${s.cooldownAfterExitHours} ساعت از فروش قبلی ${coinId.toUpperCase()} گذشته است.` });
  }
  const openRisk = openTrades.reduce((a, x) => a + Math.max(0, Number(x.entry.price) - (x.stop ?? 0)) * Number(x.entry.qty), 0); // با بالا رفتن حد ضرر، ریسک کم می‌شود
  const cap = s.capitalIrt * (s.maxTotalRiskPct / 100);
  if (openRisk + newRiskIrt > cap + 1e-6) f.push({ code: "TOTAL_RISK", message: `مجموع ریسک معاملات باز (${Math.round(openRisk + newRiskIrt)}) از ${s.maxTotalRiskPct}٪ سرمایه (${Math.round(cap)}) بیشتر می‌شود.` });
  return { ok: f.length === 0, failures: f, openRiskIrt: openRisk, consecutiveLosses: streak };
}

// ---------- دروازه‌ی مدیریت ریسک ----------
// ورودی c: kind("entry"|"exit"), mode, settings, coinId, liveUnlocked, keyConfigured, killed, running,
//   price{value,stale,ageSec}, order{qty,estimateIrt,step,minQty,minNotional,amountDecimals},
//   balance{availableIrt,availableCoin}, openTrades, exposureIrt, dailyLossIrt, drawdownPct, duplicate{exists,unknownState}
export function evaluateRisk(c) {
  const f = []; const add = (code, message) => f.push({ code, message });
  const s = c.settings; const entry = c.kind === "entry"; const o = c.order || {};
  // ۱ و ۲: حالت واقعی و اتصال حساب
  if (c.mode === "live") {
    if (!c.liveUnlocked) add("LIVE_NOT_ENABLED", "حالت معامله‌ی واقعی صریحاً فعال نشده است (تنظیمات سرور و تأیید کاربر).");
    if (!c.keyConfigured) add("NO_ACCOUNT", "کلید API والکس تنظیم نشده یا حساب متصل نیست.");
  }
  if (entry && c.killed) add("KILL_SWITCH", "توقف اضطراری فعال است؛ معامله‌ی جدید مجاز نیست.");
  if (entry && !c.running) add("ENGINE_NOT_RUNNING", "موتور متوقف است.");
  // ۳: قیمت معتبر و تازه
  const pv = c.price && c.price.value;
  if (!(pv > 0)) add("NO_PRICE", "قیمت معتبر بازار در دسترس نیست.");
  else if (c.price.stale || c.price.ageSec > s.priceStaleSec) add("STALE_PRICE", "قیمت بازار قدیمی است.");
  // ۴: فهرست مجاز (فقط ورود)
  if (entry && !s.coins.includes(c.coinId)) add("SYMBOL_NOT_ALLOWED", "این ارز در فهرست مجاز معامله‌ی خودکار نیست.");
  // ۱۱ و ۱۲: حداقل/حداکثر و دقت صرافی
  const qty = Number(o.qty);
  if (!(qty > 0)) add("BAD_QTY", "مقدار سفارش نامعتبر یا صفر است.");
  else {
    if (o.minQty > 0 && qty < o.minQty) add("BELOW_MIN_QTY", `مقدار سفارش کمتر از حداقل صرافی (${o.minQty}) است.`);
    if (o.minNotional > 0 && o.estimateIrt < o.minNotional) add("BELOW_MIN_NOTIONAL", `ارزش سفارش کمتر از حداقل صرافی (${o.minNotional}) است.`);
    if (Number.isFinite(o.step) && String(o.qtyStr || "").split(".")[1]?.length > o.step) add("BAD_PRECISION", `دقت مقدار سفارش بیش از ${o.step} رقم اعشار است.`);
  }
  // ۶: سقف مبلغ (خروج برای کاهش ریسک مستثنی است)
  if (entry && o.estimateIrt > s.maxOrderIrt) add("ORDER_OVER_CAP", `مبلغ سفارش از سقف هر معامله (${s.maxOrderIrt}) بیشتر است.`);
  // ۵: موجودی
  if (entry) { if (!(c.balance && c.balance.availableIrt >= o.estimateIrt * (1 + s.feePct / 100))) add("INSUFFICIENT_BALANCE", "موجودی تومانی کافی نیست."); }
  else if (!(c.balance && c.balance.availableCoin > 0)) add("INSUFFICIENT_BALANCE", "موجودی ارز برای فروش کافی نیست.");
  if (entry) {
    // ۷ تا ۹: سقف‌های موقعیت، زیان روزانه، افت سرمایه
    if (c.openTrades >= s.maxOpenTrades) add("MAX_OPEN_TRADES", "به سقف تعداد معاملات باز رسیده‌ایم.");
    if (c.exposureIrt + o.estimateIrt > s.maxTotalExposureIrt) add("MAX_EXPOSURE", "مجموع موقعیت‌های باز از سقف مجاز بیشتر می‌شود.");
    if (c.dailyLossIrt >= s.maxDailyLossIrt) add("DAILY_LOSS_LIMIT", "سقف زیان روزانه نقض شده است.");
    if (c.drawdownPct >= s.maxDrawdownPct) add("MAX_DRAWDOWN", "سقف افت سرمایه نقض شده است.");
  }
  // ۱۰: سفارش تکراری یا نتیجه‌ی نامشخص
  if (c.duplicate && c.duplicate.exists) add("DUPLICATE_ORDER", "سفارش مشابه/تکراری قبلاً ثبت شده است.");
  if (c.duplicate && c.duplicate.unknownState) add("UNKNOWN_ORDER_STATE", "سفارشی با نتیجه‌ی نامشخص وجود دارد؛ ابتدا باید بررسی دستی شود.");
  return { ok: f.length === 0, failures: f };
}


// ---------- بک‌تست ----------
function metricsOf(trades, yearsSpan = null) {
  const n = trades.length; const wins = trades.filter((t) => t.retPct > 0), losses = trades.filter((t) => t.retPct <= 0);
  const grossW = wins.reduce((s, t) => s + t.retPct, 0), grossL = -losses.reduce((s, t) => s + t.retPct, 0);
  let eq = 1, peak = 1, mdd = 0;
  for (const t of trades) { eq *= 1 + t.retPct / 100; peak = Math.max(peak, eq); mdd = Math.max(mdd, (peak - eq) / peak * 100); }
  const mean = n ? trades.reduce((s, t) => s + t.retPct, 0) / n : null;
  const sd = n > 1 ? Math.sqrt(trades.reduce((s, t) => s + (t.retPct - mean) ** 2, 0) / (n - 1)) : null;
  const perYear = yearsSpan > 0 ? n / yearsSpan : null;
  return { trades: n, wins: wins.length, winRatePct: n ? (wins.length / n) * 100 : null, netReturnPct: n ? (eq - 1) * 100 : 0,
    avgTradePct: mean, avgWinPct: wins.length ? grossW / wins.length : null, avgLossPct: losses.length ? -grossL / losses.length : null,
    profitFactor: grossL > 0 ? grossW / grossL : (grossW > 0 ? null : 0), maxDrawdownPct: mdd,
    sharpe: sd && sd > 0 && perYear ? (mean / sd) * Math.sqrt(perYear) : null, feesPaidPct: trades.reduce((s, t) => s + (t.feePct || 0), 0),
    note: "بازده و افت سرمایه بر پایه‌ی معاملات بسته‌شده و سهم هر معامله از سرمایه (حجم بر اساس ریسک) محاسبه شده؛ شارپ بر اساس بازده هر معامله و تعداد معامله در سال تخمین زده شده است." };
}

// candles: ۴ساعته | candles1h: ۱ساعته (برای فیلتر تأیید)
export function backtest(candles, candles1h, meta, settings, { splits = [0.6, 0.8] } = {}) {
  const P = settings.params; const tfMs = TF_MS[PRIMARY_TF]; const warm = Math.max(warmupBars(P), MIN_BARS_4H);
  const warnings = [];
  if (candles.length < warm + 30) return { ok: false, error: `داده‌ی تاریخی کافی نیست (${candles.length} کندل ۴ساعته؛ حداقل ${warm + 30} لازم است).` };
  if (meta && meta.hasOhlc === false) warnings.push("داده‌ی high/low وجود نداشت؛ سقف/کف کندل‌ها و حد ضرر داخل کندل دقیق نیست و نتایج قابل اتکا نیستند.");
  const volumeOff = !(meta && meta.hasVolume !== false) || !candles.every((c) => isNum(c.v));
  if (volumeOff) warnings.push("داده‌ی حجم وجود نداشت؛ فیلتر حجم در بک‌تست غیرفعال بود.");
  const S = computeSeries(candles, P); const H = computeHtfSeries(candles1h, P);
  const slip = settings.slippagePct / 100, fee = settings.feePct / 100, riskFrac = settings.riskPerTradePct / 100;
  const lossPauseBars = Math.ceil((settings.lossPauseHours * 3600000) / tfMs), cooldownBars = Math.ceil((settings.cooldownAfterExitHours * 3600000) / tfMs);
  const trades = []; let pos = null, pendEntry = null, pendExit = null, equity = 1, peakEq = 1, ddHaltAt = null, streak = 0, blockUntil = -1;
  const regimeOf = (idx) => { const a = idx - 1, b = a - 180; if (b < 0 || candles[b].c <= 0) return "unknown"; const ch = (candles[a].c / candles[b].c - 1) * 100; return ch > 10 ? "bull" : ch < -10 ? "bear" : "sideways"; };
  const close = (idx, px, reason, forced = false) => {
    const exitFill = px * (1 - slip); const cost = pos.entry * (1 + fee), proceeds = exitFill * (1 - fee);
    const posRet = proceeds / cost - 1, retEq = pos.frac * posRet; equity *= 1 + retEq; peakEq = Math.max(peakEq, equity);
    if (!ddHaltAt && (peakEq - equity) / peakEq * 100 >= settings.maxDrawdownPct) ddHaltAt = new Date(candles[idx].t).toISOString();
    trades.push({ entryIdx: pos.entryIdx, exitIdx: idx, entryAt: new Date(candles[pos.entryIdx].t).toISOString(), exitAt: new Date(candles[idx].t).toISOString(),
      entry: pos.entry, exit: exitFill, reason, forced, positionFrac: pos.frac, posRetPct: posRet * 100, retPct: retEq * 100, feePct: pos.frac * (fee + (exitFill / pos.entry) * fee) * 100,
      holdBars: idx - pos.entryIdx, regime: pos.regime, volumeFilter: !volumeOff });
    streak = retEq < 0 ? streak + 1 : 0;
    // سیگنال با بسته‌شدن کندل j فقط وقتی مجاز است که j > blockUntil باشد.
    // خروج با سیگنال در open کندل idx رخ می‌دهد؛ خروج با حد ضرر وسط کندل (زمان دقیق نامعلوم، پس محافظه‌کارانه).
    blockUntil = Math.max(blockUntil, reason === "stop" ? idx + cooldownBars - 1 : idx + cooldownBars - 2);
    if (streak >= settings.maxConsecutiveLosses) blockUntil = Math.max(blockUntil, idx + lossPauseBars - 1);
    pos = null;
  };
  for (let j = warm; j < candles.length; j++) {
    const k = candles[j]; let skipManage = false;
    if (pendEntry && !pos) { // ورود در open کندل بعد از سیگنال (بدون نگاه به آینده)
      const fill = k.o * (1 + slip), a = pendEntry.atr; const distFrac = (settings.stopAtrMult * a) / fill;
      pos = { entryIdx: j, entry: fill, stop: fill - settings.stopAtrMult * a, atr: a, high: fill, frac: Math.min(1, riskFrac / distFrac), regime: regimeOf(j) }; pendEntry = null;
    } else if (pendExit && pos) { close(j, k.o, pendExit); pendExit = null; skipManage = true; }
    if (pos && !skipManage) {
      if (pos.high > pos.entry) pos.stop = Math.max(pos.stop, pos.high - settings.trailingAtrMult * pos.atr); // حد ضرر هرگز پایین نمی‌آید
      if (k.o <= pos.stop) close(j, k.o, "stop");
      else if (k.l <= pos.stop) close(j, pos.stop, "stop");
      else pos.high = Math.max(pos.high, k.h);
    }
    if (j < candles.length - 1) { // سیگنال با بسته‌شدن کندل j
      const htf = htfAt(H, candles1h, k.t + tfMs);
      if (!pos && !pendEntry) { if (j > blockUntil) { const ev = evaluateAt(S, candles, j, settings, { holding: false, htf }); if (ev.ready && ev.signal === "buy") pendEntry = { atr: ev.indicators.atr }; } }
      else if (pos && !pendExit) { const ev = evaluateAt(S, candles, j, settings, { holding: true, htf }); if (ev.ready && ev.signal === "sell") pendExit = "signal"; }
    }
  }
  if (pos) close(candles.length - 1, candles[candles.length - 1].c, "end_of_data", true);
  const n = candles.length - warm; const cuts = [warm + Math.floor(n * splits[0]), warm + Math.floor(n * splits[1])];
  const years = (a, b) => Math.max(1e-9, ((candles[Math.min(b, candles.length - 1)].t - candles[a].t) / 86400000) / 365);
  const seg = (a, b) => metricsOf(trades.filter((t) => t.entryIdx >= a && t.entryIdx < b), years(a, b));
  const bh = (a, b) => (candles[a].c > 0 ? (candles[b].c / candles[a].c - 1) * 100 : null);
  const byRegime = {}; for (const r of ["bull", "bear", "sideways"]) byRegime[r] = metricsOf(trades.filter((t) => t.regime === r), null);
  const totalFees = trades.reduce((s, t) => s + t.feePct, 0);
  if (trades.length < 30) warnings.push(`تعداد معاملات (${trades.length}) برای نتیجه‌گیری آماری کم است؛ سودآوری اثبات نمی‌شود.`);
  if (candles.length < 6 * 365) warnings.push("بازه‌ی داده کمتر از ۱ سال است؛ شرایط مختلف بازار (صعودی/نزولی/خنثی) پوشش داده نشده است.");
  return { ok: true, bars: candles.length, from: new Date(candles[0].t).toISOString(), to: new Date(candles[candles.length - 1].t).toISOString(),
    development: { ...seg(warm, cuts[0]), from: new Date(candles[warm].t).toISOString() }, validation: { ...seg(cuts[0], cuts[1]), from: new Date(candles[cuts[0]].t).toISOString() },
    outOfSample: { ...seg(cuts[1], candles.length), from: new Date(candles[cuts[1]].t).toISOString() }, all: metricsOf(trades, years(warm, candles.length - 1)),
    byRegime, totalFeesPaidPct: totalFees, drawdownHaltWouldTriggerAt: ddHaltAt,
    buyAndHold: { allPct: bh(warm, candles.length - 1), outOfSamplePct: bh(cuts[1], candles.length - 1) },
    assumptions: [`ورود در open کندل بعد از سیگنال با لغزش ${settings.slippagePct}٪ و کارمزد ${settings.feePct}٪ برای هر سمت`, "سیگنال فقط از کندل ۴ساعته‌ی بسته‌شده و آخرین کندل ۱ساعته‌ی بسته‌شده تا همان لحظه ساخته می‌شود (بدون نگاه به آینده)",
      `حجم هر معامله: ریسک ${settings.riskPerTradePct}٪ سرمایه ÷ فاصله‌ی حد ضرر (حداکثر ۱۰۰٪ سرمایه)؛ یک ارز و یک موقعیت در هر زمان`, "حد ضرر داخل کندل با low بررسی می‌شود؛ حد ضرر متحرک فقط با بالاترین قیمت کندل‌های قبل به‌روز می‌شود",
      "پارامترها طبق مشخصات ثابت‌اند و بهینه‌سازی نشده‌اند؛ تقسیم ۶۰/۲۰/۲۰ فقط برای مقایسه‌ی عملکرد در بازه‌های مختلف است", "قانون توقف ۳٪ افت سرمایه در بک‌تست اعمال نشده؛ فقط زمان اولین نقض گزارش می‌شود",
      "قوانین سقف هم‌زمانی ۳ معامله و سقف مجموع ریسک در بک‌تست تک‌ارزی بی‌اثرند"], warnings, trades: trades.slice(-100) };
}
