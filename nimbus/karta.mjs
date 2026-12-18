// Pengakartan: räknar fram data/karta.json (körs efter flows.mjs i arbetsflödet "Pengaflöden").
// Varje område jämförs med S&P 500:
//   x = hur mycket bättre/sämre än S&P 500 de senaste 13 veckorna  ("var pengarna har varit")
//   y = hur mycket bättre/sämre än S&P 500 de senaste 4 veckorna   ("vart de flyttar nu")
//   svansen = de senaste 8 veckorna; "på väg" = svansens riktning de senaste 3 veckorna framskriven lika långt (en gissning).
// Kurs: SPDR-fondernas andelsvärde från State Street (justerat för splittar) och Flipradars egen kursdata för övriga fonder.
// Riktiga flöden: ändring i antal andelar × andelsvärde (State Street).
import fs from "node:fs";
import path from "node:path";
import { AREAS, WORLD, COT } from "./flows.mjs";
const DIR = path.dirname(new URL(import.meta.url).pathname);
const IN = path.join(DIR, "research", "flows");
const ROOT = path.join(DIR, "..");
const OUTF = path.join(ROOT, "data", "karta.json");
const rdp = p => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const rd = f => rdp(path.join(IN, f));
const DAY = 86400, WEEK = 7 * DAY;
const wkey = t => Math.floor((t + 3 * DAY) / WEEK);
const dsec = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 1000;
const r1 = x => x == null || !isFinite(x) ? null : Math.round(x * 1000) / 10;   // andel → procent med en decimal
const QUAD = (x, y) => x >= 0 ? (y >= 0 ? "ledande" : "avtagande") : (y >= 0 ? "forbattras" : "eftersl");
const friday = q => new Date((q * WEEK + DAY) * 1000).toISOString().slice(0, 10);

// ---------- State Street: rensa splittar och tillfälliga datafel ----------
export function cleanFund(rows) {
  const n = rows.length, flow = new Array(n).fill(0), adj = new Array(n).fill(null), skip = new Array(n).fill(false);
  const isSplit = i => { const rs = rows[i][2] / rows[i - 1][2], rn = rows[i][1] / rows[i - 1][1]; return [2, 3, 4, 5, 10, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 10].some(k => Math.abs(rs / k - 1) < 0.03 && Math.abs(rn * k - 1) < 0.03) ? rs : 0; };
  for (let i = 1; i < n; i++) {
    if (!rows[i][1] || !rows[i - 1][1] || !rows[i][2] || !rows[i - 1][2]) { skip[i] = true; continue; }
    if (isSplit(i)) { skip[i] = true; continue; }
    const rs = rows[i][2] / rows[i - 1][2];
    // en dags hopp som går tillbaka dagen efter = datafel
    if (Math.abs(rs - 1) > 0.3 && i + 1 < n && rows[i + 1][2] && Math.abs(rows[i + 1][2] / rows[i - 1][2] - 1) < 0.05) { skip[i] = skip[i + 1] = true; i++; continue; }
  }
  for (let i = 1; i < n; i++) if (!skip[i]) flow[i] = (rows[i][2] - rows[i - 1][2]) * rows[i][1];
  let f = 1; adj[n - 1] = rows[n - 1][1];
  for (let i = n - 1; i >= 1; i--) { const s = isSplit(i); if (s) f /= s; adj[i - 1] = rows[i - 1][1] ? rows[i - 1][1] * f : null; }
  return { flow, adj };
}
function ssgaSeries(ssga) {   // fond → { weekly: Map(vecka → andelsvärde), rows, flow }
  const out = {};
  for (const [t, rows] of Object.entries((ssga && ssga.funds) || {})) {
    if (!rows || rows.length < 60) continue;
    const { flow, adj } = cleanFund(rows), W = new Map();
    rows.forEach((r, i) => { if (adj[i]) W.set(wkey(dsec(r[0])), adj[i]); });
    out[t] = { weekly: W, rows, flow };
  }
  return out;
}
function localSeries(sym) {   // Flipradars egen kursdata: lång historik (nimbus/research) + senaste (data/stocks.json)
  const W = new Map();
  const old = rdp(path.join(DIR, "research", sym.replace(".", "-") + ".json"));
  let last = 0;
  for (const b of (old && old.bars) || []) if (b[4] > 0) { W.set(wkey(b[0]), b[4]); last = b[0]; }
  const S = rdp(path.join(ROOT, "data", "stocks.json")), a = S && S.assets && S.assets[sym];
  for (const b of (a && a.d) || []) if (b[4] > 0 && b[0] > last) W.set(wkey(b[0]), b[4]);
  return W;
}
function areas(SS) {
  const Wd = SS[WORLD] && SS[WORLD].weekly;
  if (!Wd) return { list: [], asof: null };
  const lastDay = new Map(); for (const r of SS[WORLD].rows) lastDay.set(wkey(dsec(r[0])), r[0]);   // vecka → sista handelsdag
  const dateOf = q => lastDay.get(q) || friday(q);
  const last = Math.max(...Wd.keys());
  const list = [];
  for (const [key, name, group, sym, src] of AREAS) {
    const P = src === "ssga" ? (SS[sym] && SS[sym].weekly) : localSeries(sym);
    if (!P || P.size < 30) continue;
    const rel = (q, n) => { const a = P.get(q), b = P.get(q - n), c = Wd.get(q), d = Wd.get(q - n); return a && b && c && d ? (a / b) / (c / d) - 1 : null; };
    const pt = q => { const x = rel(q, 13), y = rel(q, 4); return x == null || y == null ? null : [x, y]; };
    let q0 = last; while (q0 > last - 3 && !pt(q0)) q0--;
    const now = pt(q0); if (!now) continue;
    const trail = []; for (let k = 8; k >= 0; k--) { const p = pt(q0 - k); if (p) trail.push([r1(p[0]), r1(p[1]), dateOf(q0 - k)]); }
    const back = pt(q0 - 3) || now, ahead = [2 * now[0] - back[0], 2 * now[1] - back[1]], then = pt(q0 - 13);
    const own = n => { const a = P.get(q0), b = P.get(q0 - n); return a && b ? a / b - 1 : null; };
    // historik för tidsflikarna: läget vid varje månadsslut (sista veckan i månaden) från 2021 och framåt, plus senaste veckan
    const hist = [];
    for (let q = wkey(Date.UTC(2021, 0, 4) / 1000); q <= q0; q++) {
      const d = dateOf(q), dn = dateOf(q + 1);
      if (q !== q0 && d.slice(0, 7) === dn.slice(0, 7)) continue;
      const p = pt(q); if (p) hist.push([r1(p[0]), r1(p[1]), d]);
    }
    list.push({ key, name, group, sym, src, x: r1(now[0]), y: r1(now[1]), quad: QUAD(now[0], now[1]), heading: QUAD(ahead[0], ahead[1]),
      quad13: then ? QUAD(then[0], then[1]) : null, chg4: r1(own(4)), chg13: r1(own(13)), chg52: r1(own(52)), trail, hist, asof: dateOf(q0) });
  }
  return { list, asof: SS[WORLD].rows.at(-1)[0] };
}
function fundFlow(F) {
  const { rows, flow } = F, n = rows.length;
  const sum = days => flow.slice(n - days).reduce((s, v) => s + v, 0);
  const aum = i => (rows[i][1] || 0) * rows[i][2];
  const f4 = sum(20), f13 = sum(63);
  return { asof: rows[n - 1][0], usd4: Math.round(f4 / 1e6), usd13: Math.round(f13 / 1e6), pct4: r1(f4 / aum(n - 21)), pct13: r1(f13 / aum(n - 64)), aum: Math.round(aum(n - 1) / 1e6) };
}
function cot(c) {
  const out = [];
  if (!c || !c.markets) return out;
  for (const [key, name, rep] of COT) {
    const m = c.markets[key]; if (!m || !m.rows || m.rows.length < 60) continue;
    const net = r => r[1] ? (r[2] - r[3]) / r[1] : null, am = r => r[1] && r[4] != null ? (r[4] - r[5]) / r[1] : null;
    const R = m.rows.filter(r => r[1] > 0), L = R.length - 1, now = net(R[L]);
    const hist = R.slice(Math.max(0, L - 156), L + 1).map(net).filter(v => v != null);
    out.push({ key, name, kind: rep === "TFF" ? "Finansiellt" : "Råvara", asof: R[L][0], net: r1(now), chg4: r1(now - net(R[Math.max(0, L - 4)])),
      pct3y: Math.round(hist.filter(v => v <= now).length / hist.length * 100), am: r1(am(R[L])),
      spark: R.slice(Math.max(0, L - 52)).map(r => r1(net(r))) });
  }
  return out;
}
function avanza(a) {
  if (!a || !a.months) return [];
  return Object.entries(a.months).sort((x, y) => x[0] < y[0] ? 1 : -1).slice(0, 6).map(([m, v]) => ({ month: m, buy: v.buy.slice(0, 5), sell: v.sell.slice(0, 5), url: v.url }));
}
if (process.argv[1] && process.argv[1].endsWith("karta.mjs")) {
  const SS = ssgaSeries(rd("ssga.json")), A = areas(SS), C = cot(rd("cot.json")), V = avanza(rd("avanza.json")), S = rd("status.json") || {};
  for (const a of A.list) if (a.src === "ssga" && SS[a.sym]) a.flow = fundFlow(SS[a.sym]);
  const extra = [["SPY", "Hela USA-börsen (S&P 500)"], ["BIL", "Kassa: amerikanska statsskuldväxlar"]].filter(([t]) => SS[t]).map(([t, name]) => ({ sym: t, name, flow: fundFlow(SS[t]) }));
  const out = { updated: new Date().toISOString(), asof: A.asof, world: "S&P 500", areas: A.list, extraFlows: extra, cot: C, avanza: V, test: rd("test.json"),
    sources: Object.fromEntries(Object.entries(S.sources || {}).map(([k, v]) => [k, { count: v.count || 0 }])), fetched: S.finished || null };
  fs.mkdirSync(path.dirname(OUTF), { recursive: true });
  fs.writeFileSync(OUTF, JSON.stringify(out));
  console.log(`karta.json: ${A.list.length} områden (vecka ${A.asof}), ${A.list.filter(a => a.flow).length} med flöden, ${C.length} terminsmarknader, ${V.length} Avanza-månader`);
}
