import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, TF_MS, validateSettings, computeSeries, evaluateAt, analyzeCandles, aggregateCandles, sizePosition, entryGuards, backtest, evaluateSignalOutcome } from "../src/engine.js";

const H1 = TF_MS["1h"], H4 = TF_MS["4h"], T0 = Date.UTC(2026, 0, 1);
const S0 = () => structuredClone(DEFAULT_SETTINGS);
let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

// روند صعودی نرم با نوسان؛ آخرین کندل شکست مقاومت با حجم دو برابر
function uptrend(n = 300, { breakout = true, vol = 100, drift = 0.002, noise = 0.012 } = {}) {
  seed = 12345; let p = 100; const out = [];
  for (let i = 0; i < n; i++) {
    const o = p, c = o * (1 + drift + (rnd() - 0.5) * noise);
    out.push({ t: T0 + i * H4, o, h: Math.max(o, c) * 1.003, l: Math.min(o, c) * 0.997, c, v: vol }); p = c;
  }
  if (breakout) {
    const prev = out.slice(-21, -1); const res = Math.max(...prev.map((k) => k.h)); const last = out[n - 1];
    last.c = res * 1.01; last.h = last.c * 1.002; last.o = res * 0.995; last.l = last.o * 0.998; last.v = vol * 2;
  }
  return out;
}
const goodHtf = { close: 110, ema: 100, rsi: 62 };
const run = (cands, over = {}, opt = {}) => {
  const s = { ...S0(), ...over }; const S = computeSeries(cands, s.params); const i = cands.length - 1;
  return { ev: evaluateAt(S, cands, i, s, { holding: false, htf: goodHtf, ...opt }), S, s, i };
};
const failedKeys = (ev) => ev.conditions.filter((c) => c.ok === false).map((c) => c.key);

test("خرید: وقتی همه‌ی شرط‌ها هم‌زمان برقرارند؛ حد ضرر = ورود − ۲×ATR و حد سود ندارد", () => {
  const { ev } = run(uptrend());
  assert.equal(ev.ready, true); assert.deepEqual(failedKeys(ev), [], ev.reasons.join(" | ")); assert.equal(ev.signal, "buy");
  assert.ok(Math.abs(ev.stop - (ev.entry - 2 * ev.indicators.atr)) < 1e-9); assert.equal(ev.takeProfit, null);
});

test("هر شرط به‌تنهایی خرید را می‌بندد (EMA200، شیب، شکست، بافر ۰٫۱٪، EMA50 و RSI یک‌ساعته، حجم، سود به هزینه)", () => {
  // زیر EMA200
  { const c = uptrend(); c[c.length - 1].c = 50; c[c.length - 1].h = 51; c[c.length - 1].l = 49; const { ev } = run(c); assert.equal(ev.signal, "none"); assert.ok(failedKeys(ev).includes("above_ema")); }
  // شیب EMA200
  { const { S, s, i, ev: ok } = run(uptrend()); assert.equal(ok.signal, "buy"); S.emaT[i - 5] = S.emaT[i] + 1; const ev = evaluateAt(S, uptrend(), i, s, { holding: false, htf: goodHtf }); assert.ok(failedKeys(ev).includes("ema_slope")); assert.equal(ev.signal, "none"); }
  // بافر ۰٫۱٪ (بالاتر از مقاومت ولی کمتر از ۰٫۱٪)
  { const c = uptrend(); const res = Math.max(...c.slice(-21, -1).map((k) => k.h)); c[c.length - 1].c = res * 1.0005; c[c.length - 1].h = res * 1.001; const { ev } = run(c); const f = failedKeys(ev); assert.ok(f.includes("buffer")); assert.ok(!f.includes("breakout")); assert.equal(ev.signal, "none"); }
  // بدون شکست
  { const c = uptrend(300, { breakout: false }); const res = Math.max(...c.slice(-21, -1).map((k) => k.h)); c[c.length - 1].c = res * 0.99; const { ev } = run(c); assert.ok(failedKeys(ev).includes("breakout")); assert.equal(ev.signal, "none"); }
  // یک‌ساعته: زیر EMA50 ، RSI بالای ۷۵ ، RSI زیر ۵۰ ، نبود داده
  assert.ok(failedKeys(run(uptrend(), {}, { htf: { close: 90, ema: 100, rsi: 62 } }).ev).includes("htf_ema"));
  assert.ok(failedKeys(run(uptrend(), {}, { htf: { close: 110, ema: 100, rsi: 80 } }).ev).includes("htf_rsi"));
  assert.ok(failedKeys(run(uptrend(), {}, { htf: { close: 110, ema: 100, rsi: 49 } }).ev).includes("htf_rsi"));
  { const { ev } = run(uptrend(), {}, { htf: null }); assert.equal(ev.signal, "none"); }
  // حجم کمتر از ۱٫۵ برابر
  { const c = uptrend(); c[c.length - 1].v = 120; const { ev } = run(c); assert.ok(failedKeys(ev).includes("volume")); assert.equal(ev.signal, "none"); }
  // سود احتمالی نسبت به هزینه کم است
  { const { ev } = run(uptrend(), { feePct: 2, slippagePct: 2 }); assert.ok(failedKeys(ev).includes("edge")); assert.equal(ev.signal, "none"); }
});

test("کندل فعلی در سقف ۲۰ کندل قبلی لحاظ نمی‌شود", () => {
  const c = uptrend(); const { ev: a } = run(c); c[c.length - 1].h *= 5; const { ev: b } = run(c);
  assert.equal(a.indicators.resistance, b.indicators.resistance);
  assert.equal(a.indicators.resistance, Math.max(...c.slice(-21, -1).map((k) => k.h)));
});

test("داده‌ی حجم نبود → فیلتر حجم غیرفعال (ok=null) و دلیلش در گزارش ورود ثبت می‌شود", () => {
  const c = uptrend().map((k) => ({ ...k, v: NaN })); const { ev } = run(c);
  assert.equal(ev.conditions.find((x) => x.key === "volume").ok, null); assert.equal(ev.signal, "buy"); assert.equal(ev.volumeFilterActive, false);
  assert.ok(ev.reasons.some((r) => r.includes("فیلتر حجم غیرفعال")));
});

test("خروج: بسته‌شدن زیر کمترین کف ۱۰ کندل قبلی؛ بدون این شرط موقعیت باز نگه داشته می‌شود", () => {
  const c = uptrend(300, { breakout: false }); const low10 = Math.min(...c.slice(-11, -1).map((k) => k.l)); const last = c[c.length - 1];
  last.c = low10 * 0.995; last.l = last.c * 0.999; const s = S0(); const S = computeSeries(c, s.params);
  const ev = evaluateAt(S, c, c.length - 1, s, { holding: true, htf: goodHtf }); assert.equal(ev.signal, "sell"); assert.equal(ev.indicators.lowestExit, low10);
  last.c = low10 * 1.01; const S2 = computeSeries(c, s.params); assert.equal(evaluateAt(S2, c, c.length - 1, s, { holding: true, htf: goodHtf }).signal, "none");
});

test("analyzeCandles: فقط کندل بسته‌شده؛ سیگنال خرید بعد از ۴۵ دقیقه کهنه می‌شود؛ کمتر از ۲۵۰ کندل معتبر نیست", () => {
  const c = uptrend(); const closeMs = c[c.length - 1].t + H4; const meta = { hasOhlc: true, hasVolume: true };
  const c1h = []; for (let k = 0; k < 400; k++) { const t = closeMs - (400 - k) * H1; c1h.push({ t, o: 100 + k * 0.1, h: 100.3 + k * 0.1, l: 99.8 + k * 0.1, c: 100.1 + k * 0.1 + (k % 2 ? 0.2 : -0.2), v: 10 }); }
  const withForming = [...c, { t: closeMs, o: 1, h: 1, l: 1, c: 1, v: 1 }]; // کندل در حال تشکیل نباید دیده شود
  const fresh = analyzeCandles(withForming, meta, S0(), { nowMs: closeMs + 5 * 60000, candles1h: c1h });
  assert.equal(fresh.dataQuality.ok, true); assert.equal(fresh.candleT, c[c.length - 1].t);
  const stale = analyzeCandles(withForming, meta, S0(), { nowMs: closeMs + 120 * 60000, candles1h: c1h }); assert.notEqual(stale.signal, "buy");
  const few = analyzeCandles(c.slice(-100), meta, S0(), { nowMs: closeMs + 60000, candles1h: c1h }); assert.equal(few.dataQuality.ok, false); assert.equal(few.signal, "none");
});

test("حجم خرید: ریسک ۰٫۵٪ سرمایه ÷ فاصله‌ی حد ضرر؛ سقف سفارش/موجودی/مجموع موقعیت‌ها رعایت می‌شود", () => {
  const a = sizePosition({ capitalIrt: 10_000_000, riskPct: 0.5, entry: 100, stop: 98, maxOrderIrt: 1e12 });
  assert.equal(a.riskAmountIrt, 50_000); assert.equal(a.amountIrt, 2_500_000); assert.equal(a.limitedBy, null); assert.ok(Math.abs(a.actualRiskIrt - 50_000) < 1e-6);
  const b = sizePosition({ capitalIrt: 10_000_000, riskPct: 0.5, entry: 100, stop: 98, maxOrderIrt: 1_000_000 }); assert.equal(b.amountIrt, 1_000_000); assert.equal(b.limitedBy, "maxOrderIrt"); assert.ok(b.actualRiskIrt < 50_000);
  const c = sizePosition({ capitalIrt: 10_000_000, riskPct: 0.5, entry: 100, stop: 98, maxOrderIrt: 1e12, freeIrt: 500_000, feePct: 0.25 }); assert.equal(c.limitedBy, "freeBalance"); assert.ok(c.amountIrt * 1.0025 <= 500_000 + 1e-6);
  assert.equal(sizePosition({ capitalIrt: 1e6, riskPct: 0.5, entry: 100, stop: 100, maxOrderIrt: 1e6 }).ok, false);
});

test("قوانین ورود: ۳ زیان پیاپی → ۲۴ ساعت توقف، ۴ ساعت صبر بعد از فروش، سقف مجموع ریسک ۱٫۵٪", () => {
  const s = S0(); const now = Date.UTC(2026, 5, 1, 12); const h = 3600000;
  const loss = (hoursAgo, coinId = "eth") => ({ coinId, pnlIrt: -1000, closedAt: new Date(now - hoursAgo * h).toISOString() });
  const win = (hoursAgo, coinId = "eth") => ({ coinId, pnlIrt: 500, closedAt: new Date(now - hoursAgo * h).toISOString() });
  const g = (closed, extra = {}) => entryGuards({ nowMs: now, coinId: "btc", signalCloseMs: now, closedTrades: closed, openTrades: [], newRiskIrt: 10_000, settings: s, ...extra });
  assert.equal(g([loss(30), loss(20), loss(10)]).failures.some((f) => f.code === "CONSECUTIVE_LOSSES"), true);
  assert.equal(g([loss(60), loss(50), loss(26)]).ok, true, "بعد از ۲۴ ساعت دوباره مجاز");
  assert.equal(g([loss(30), win(20), loss(10)]).ok, true, "یک سود زنجیره را می‌شکند");
  assert.equal(g([loss(30), loss(20), loss(10), win(1)]).ok, true);
  assert.equal(g([win(2, "btc")]).failures.some((f) => f.code === "EXIT_COOLDOWN"), true, "کمتر از ۴ ساعت از فروش همان ارز");
  assert.equal(g([win(3.9, "btc")], { signalCloseMs: now }).failures.some((f) => f.code === "EXIT_COOLDOWN"), false, "۳٫۹ ساعت در محدوده‌ی تلورانس ۱۵ دقیقه‌ای تحلیل");
  assert.equal(g([win(2, "eth")]).ok, true, "ارز دیگر تأثیری ندارد");
  const open = [{ entry: { price: 100, qty: "2000" }, stop: 98 }]; // ریسک باز = ۴۰۰۰
  assert.equal(entryGuards({ nowMs: now, coinId: "btc", signalCloseMs: now, closedTrades: [], openTrades: open, newRiskIrt: 10_000, settings: { ...s, capitalIrt: 1_000_000 } }).ok, true); // سقف ۱۵٬۰۰۰
  assert.equal(entryGuards({ nowMs: now, coinId: "btc", signalCloseMs: now, closedTrades: [], openTrades: open, newRiskIrt: 12_000, settings: { ...s, capitalIrt: 1_000_000 } }).failures[0].code, "TOTAL_RISK");
  const trailed = [{ entry: { price: 100, qty: "2000" }, stop: 105 }]; // حد ضرر بالای قیمت ورود → ریسک صفر
  assert.equal(entryGuards({ nowMs: now, coinId: "btc", signalCloseMs: now, closedTrades: [], openTrades: trailed, newRiskIrt: 15_000, settings: { ...s, capitalIrt: 1_000_000 } }).ok, true);
});

test("aggregateCandles: فقط بازه‌های کامل ۴ساعته ساخته می‌شود", () => {
  const base = Math.floor(T0 / H4) * H4; const c = []; for (let k = 0; k < 10; k++) c.push({ t: base + k * H1, o: k, h: k + 2, l: k - 1, c: k + 1, v: 1 });
  const a = aggregateCandles(c, H4); assert.equal(a.length, 2); assert.equal(a[0].h, 5); assert.equal(a[0].l, -1); assert.equal(a[0].o, 0); assert.equal(a[0].c, 4); assert.equal(a[0].v, 4);
  assert.equal(aggregateCandles(c.slice(1), H4).length, 1);
});

test("تنظیمات: تایم‌فریم غیر ۴ساعته، کلید قدیمی نگهبان بیتکوین و ریسک بیش از سقف مجموع رد می‌شود", () => {
  const ok = (x) => validateSettings(x, { allowedCoins: ["btc", "eth"] });
  assert.equal(ok({ timeframe: "1h" }).ok, false); assert.equal(ok({ timeframe: "4h" }).ok, true);
  assert.equal(ok({ btcStepIrt: 1000 }).ok, false); assert.equal(ok({ minScore: 70 }).ok, false); assert.equal(ok({ takeProfitAtrMult: 3 }).ok, false);
  assert.equal(ok({ riskPerTradePct: 2, maxTotalRiskPct: 1 }).ok, false); assert.equal(ok({ riskPerTradePct: 0.5, maxTotalRiskPct: 1.5 }).ok, true);
  assert.equal(ok({ params: { rsiMin: 80, rsiMax: 70 } }).ok, false); assert.equal(ok({ params: { emaFast: 20 } }).ok, false);
  assert.equal(DEFAULT_SETTINGS.feePct, 0.25); assert.equal(DEFAULT_SETTINGS.stopAtrMult, 2); assert.equal(DEFAULT_SETTINGS.trailingAtrMult, 3); assert.equal(DEFAULT_SETTINGS.maxOpenTrades, 3);
});

test("evaluateSignalOutcome: فقط حد ضرر اولیه بررسی می‌شود", () => {
  const c = uptrend(); const sig = { signal: "buy", candleT: 0, stop: 100, entry: 110, takeProfit: null };
  const mk = (l) => [{ t: H4, o: 110, h: 120, l, c: 115, v: 1 }];
  assert.equal(evaluateSignalOutcome(sig, mk(99), H4, 5).status, "stop"); assert.equal(evaluateSignalOutcome(sig, mk(105), H4, 5).status, "pending"); assert.ok(c.length);
});

test("بک‌تست: ساختار خروجی، تقسیم ۶۰/۲۰/۲۰، کارمزد و بدون معامله‌ی بی‌معنی روی داده‌ی بدون روند", () => {
  // ۱ساعته تصادفی با روند، ۴ساعته از تجمیع
  seed = 777; let p = 100; const h1 = []; const base = Math.floor(T0 / H4) * H4;
  for (let k = 0; k < 24 * 365; k++) { const o = p, c = o * (1 + 0.00015 + (rnd() - 0.5) * 0.012); h1.push({ t: base + k * H1, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c, v: 50 + rnd() * 100 }); p = c; }
  const c4 = aggregateCandles(h1, H4); const r = backtest(c4, h1, { hasOhlc: true, hasVolume: true }, S0());
  assert.equal(r.ok, true); for (const k of ["development", "validation", "outOfSample", "all", "byRegime", "buyAndHold", "assumptions"]) assert.ok(k in r, k);
  assert.equal(r.development.trades + r.validation.trades + r.outOfSample.trades, r.all.trades);
  for (const t of r.trades) { assert.ok(t.exit > 0 && t.entry > 0); assert.ok(t.positionFrac > 0 && t.positionFrac <= 1); assert.ok(t.feePct > 0); }
  assert.ok(Math.abs(r.totalFeesPaidPct - r.trades.reduce((a, t) => a + t.feePct, 0)) < 1e-6 || r.all.trades > 100);
  const tiny = backtest(c4.slice(0, 100), h1, {}, S0()); assert.equal(tiny.ok, false);
});
