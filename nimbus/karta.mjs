// Pengakartan: räknar fram data/karta.json från nimbus/research/flows/ (körs efter flows.mjs i arbetsflödet "Pengaflöden").
// Kartan visar varje område (bransch, region, råvara) mot världsindex (ACWI):
//   x = hur mycket bättre/sämre än världen de senaste 13 veckorna  ("var pengarna har varit")
//   y = hur mycket bättre/sämre än världen de senaste 4 veckorna   ("vart de flyttar nu")
//   svansen = de senaste 8 veckorna; "på väg" = svansens riktning framskriven 3 veckor (en gissning, inte en prognos).
import fs from "node:fs";
import path from "node:path";
import { AREAS, WORLD, COT } from "./flows.mjs";
const DIR = path.dirname(new URL(import.meta.url).pathname);
const IN = path.join(DIR, "research", "flows");
const OUTF = path.join(DIR, "..", "data", "karta.json");
const rd = f => { try { return JSON.parse(fs.readFileSync(path.join(IN, f), "utf8")); } catch { return null; } };
const WEEK = 7 * 86400;
const wkey = t => Math.floor((t + 3 * 86400) / WEEK);
const r1 = x => x == null || !isFinite(x) ? null : Math.round(x * 1000) / 10;   // andel → procent med en decimal
const QUAD = (x, y) => x >= 0 ? (y >= 0 ? "ledande" : "avtagande") : (y >= 0 ? "forbattras" : "eftersl");

function weekly(bars) {   // veckokey → justerad stängning (utdelningar inräknade)
  const m = new Map();
  for (const b of bars || []) { const p = b[6] != null ? b[6] : b[4]; if (p > 0) m.set(wkey(b[0]), p); }
  return m;
}
function areas(etf) {
  if (!etf || !etf.assets || !etf.assets[WORLD]) return { list: [], asof: null };
  const W = weekly(etf.assets[WORLD]);
  const weeks = [...W.keys()].sort((a, b) => a - b);
  const last = weeks.at(-1);
  const list = [];
  for (const [key, name, group, sym, spdr] of AREAS) {
    const P = weekly(etf.assets[sym]); if (P.size < 40) continue;
    const rel = (q, n) => { const a = P.get(q), b = P.get(q - n), c = W.get(q), d = W.get(q - n); return a && b && c && d ? (a / b) / (c / d) - 1 : null; };
    const pt = q => { const x = rel(q, 13), y = rel(q, 4); return x == null || y == null ? null : [x, y]; };
    // senaste vecka där både området och världen har kurs
    let q0 = last; while (q0 > last - 3 && !pt(q0)) q0--;
    const now = pt(q0); if (!now) continue;
    const trail = []; for (let k = 8; k >= 0; k--) { const p = pt(q0 - k); if (p) trail.push([r1(p[0]), r1(p[1])]); }
    const back = pt(q0 - 3) || now;
    const ahead = [now[0] + (now[0] - back[0]), now[1] + (now[1] - back[1])];
    const then = pt(q0 - 13);
    const own = (n) => { const a = P.get(q0), b = P.get(q0 - n); return a && b ? a / b - 1 : null; };
    list.push({ key, name, group, sym, spdr: spdr || null, x: r1(now[0]), y: r1(now[1]), quad: QUAD(now[0], now[1]), heading: QUAD(ahead[0], ahead[1]),
      quad13: then ? QUAD(then[0], then[1]) : null, chg4: r1(own(4)), chg13: r1(own(13)), chg52: r1(own(52)), trail, asof: new Date(q0 * WEEK * 1000 - 3 * 86400 * 1000 + 4 * 86400 * 1000).toISOString().slice(0, 10) });
  }
  return { list, asof: last ? new Date((last * WEEK - 3 * 86400 + 4 * 86400) * 1000).toISOString().slice(0, 10) : null };
}
function flows(ssga) {   // riktiga nettoflöden: ändring i antal andelar × andelsvärde
  const out = {};
  if (!ssga || !ssga.funds) return out;
  for (const [t, rows] of Object.entries(ssga.funds)) {
    if (!rows || rows.length < 70) continue;
    const sum = days => { let f = 0; for (let i = rows.length - days; i < rows.length; i++) { const [, nav, sh] = rows[i], ps = rows[i - 1][2]; if (nav && ps) f += (sh - ps) * nav; } return f; };
    const aum = i => (rows[i][1] || 0) * rows[i][2];
    const n4 = Math.min(20, rows.length - 1), n13 = Math.min(63, rows.length - 1);
    const f4 = sum(n4), f13 = sum(n13);
    out[t] = { asof: rows.at(-1)[0], usd4: Math.round(f4 / 1e6), usd13: Math.round(f13 / 1e6), pct4: r1(f4 / aum(rows.length - 1 - n4)), pct13: r1(f13 / aum(rows.length - 1 - n13)), aum: Math.round(aum(rows.length - 1) / 1e6) };
  }
  return out;
}
function cot(c) {
  const out = [];
  if (!c || !c.markets) return out;
  for (const [key, name, rep] of COT) {
    const m = c.markets[key]; if (!m || !m.rows || m.rows.length < 60) continue;
    const net = r => r[1] ? (r[2] - r[3]) / r[1] : null, am = r => r[1] && r[4] != null ? (r[4] - r[5]) / r[1] : null;
    const R = m.rows.filter(r => r[1] > 0), L = R.length - 1, now = net(R[L]);
    const hist = R.slice(Math.max(0, L - 156), L + 1).map(net).filter(v => v != null);
    const pct = Math.round(hist.filter(v => v <= now).length / hist.length * 100);
    out.push({ key, name, kind: rep === "TFF" ? "Finansiellt" : "Råvara", asof: R[L][0], net: r1(now), chg4: r1(now - net(R[Math.max(0, L - 4)])), pct3y: pct,
      am: r1(am(R[L])), amChg4: am(R[L]) != null && am(R[Math.max(0, L - 4)]) != null ? r1(am(R[L]) - am(R[L - 4])) : null,
      spark: R.slice(Math.max(0, L - 52)).map(r => r1(net(r))) });
  }
  return out;
}
function avanza(a) {
  if (!a || !a.months) return [];
  return Object.entries(a.months).sort((x, y) => x[0] < y[0] ? 1 : -1).slice(0, 6).map(([m, v]) => ({ month: m, buy: v.buy.slice(0, 5), sell: v.sell.slice(0, 5), url: v.url }));
}
const etf = rd("etf.json"), A = areas(etf), F = flows(rd("ssga.json")), C = cot(rd("cot.json")), V = avanza(rd("avanza.json")), S = rd("status.json") || {};
for (const a of A.list) if (a.spdr && F[a.spdr]) a.flow = F[a.spdr];
const test = rd("test.json");
const out = { updated: new Date().toISOString(), asof: A.asof, world: WORLD, areas: A.list, cot: C, avanza: V, test: test || null,
  sources: Object.fromEntries(Object.entries(S.sources || {}).map(([k, v]) => [k, { count: v.count || 0 }])), fetched: S.finished || null };
fs.mkdirSync(path.dirname(OUTF), { recursive: true });
fs.writeFileSync(OUTF, JSON.stringify(out));
console.log(`karta.json: ${A.list.length} områden (vecka ${A.asof}), ${Object.keys(F).length} fonder med flöden, ${C.length} terminsmarknader, ${V.length} Avanza-månader`);
