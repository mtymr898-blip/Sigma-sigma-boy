// تست‌های موتور با صرافی «جعلی» در حافظه. هیچ شبکه‌ای و هیچ سفارش واقعی‌ای در کار نیست.
import test from "node:test";
import assert from "node:assert/strict";
import { createTrading, LIVE_CONFIRM_PHRASE, hashId } from "../src/trading.js";
import { analyzeCandles, aggregateCandles, DEFAULT_SETTINGS } from "../src/engine.js";

const H = 3600000;
class HttpError extends Error { constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; } }
const COINS = [{ id: "btc", name: "بیت‌کوین" }, { id: "eth", name: "اتریوم" }, { id: "usdt", name: "تتر" }];
const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
const decimalStr = (n, dp = 8) => { let s = Number(n).toFixed(dp); if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, ""); return s; };
const priceOf = (m) => { const st = m && m.stats; if (!st) return null; const l = num(st.lastPrice); if (l > 0) return { price: l, source: "last" }; return null; };

// داده‌ی ثابت: کندل ۱ساعته‌ی ساختگی با بذر مشخص؛ ۴ساعته از تجمیع آن ساخته می‌شود (همان مسیر موتور)
const H4 = 4 * H;
function walk(n, drift, vol, seed) {
  let s = seed >>> 0; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const t0 = Math.floor(Date.UTC(2026, 0, 1) / H4) * H4; let p = 1_000_000_000; const out = [];
  for (let i = 0; i < n; i++) { const o = p, c = o * (1 + drift + (rnd() - 0.5) * 2 * vol); out.push({ t: t0 + i * H, o, h: Math.max(o, c) * (1 + rnd() * vol * 0.5), l: Math.min(o, c) * (1 - rnd() * vol * 0.5), c, v: (50 + rnd() * 100) * (rnd() < 0.1 ? 5 : 1) }); p = c; } // گاهی جهش حجم، تا فیلتر ۱٫۵× فرصت برقرارشدن داشته باشد
  return out;
}
const series = walk(2400, 0.0004, 0.006, 42);
const META = { hasOhlc: true, hasVolume: true };
// k = تعداد کندل ۱ساعته‌ی بسته‌شده؛ فقط مرزهای ۴ساعته (لحظه‌ی بسته‌شدن یک کندل ۴ساعته)
const analyzeAt = (k, settings, opts = {}) => { const p = series.slice(0, k); return analyzeCandles(aggregateCandles(p, H4), META, settings, { nowMs: p[k - 1].t + H, candles1h: p, meta1h: META, ...opts }); };
const boundaries = () => { const out = []; for (let k = 300; k < series.length; k++) if ((series[k - 1].t + H) % H4 === 0) out.push(k); return out; };
function findBuy() { for (const k of boundaries()) if (analyzeAt(k, { ...DEFAULT_SETTINGS, coins: ["btc"] }).signal === "buy") return k; throw new Error("no buy"); }
const BUY_K = findBuy();

function setup({ envExtra = {}, k = BUY_K, liveBehavior } = {}) {
  const kvMap = new Map();
  const st = { k, now: series[k - 1].t + H, price: series[k - 1].c, stale: false, calls: [], balances: { tmn: 5_000_000, btc: 0, eth: 0 }, liveBehavior: liveBehavior || "ok" };
  const env = { TRADING_ENABLED: "false", AUTO_TRADING_ENABLED: "false", MAX_ORDER_VALUE_IRT: "1000000", WALLEX_API_KEY: "", ...envExtra };
  const tradingState = () => { const reasons = []; if (env.TRADING_ENABLED !== "true") reasons.push("DISABLED"); const cap = Number(env.MAX_ORDER_VALUE_IRT); if (!(cap > 0)) reasons.push("NO_CAP"); if (!env.WALLEX_API_KEY) reasons.push("NO_TOKEN"); return { enabled: reasons.length === 0, reasons, cap: cap > 0 ? cap : null }; };
  const sym = () => ({ BTCTMN: { stats: { lastPrice: st.price, bidPrice: st.price * 0.9995, askPrice: st.price * 1.0005 }, stepSize: 6, tickSize: 0, minQty: 0.00001, minNotional: 10000 },
    ETHTMN: { stats: { lastPrice: st.price, bidPrice: st.price * 0.9995, askPrice: st.price * 1.0005 }, stepSize: 6, tickSize: 0, minQty: 0.00001, minNotional: 10000 } });
  const deps = {
    env, HttpError, hasStore: true, coins: COINS, tmnSymbol: (id) => `${id.toUpperCase()}TMN`, priceOf, num, decimalStr, tradingState, now: () => st.now,
    kv: { get: async (k2) => (kvMap.has(k2) ? structuredClone(kvMap.get(k2)) : null), put: async (k2, v) => { kvMap.set(k2, structuredClone(v)); } },
    getMarkets: async () => ({ sym: sym(), stale: st.stale, t: st.now }),
    fetchOhlc: async () => ({ candles: series.slice(0, st.k), meta: { hasOhlc: true, hasVolume: true } }),
    getBalances: async () => Object.entries(st.balances).map(([cur, v]) => ({ cur, total: v, locked: 0, available: v })),
    placeLiveOrder: async (o) => {
      st.calls.push(o);
      if (st.liveBehavior === "unknown") throw new HttpError(504, "UNKNOWN_OUTCOME", "نامشخص");
      if (st.liveBehavior === "rejected") throw new HttpError(422, "ORDER_REJECTED", "رد شد");
      if (st.liveBehavior === "unverified") return { accepted: true, orderId: "X1", clientOrderId: o.id, verified: false, fill: null };
      const px = st.price * (o.side === "buy" ? 1.0005 : 0.9995); const q = Number(o.amount);
      return { accepted: true, orderId: "W" + st.calls.length, clientOrderId: o.id, verified: true, fill: { status: "FILLED", active: false, matched: q, amount: q, execPrice: px, execSum: px * q } };
    },
  };
  kvMap.set("eng:settings", { ...DEFAULT_SETTINGS, coins: ["btc"] }); // یک ارز، تا شمارش معاملات در تست‌ها ساده بماند
  const tr = createTrading(deps);
  const api = (method, sub, body = {}, q = new URLSearchParams()) => tr.handle(method, sub, q, body);
  return { tr, api, st, env, kvMap };
}
const LIVE_ENV = { TRADING_ENABLED: "true", AUTO_TRADING_ENABLED: "true", WALLEX_API_KEY: "test-key" };
async function goLive(S) { await S.api("POST", "/mode", { mode: "live", confirm: LIVE_CONFIRM_PHRASE, ack: true }); return S.api("POST", "/start"); }

test("پیش‌فرض: حالت پیشنهاد؛ سیگنال ثبت می‌شود ولی هیچ سفارش/معامله‌ای ساخته نمی‌شود", async () => {
  const S = setup(); const status = await S.api("GET", "/status");
  assert.equal(status.mode, "suggest"); assert.equal(status.live.serverUnlocked, false);
  await S.tr.tick({ forceAnalysis: true });
  const sig = await S.api("GET", "/signals"); const buy = sig.items.find((x) => x.signal === "buy");
  assert.ok(buy, "سیگنال خرید ثبت شود"); assert.equal(buy.status, "suggested");
  assert.ok(buy.stop < buy.entry && buy.takeProfit === null && buy.reasons.length && buy.scoreNote);
  assert.equal((await S.api("GET", "/trades")).total, 0); assert.equal(S.st.calls.length, 0);
});

test("حالت واقعی: بدون تنظیمات سرور و بدون تأیید صریح قفل است", async () => {
  const S = setup();
  await assert.rejects(S.api("POST", "/mode", { mode: "live", confirm: LIVE_CONFIRM_PHRASE, ack: true }), (e) => e.code === "LIVE_LOCKED_BY_SERVER");
  const S2 = setup({ envExtra: LIVE_ENV });
  await assert.rejects(S2.api("POST", "/mode", { mode: "live" }), (e) => e.code === "CONFIRM_REQUIRED");
  await assert.rejects(S2.api("POST", "/mode", { mode: "live", confirm: "yes", ack: true }), (e) => e.code === "CONFIRM_REQUIRED");
  await assert.rejects(S2.api("POST", "/mode", { mode: "live", confirm: LIVE_CONFIRM_PHRASE }), (e) => e.code === "CONFIRM_REQUIRED");
  assert.equal(S2.st.calls.length, 0);
  // فقط یکی از دو کلید سرور کافی نیست
  const S3 = setup({ envExtra: { ...LIVE_ENV, AUTO_TRADING_ENABLED: "false" } });
  await assert.rejects(S3.api("POST", "/mode", { mode: "live", confirm: LIVE_CONFIRM_PHRASE, ack: true }), (e) => e.code === "LIVE_LOCKED_BY_SERVER");
});

test("Live: پس از تأیید صریح سفارش بازار با شناسه‌ی یکتا ارسال و پس از تأیید اجرا ثبت می‌شود؛ تکرار ممنوع", async () => {
  const S = setup({ envExtra: LIVE_ENV }); await goLive(S);
  await S.tr.tick({ forceAnalysis: true });
  assert.equal(S.st.calls.length, 1); const c = S.st.calls[0];
  assert.equal(c.side, "buy"); assert.match(c.id, /^ae[a-z0-9]{14}$/); assert.equal(c.isExit, false);
  const tr = (await S.api("GET", "/trades")).items[0]; assert.equal(tr.mode, "live"); assert.equal(tr.status, "open"); assert.equal(tr.entry.verified, true); assert.equal(tr.entry.priceSource, "exchange");
  S.st.now += 60_000; await S.tr.tick({ forceAnalysis: true }); await S.tr.tick({ forceAnalysis: true });
  assert.equal(S.st.calls.length, 1, "سفارش دوم نباید ارسال شود");
});

test("Live: خروج (حد ضرر) با isExit=true و بدون وابستگی به سقف مبلغ سفارش انجام می‌شود", async () => {
  const S = setup({ envExtra: LIVE_ENV }); await goLive(S); await S.tr.tick({ forceAnalysis: true });
  const tr = (await S.api("GET", "/trades")).items[0]; S.st.balances.btc = Number(tr.entry.qty);
  S.st.price = tr.stop * 0.97; S.st.now += 60_000; await S.tr.tick();
  const sell = S.st.calls.find((x) => x.side === "sell"); assert.ok(sell); assert.equal(sell.isExit, true); assert.match(sell.id, /^ax/);
  const done = (await S.api("GET", "/trades")).items[0]; assert.equal(done.status, "closed"); assert.ok(done.pnlIrt < 0);
});

test("Live: نتیجه‌ی نامشخص → معامله «نیازمند بررسی»، موتور متوقف، هیچ سفارش بعدی و تغییر حالتی ممکن نیست", async () => {
  const S = setup({ envExtra: LIVE_ENV, liveBehavior: "unknown" }); await goLive(S); await S.tr.tick({ forceAnalysis: true });
  const tr = (await S.api("GET", "/trades")).items[0]; assert.equal(tr.status, "needs_review");
  const status = await S.api("GET", "/status"); assert.equal(status.running, false); assert.equal(status.counts.needsReview, 1);
  S.st.now += 3 * H; S.st.k += 1; await S.tr.tick({ forceAnalysis: true }); assert.equal(S.st.calls.length, 1);
  await assert.rejects(S.api("POST", "/mode", { mode: "suggest" }), (e) => e.code === "OPEN_POSITIONS_OTHER_MODE");
  await assert.rejects(S.api("POST", "/trades", { coinId: "btc", amountIrt: 100000, stop: 1, requestId: "abcdefgh1" }));
});

test("Live: اجرای تأییدنشده هم «نیازمند بررسی» است و به‌عنوان موفقیت ثبت نمی‌شود", async () => {
  const S = setup({ envExtra: LIVE_ENV, liveBehavior: "unverified" }); await goLive(S); await S.tr.tick({ forceAnalysis: true });
  const tr = (await S.api("GET", "/trades")).items[0]; assert.equal(tr.status, "needs_review"); assert.equal(tr.entry.verified, false);
});

test("Live: رد قطعی سفارش → هیچ معامله‌ی باز نمی‌ماند و سیگنال blocked می‌شود", async () => {
  const S = setup({ envExtra: LIVE_ENV, liveBehavior: "rejected" }); await goLive(S); await S.tr.tick({ forceAnalysis: true });
  assert.equal((await S.api("GET", "/trades")).total, 0);
  const sg = (await S.api("GET", "/signals")).items.find((x) => x.signal === "buy"); assert.equal(sg.status, "blocked");
});

test("توقف اضطراری: ورود جدید متوقف؛ حالت واقعی غیرمسلح؛ موقعیت باز ناگهانی بسته نمی‌شود؛ حد ضرر (سیاست manage) ادامه دارد", async () => {
  const S = setup({ envExtra: LIVE_ENV }); await goLive(S); await S.tr.tick({ forceAnalysis: true });
  const tr = (await S.api("GET", "/trades")).items[0]; S.st.balances.btc = Number(tr.entry.qty);
  const r = await S.api("POST", "/emergency-stop", { reason: "تست" });
  assert.equal(r.killed, true); assert.equal(r.openPositions.length, 1); assert.equal((await S.api("GET", "/trades")).items[0].status, "open");
  const s1 = await S.api("GET", "/status"); assert.equal(s1.killed, true); assert.equal(s1.running, false); assert.equal(s1.live.confirmed, false);
  await assert.rejects(S.api("POST", "/start"), (e) => e.code === "KILL_SWITCH_ACTIVE");
  S.st.now += 60_000; await S.tr.tick({ forceAnalysis: true }); assert.equal(S.st.calls.length, 1, "ورود جدید نباید باشد");
  S.st.price = tr.stop * 0.97; S.st.now += 60_000; await S.tr.tick(); // پایش حد ضرر طبق سیاست manage
  assert.equal((await S.api("GET", "/trades")).items[0].status, "closed");
  await S.api("POST", "/emergency-stop/clear", { confirm: true });
  await assert.rejects(S.api("POST", "/start"), (e) => e.code === "LIVE_NOT_CONFIRMED"); // حالت واقعی باید دوباره تأیید شود
});

test("بازیابی پس از ری‌استارت: سفارش در حال ارسال «نیازمند بررسی» می‌شود و موتور متوقف می‌ماند", async () => {
  const S = setup({ envExtra: LIVE_ENV });
  S.kvMap.set("eng:ctl", { mode: "live", running: true, killed: false, liveConfirmedAt: "2026-10-14T00:00:00.000Z" });
  S.kvMap.set("eng:trades", [{ id: "tX", mode: "live", kind: "strategy", coinId: "btc", status: "pending_entry", warnings: [], entry: { qty: "1", costIrt: 1000, feeIrt: 3 } }]);
  await S.tr.tick(); // اولین تماس پس از «بوت»
  assert.equal(S.kvMap.get("eng:trades")[0].status, "needs_review");
  assert.equal((await S.api("GET", "/status")).running, false); assert.equal(S.st.calls.length, 0);
});

test("تنظیمات: اعتبارسنجی سمت سرور و سقف سرور", async () => {
  const S = setup();
  await assert.rejects(S.api("PUT", "/settings", { maxDrawdownPct: 500 }), (e) => e.code === "INVALID_SETTINGS");
  await assert.rejects(S.api("PUT", "/settings", { maxOrderIrt: 1_500_000, capitalIrt: 3_000_000, maxTotalExposureIrt: 2_000_000 }), (e) => /سقف سرور/.test(e.message));
  const ok = await S.api("PUT", "/settings", { maxOrderIrt: 300_000 }); assert.equal(ok.settings.maxOrderIrt, 300_000);
});

test("hashId: قطعی و مناسب client_id", () => { assert.equal(hashId("a"), hashId("a")); assert.notEqual(hashId("a"), hashId("b")); assert.match("ae" + hashId("x"), /^[A-Za-z0-9]{16}$/); });

test("فید (گفتگوی فقط‌خواندنی) در حالت پیشنهاد: پیشنهاد خرید با مقدار، دلیل، برنامه‌ی فروش و عمل «برو به خرید»", async () => {
  const S = setup(); await S.tr.tick({ forceAnalysis: true });
  const f = await S.api("GET", "/feed"); assert.equal(f.mode, "suggest");
  const m = f.messages.find((x) => x.kind === "suggestion"); assert.ok(m, "پیشنهاد خرید باید در فید باشد");
  assert.equal(m.important, true); assert.match(m.title, /پیشنهاد خرید BTC/);
  assert.equal(m.action.type, "trade"); assert.equal(m.action.side, "buy"); assert.ok(Number(m.action.qty) > 0); assert.ok(Number(m.action.price) > 0);
  assert.ok(m.action.amountIrt <= 500_000, "مبلغ از سقف هر معامله بیشتر نباشد");
  assert.ok(m.sellPlan.length >= 3 && m.sellPlan.some((x) => /حد سود/.test(x)) && m.sellPlan.some((x) => /حد ضرر/.test(x)));
  assert.ok(m.lines.some((x) => /چقدر بخرید/.test(x))); assert.ok(m.notes.some((x) => /احتمال واقعی/.test(x)));
  assert.equal(S.st.calls.length, 0);
  await assert.rejects(S.api("POST", "/feed", {}), (e) => e.code === "NOT_FOUND"); // فید فقط خواندنی است
});

test("فید: مقدار پیشنهادی به موجودی تومانی کاربر محدود می‌شود", async () => {
  const S = setup({ envExtra: { WALLEX_API_KEY: "k" } }); S.st.balances.tmn = 100_000; await S.tr.tick({ forceAnalysis: true });
  const m = (await S.api("GET", "/feed")).messages.find((x) => x.kind === "suggestion");
  assert.ok(m.action.amountIrt <= 100_000 * 0.98 + 1); assert.ok(m.notes.some((x) => /موجودی تومانی/.test(x)));
});

// ---------- sellExternal: «حالت خودکار» همان فروشی را اجرا کند که «حالت پیشنهاد» می‌گوید ----------
function findSell() { for (const k of boundaries()) if (analyzeAt(k, { ...DEFAULT_SETTINGS, coins: ["btc"] }, { holding: true }).signal === "sell") return k; return -1; }
const SELL_K = findSell();

test("sellExternal=true: سیگنال فروش، موجودی کیف پول (بدون موقعیت مدیریت‌شده) را در حالت واقعی می‌فروشد", async () => {
  assert.ok(SELL_K > 0, "داده‌ی تست سیگنال فروش دارد");
  const S = setup({ envExtra: LIVE_ENV, k: SELL_K }); S.st.balances.btc = 10;
  await S.api("PUT", "/settings", { sellExternal: true }); await goLive(S);
  await S.tr.tick({ forceAnalysis: true });
  const sells = S.st.calls.filter((x) => x.side === "sell"); assert.equal(sells.length, 1); assert.equal(sells[0].isExit, true); assert.equal(Number(sells[0].amount), 10);
  const sg = (await S.api("GET", "/signals")).items.find((x) => x.signal === "sell"); assert.equal(sg.status, "executed");
  S.st.now += 60_000; await S.tr.tick({ forceAnalysis: true });
  assert.equal(S.st.calls.filter((x) => x.side === "sell").length, 1, "تکرار نباید سفارش دوم بسازد");
});

test("sellExternal=false (پیش‌فرض): موجودی کیف پول در حالت واقعی فروخته نمی‌شود (رفتار قبلی)", async () => {
  const S = setup({ envExtra: LIVE_ENV, k: SELL_K }); S.st.balances.btc = 10; await goLive(S);
  await S.tr.tick({ forceAnalysis: true });
  assert.equal(S.st.calls.filter((x) => x.side === "sell").length, 0);
});

test("sellExternal=true: توقف اضطراری/موتور خاموش → فروش انجام نمی‌شود", async () => {
  const S = setup({ envExtra: LIVE_ENV, k: SELL_K }); S.st.balances.btc = 10;
  await S.api("PUT", "/settings", { sellExternal: true }); await goLive(S); await S.api("POST", "/stop");
  await S.tr.tick({ forceAnalysis: true });
  assert.equal(S.st.calls.filter((x) => x.side === "sell").length, 0);
});

// ---------- حالت «بیتکوین» (نگهبان ۱ثانیه‌ای) ----------


// ---------- قوانین استراتژی جدید (trend_breakout_atr_v2) در مسیر زنده ----------
test("خرید زنده: حجم بر اساس ریسک ۰٫۵٪؛ حد ضرر اولیه ۲×ATR؛ بدون حد سود؛ اطلاعات ورود ذخیره می‌شود", async () => {
  const S = setup({ envExtra: LIVE_ENV }); await goLive(S); await S.tr.tick({ forceAnalysis: true });
  const tr = (await S.api("GET", "/trades")).items[0]; assert.equal(tr.kind, "strategy"); assert.equal(tr.takeProfit, null); assert.equal(tr.trailing, true);
  assert.ok(Math.abs(tr.stop - (Number(tr.entry.price) - 2 * tr.atr)) < 1e-3 * tr.atr, "حد ضرر = ورود − ۲×ATR"); assert.equal(tr.initialStop, tr.stop);
  const risk = (Number(tr.entry.price) - tr.stop) * Number(tr.entry.qty); // باید ≈ ۰٫۵٪ از ۲٬۰۰۰٬۰۰۰ = ۱۰٬۰۰۰ تومان (یا کمتر اگر سقف مبلغ مانع شود)
  assert.ok(risk <= 10_000 * 1.02, "ریسک از ۰٫۵٪ سرمایه بیشتر نیست: " + risk); assert.ok(Number(tr.entry.costIrt) <= 500_000);
  assert.ok(tr.context && tr.context.atr > 0 && tr.context.emaTrend > 0 && "htfRsi" in tr.context && "volRatio" in tr.context);
});

test("حد ضرر متحرک: با بالا رفتن قیمت بالا می‌رود و با افت قیمت هرگز پایین نمی‌آید؛ بدون خروج زمانی", async () => {
  const S = setup({ envExtra: LIVE_ENV }); await goLive(S); await S.tr.tick({ forceAnalysis: true });
  let tr = (await S.api("GET", "/trades")).items[0]; const stop0 = tr.stop, atr = tr.atr; S.st.balances.btc = Number(tr.entry.qty);
  S.st.price = Number(tr.entry.price) + 6 * atr; S.st.now += 60_000; await S.tr.tick(); tr = (await S.api("GET", "/trades")).items[0];
  assert.ok(tr.stop > stop0, "حد ضرر بالا رفت"); assert.ok(Math.abs(tr.stop - (tr.highWater - 3 * atr)) < 1e-3 * atr, "= بالاترین قیمت − ۳×ATR"); const stop1 = tr.stop;
  S.st.price = tr.highWater - 1.5 * atr; S.st.now += 60_000; await S.tr.tick(); tr = (await S.api("GET", "/trades")).items[0];
  assert.equal(tr.status, "open"); assert.equal(tr.stop, stop1, "حد ضرر پایین نیامد");
  S.st.now += 200 * H; S.st.price = tr.highWater - 1.5 * atr; await S.tr.tick(); assert.equal((await S.api("GET", "/trades")).items[0].status, "open", "بعد از ۲۰۰ ساعت هم بدون دلیل نمی‌فروشد");
  S.st.price = stop1 * 0.99; S.st.now += 60_000; await S.tr.tick(); const done = (await S.api("GET", "/trades")).items[0]; assert.equal(done.status, "closed"); assert.equal(done.exitReason, "stop");
  assert.ok(Number.isFinite(done.grossPnlIrt) && done.feesIrt > 0 && done.pnlIrt < done.grossPnlIrt, "سود خالص = ناخالص − کارمزدها");
});

test("سه زیان پیاپی: خرید جدید ۲۴ ساعت مسدود می‌شود", async () => {
  const S = setup({ envExtra: LIVE_ENV }); const lossT = (h) => ({ id: "tL" + h, mode: "live", kind: "strategy", coinId: "eth", status: "closed", pnlIrt: -500, closedAt: new Date(S.st.now - h * H).toISOString(), openedAt: new Date(S.st.now - (h + 5) * H).toISOString(), entry: { qty: "1", costIrt: 1000, feeIrt: 3, price: 1 }, exit: {} });
  S.kvMap.set("eng:trades", [lossT(10), lossT(6), lossT(2)]);
  await goLive(S); await S.tr.tick({ forceAnalysis: true });
  assert.equal(S.st.calls.length, 0); const sg = (await S.api("GET", "/signals")).items.find((x) => x.signal === "buy");
  assert.equal(sg.status, "blocked"); assert.match(sg.statusNote, /زیان‌ده‌ی پیاپی/);
});

test("سیگنال خرید کهنه (بیش از ۴۵ دقیقه بعد از بسته‌شدن کندل) سفارش نمی‌سازد", async () => {
  const S = setup({ envExtra: LIVE_ENV }); S.st.now += 2 * H; await goLive(S); await S.tr.tick({ forceAnalysis: true });
  assert.equal(S.st.calls.length, 0); assert.ok(!(await S.api("GET", "/signals")).items.some((x) => x.signal === "buy"));
});

test("حالت بیتکوین/نگهبان وجود ندارد: حالت btc رد می‌شود و مسیر /btc ناشناخته است", async () => {
  const S = setup({ envExtra: LIVE_ENV }); assert.equal(typeof S.tr.btcTick, "undefined");
  await assert.rejects(S.api("POST", "/mode", { mode: "btc", confirm: LIVE_CONFIRM_PHRASE, ack: true }), (e) => e.code === "INVALID_MODE");
  await assert.rejects(S.api("GET", "/btc"));
});

test("حالت قدیمی btc در دیتای ذخیره‌شده → به حالت ایمن (suggest) و متوقف برمی‌گردد", async () => {
  const S = setup({ envExtra: LIVE_ENV }); S.kvMap.set("eng:ctl", { mode: "btc", running: true, killed: false, liveConfirmedAt: "x" });
  await S.tr.tick(); const st = await S.api("GET", "/status"); assert.equal(st.mode, "suggest"); assert.equal(st.running, false); assert.equal(S.st.calls.length, 0);
});

test("مهاجرت: تنظیمات ذخیره‌شده‌ی نسخه‌ی قبلی (کلیدهای قدیمی) پاک‌سازی می‌شود و فعال‌سازی خودکار خطا نمی‌دهد", async () => {
  const S = setup({ envExtra: LIVE_ENV });
  S.kvMap.set("eng:settings", { strategy: "ema_rsi_atr_v1", timeframe: "1h", coins: ["btc"], capitalIrt: 3_000_000, maxOrderIrt: 400_000, maxTotalExposureIrt: 1_000_000, maxDailyLossIrt: 50_000, autoBuy: false,
    minScore: 70, minRR: 1.5, takeProfitAtrMult: 3, trailingStop: true, maxHoldHours: 48, btcStepIrt: 5000, btcMaxOrdersPerDay: 1500, feePct: 0.35, params: { emaFast: 20, emaSlow: 50, rsiBuyMin: 50, rsiBuyMax: 70, rsiExit: 45, volMin: 1, crossLookback: 3 } });
  const got = await S.api("GET", "/settings"); const s = got.settings || got;
  for (const k of ["minScore", "minRR", "takeProfitAtrMult", "trailingStop", "maxHoldHours", "btcStepIrt", "btcMaxOrdersPerDay"]) assert.ok(!(k in s), k);
  assert.equal(s.strategy, "trend_breakout_atr_v2"); assert.equal(s.timeframe, "4h"); assert.equal(s.feePct, 0.25); assert.equal(s.params.emaTrend, 200); assert.ok(!("emaFast" in s.params));
  assert.equal(s.capitalIrt, 3_000_000); assert.equal(s.maxOrderIrt, 400_000); assert.equal(s.autoBuy, false); assert.deepEqual(s.coins, ["btc"]);
  await S.api("PUT", "/settings", s); // همان چیزی که فرانت پس می‌فرستد
});
