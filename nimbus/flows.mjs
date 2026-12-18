// Pengaflöden: hämtar gratis data om hur pengar flyttas mellan branscher, tillgångsslag och länder.
// Körs av arbetsflödet "Pengaflöden" (varje lördag och manuellt). Skriver nimbus/research/flows/.
// Källor (alla gratis, inga konton):
//  1. (Yahoo används inte: deras robots.txt tillåter inte automatisk hämtning. Temafonderna tas från Flipradars egen kursdata.)
//  2. SSGA: andelsvärde och antal andelar per dag i SPDR-fonderna → kurs och riktiga nettoflöden (andelar × andelsvärde)
//  3. CFTC Commitments of Traders: storaktörernas positioner i terminer (aktieindex, räntor, valutor, råvaror, Bitcoin)
//  4. TIC (USA:s finansdepartement): utlandets köp och försäljning av amerikanska värdepapper per land (rådata sparas)
//  5. Avanza: månadens mest köpta och sålda aktier bland privatspararna (pressmeddelanden)
// Varje värd kontrolleras mot robots.txt innan något hämtas. Allt som händer skrivs till flows/status.json.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
const DIR = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(DIR, "research", "flows");
const UA = "Mozilla/5.0 (compatible; Flipradar-research; +https://github.com/Chrille97/flipradar)";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const wr = (f, x) => fs.writeFileSync(path.join(OUT, f), JSON.stringify(x));
const ONLY = (process.env.ONLY || "").split(",").filter(Boolean);   // t.ex. ONLY=cot,etf för att köra en del
const want = k => !ONLY.length || ONLY.includes(k);
const status = { started: new Date().toISOString(), sources: {} };
const note = (src, msg) => { (status.sources[src] = status.sources[src] || { log: [] }).log.push(msg); console.log(`[${src}] ${msg}`); };

// ---------- robots.txt ----------
const ROBOTS = {};
async function allowed(url) {
  const u = new URL(url), host = u.origin;
  if (!(host in ROBOTS)) {
    let rules = { ok: true, dis: [], al: [] };
    try {
      const r = await fetch(`${host}/robots.txt`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
      if (r.status >= 500) rules.ok = false;            // servern svarar inte ordentligt: hämta inget
      else if (r.ok) {
        let mine = false, any = false; const groups = [];
        for (const raw of (await r.text()).split(/\r?\n/)) {
          const line = raw.replace(/#.*/, "").trim(); if (!line) continue;
          const [k, ...v] = line.split(":"); const key = k.trim().toLowerCase(), val = v.join(":").trim();
          if (key === "user-agent") { if (!groups.length || groups[groups.length - 1].rules.length) groups.push({ agents: [], rules: [] }); groups[groups.length - 1].agents.push(val.toLowerCase()); }
          else if ((key === "disallow" || key === "allow") && groups.length) groups[groups.length - 1].rules.push([key, val]);
        }
        let g = groups.filter(x => x.agents.some(a => a.includes("flipradar")));
        if (!g.length) g = groups.filter(x => x.agents.includes("*"));
        for (const x of g) for (const [key, val] of x.rules) if (val) (key === "allow" ? rules.al : rules.dis).push(val);
      }
    } catch (e) { rules.ok = true; }                    // ingen robots.txt alls betyder att allt är tillåtet
    ROBOTS[host] = rules;
  }
  const R = ROBOTS[host]; if (!R.ok) return false;
  const p = u.pathname + u.search;
  const match = pat => { const re = new RegExp("^" + pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$")); return re.test(p) ? pat.length : -1; };
  const d = Math.max(-1, ...R.dis.map(match)), a = Math.max(-1, ...R.al.map(match));
  return d < 0 || a >= d;
}
async function get(url, { binary = false, tries = 3, src = "http" } = {}) {
  if (!(await allowed(url))) { note(src, `robots.txt tillåter inte ${url}`); return null; }
  for (let a = 0; a < tries; a++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, "Accept": "*/*" }, signal: AbortSignal.timeout(60000) });
      if (r.ok) return binary ? Buffer.from(await r.arrayBuffer()) : await r.text();
      if (r.status === 404 || r.status === 403) { note(src, `HTTP ${r.status} ${url}`); return null; }
      note(src, `HTTP ${r.status} ${url} (försök ${a + 1})`);
    } catch (e) { note(src, `${e.name} ${url} (försök ${a + 1})`); }
    await sleep(3000 * (a + 1));
  }
  return null;
}

// ---------- 1. Områden på kartan ----------
// key, namn, grupp, fond, källa ("ssga" = State Street: kurs och flöden, "lokal" = Flipradars egen kursdata)
export const AREAS = [
  ["tech", "Teknik", "Branscher", "XLK", "ssga"], ["semi", "Halvledare", "Branscher", "SMH", "lokal"], ["soft", "Mjukvara", "Branscher", "IGV", "lokal"],
  ["comm", "Media och kommunikation", "Branscher", "XLC", "ssga"], ["fin", "Banker och finans", "Branscher", "XLF", "ssga"], ["re", "Fastigheter", "Branscher", "XLRE", "ssga"],
  ["ind", "Industri", "Branscher", "XLI", "ssga"], ["def", "Försvar", "Branscher", "XAR", "ssga"], ["mat", "Material", "Branscher", "XLB", "ssga"],
  ["metals", "Gruvor och metaller", "Branscher", "XME", "ssga"], ["energy", "Olja och energi", "Branscher", "XLE", "ssga"],
  ["disc", "Sällanköp", "Branscher", "XLY", "ssga"], ["stap", "Dagligvaror", "Branscher", "XLP", "ssga"], ["health", "Hälsovård", "Branscher", "XLV", "ssga"], ["util", "Kraftbolag", "Branscher", "XLU", "ssga"],
  ["gold", "Guld", "Råvaror", "GLD", "lokal"], ["silver", "Silver", "Råvaror", "SLV", "lokal"], ["copper", "Koppar", "Råvaror", "COPX", "lokal"], ["uran", "Uran", "Råvaror", "URA", "lokal"],
  ["bonds", "Långa räntor", "Råvaror", "TLT", "lokal"], ["btc", "Bitcoin", "Råvaror", "IBIT", "lokal"],
  ["eu", "Europa", "Regioner", "SPEU", "ssga"], ["cn", "Kina", "Regioner", "GXC", "ssga"], ["em", "Tillväxtmarknader", "Regioner", "SPEM", "ssga"], ["exus", "Världen utom USA", "Regioner", "CWI", "ssga"],
];
export const WORLD = "SPY";   // jämförelse: S&P 500
// fonder vars flöden hämtas: kartans SPDR-fonder + S&P 500 + kassafonden BIL (pengar som gömmer sig i statsskuldväxlar)
export const SSGA_FUNDS = [...new Set([...AREAS.filter(a => a[4] === "ssga").map(a => a[3]), "SPY", "BIL"])];

// ---------- 2. Riktiga flöden: SPDR-fondernas antal andelar (SSGA) ----------
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function isoDate(s) {   // "02-Jan-2025", "Jan 02, 2025", "01/02/2025" eller "2025-01-02" → "2025-01-02" (utan tidszonsfel)
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/(\d{1,2})[- ]([A-Za-z]{3})[a-z]*[- ,]+(\d{4})/); if (m && m[2].toLowerCase() in MON) return new Date(Date.UTC(+m[3], MON[m[2].toLowerCase()], +m[1])).toISOString().slice(0, 10);
  m = s.match(/([A-Za-z]{3})[a-z]* (\d{1,2}),? (\d{4})/); if (m && m[1].toLowerCase() in MON) return new Date(Date.UTC(+m[3], MON[m[1].toLowerCase()], +m[2])).toISOString().slice(0, 10);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return new Date(Date.UTC(+m[3], +m[1] - 1, +m[2])).toISOString().slice(0, 10);
  return null;
}
async function ssga() {
  let XLSX;
  try { XLSX = (await import("xlsx")).default; } catch { note("ssga", "paketet xlsx saknas (npm i xlsx)"); return; }
  const old = rd(path.join(OUT, "ssga.json"), { funds: {} }), out = { fetched: new Date().toISOString(), cols: ["datum", "andelsvärde", "andelar"], funds: old.funds || {} };
  for (const t of SSGA_FUNDS) {
    const url = `https://www.ssga.com/us/en/intermediary/library-content/products/fund-data/etfs/us/navhist-us-en-${t.toLowerCase()}.xlsx`;
    const buf = await get(url, { binary: true, src: "ssga" });
    if (!buf) { await sleep(1500); continue; }
    try {
      const wb = XLSX.read(buf, { type: "buffer", cellDates: true });
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
      const h = rows.findIndex(r => r && r.some(c => /shares\s*outstanding/i.test(String(c))) && r.some(c => /date/i.test(String(c))));
      if (h < 0) { note("ssga", `${t}: hittade ingen kolumn för antal andelar. Första raderna: ${JSON.stringify(rows.slice(0, 6))}`); continue; }
      const H = rows[h].map(c => String(c || "").toLowerCase());
      const iD = H.findIndex(c => c.includes("date")), iN = H.findIndex(c => c === "nav" || c.startsWith("nav")), iS = H.findIndex(c => c.includes("shares outstanding"));
      const rec = {};
      for (const r of [...(out.funds[t] || []).map(x => [x[0], x[1], x[2]])]) rec[r[0]] = r;
      let n = 0;
      for (const r of rows.slice(h + 1)) {
        if (!r || r[iD] == null || r[iS] == null) continue;
        let d = r[iD];
        if (d instanceof Date) d = d.toISOString().slice(0, 10);
        else if (typeof d === "number") d = new Date(Math.round((d - 25569) * 86400000)).toISOString().slice(0, 10);
        else { d = isoDate(String(d)); if (!d) continue; }
        const nav = Number(String(r[iN]).replace(/[^0-9.\-]/g, "")), sh = Number(String(r[iS]).replace(/[^0-9.\-]/g, ""));
        if (!isFinite(sh) || sh <= 0) continue;
        rec[d] = [d, isFinite(nav) ? nav : null, sh]; n++;
      }
      out.funds[t] = Object.values(rec).sort((a, b) => a[0] < b[0] ? -1 : 1);
      note("ssga", `${t}: ${n} dagar (${out.funds[t][0] && out.funds[t][0][0]} – ${out.funds[t].at(-1) && out.funds[t].at(-1)[0]})`);
    } catch (e) { note("ssga", `${t}: kunde inte läsa filen (${e.message})`); }
    await sleep(1500);
  }
  wr("ssga.json", out);
  status.sources.ssga.count = Object.keys(out.funds).length;
}

// ---------- 3. CFTC Commitments of Traders ----------
// TFF = finansiella terminer (hedgefonder = "leveraged funds", förvaltare = "asset managers"); DIS = råvaror (hedgefonder = "managed money")
export const COT = [
  ["sp500", "S&P 500", "TFF", "13874A", "E-MINI S&P 500"], ["nasdaq", "Nasdaq 100", "TFF", "209742", "NASDAQ MINI"], ["russell", "Småbolag USA (Russell 2000)", "TFF", "239742", "RUSSELL E-MINI"],
  ["ust10", "Räntor USA 10 år", "TFF", "043602", "10-YEAR U.S. TREASURY NOTES"], ["ust2", "Räntor USA 2 år", "TFF", "042601", "2-YEAR U.S. TREASURY NOTES"],
  ["usd", "Dollarn", "TFF", "098662", "USD INDEX"], ["eur", "Euron", "TFF", "099741", "EURO FX"], ["jpy", "Yenen", "TFF", "097741", "JAPANESE YEN"],
  ["btc", "Bitcoin", "TFF", "133741", "BITCOIN - CHICAGO MERCANTILE"], ["vix", "Volatilitet (VIX)", "TFF", "1170E1", "VIX FUTURES"],
  ["gold", "Guld", "DIS", "088691", "GOLD - COMMODITY EXCHANGE"], ["silver", "Silver", "DIS", "084691", "SILVER - COMMODITY EXCHANGE"], ["copper", "Koppar", "DIS", "085692", "COPPER"],
  ["oil", "Olja (WTI)", "DIS", "067651", "WTI-PHYSICAL"], ["gas", "Naturgas", "DIS", "023651", "NAT GAS NYME"],
];
const COT_URL = { TFF: "https://publicreporting.cftc.gov/resource/gpe5-46if.json", DIS: "https://publicreporting.cftc.gov/resource/72hh-3qpy.json" };
async function cot() {
  const fields = {};
  for (const [rep, url] of Object.entries(COT_URL)) {
    const t = await get(`${url}?$limit=1`, { src: "cot" });
    try { fields[rep] = Object.keys(JSON.parse(t)[0]); note("cot", `${rep}: ${fields[rep].length} fält`); } catch { note("cot", `${rep}: kunde inte läsa fältlistan`); }
  }
  const pick = (keys, re) => keys.find(k => re.test(k));
  const out = { fetched: new Date().toISOString(), markets: {} };
  for (const [key, name, rep, code, pat] of COT) {
    const F = fields[rep]; if (!F) continue;
    const fDate = pick(F, /^report_date_as_yyyy_mm_dd$/) || pick(F, /report_date/), fCode = pick(F, /^cftc_contract_market_code$/) || pick(F, /contract_market_code/), fName = pick(F, /^market_and_exchange_names$/) || pick(F, /market.*names/);
    const q = where => `${COT_URL[rep]}?$where=${encodeURIComponent(where)}&$order=${fDate}&$limit=50000`;
    let txt = await get(q(`${fCode}='${code}' AND ${fDate} >= '2006-01-01T00:00:00.000'`), { src: "cot" }), rows = [];
    try { rows = JSON.parse(txt || "[]"); } catch {}
    if (!rows.length) {
      txt = await get(q(`upper(${fName}) like '%${pat}%' AND ${fDate} >= '2006-01-01T00:00:00.000'`), { src: "cot" });
      try { rows = JSON.parse(txt || "[]"); } catch {}
      if (rows.length) note("cot", `${key}: hittad via namn (${[...new Set(rows.map(r => r[fName] + " " + r[fCode]))].slice(0, 3).join(" | ")})`);
    }
    if (!rows.length) { note("cot", `${key}: inga rader`); continue; }
    const K = Object.keys(rows[0]);
    const f = rep === "TFF"
      ? { oi: pick(K, /^open_interest_all$/), lL: pick(K, /^lev_money_positions_long/), lS: pick(K, /^lev_money_positions_short/), aL: pick(K, /^asset_mgr_positions_long/), aS: pick(K, /^asset_mgr_positions_short/), dL: pick(K, /^dealer_positions_long/), dS: pick(K, /^dealer_positions_short/) }
      : { oi: pick(K, /^open_interest_all$/), lL: pick(K, /^m_money_positions_long/), lS: pick(K, /^m_money_positions_short/), aL: pick(K, /^swap_positions_long/), aS: pick(K, /^swap__?positions_short/), dL: pick(K, /^prod_merc_positions_long/), dS: pick(K, /^prod_merc_positions_short/) };
    const miss = Object.entries(f).filter(([, v]) => !v).map(([k]) => k);
    if (miss.length) note("cot", `${key}: saknade fält ${miss.join(",")}; fält: ${K.slice(0, 60).join(",")}`);
    // om flera kontrakt matchar namnet: behåll det med störst öppet intresse
    const byCode = {}; for (const r of rows) (byCode[r[fCode]] = byCode[r[fCode]] || []).push(r);
    const best = Object.values(byCode).sort((a, b) => b.reduce((s, r) => s + +r[f.oi] || 0, 0) - a.reduce((s, r) => s + +r[f.oi] || 0, 0))[0];
    const n = v => v == null ? null : +v;
    out.markets[key] = { name, rep, code: best[0][fCode], market: best[0][fName], cols: ["datum", "öppet", "spek_lång", "spek_kort", "förv_lång", "förv_kort", "handl_lång", "handl_kort"],
      rows: best.map(r => [String(r[fDate]).slice(0, 10), n(r[f.oi]), n(r[f.lL]), n(r[f.lS]), n(r[f.aL]), n(r[f.aS]), n(r[f.dL]), n(r[f.dS])]) };
    note("cot", `${key}: ${best.length} veckor (${out.markets[key].rows[0][0]} – ${out.markets[key].rows.at(-1)[0]}) ${best[0][fName]}`);
    await sleep(1200);
  }
  wr("cot.json", out);
  status.sources.cot.count = Object.keys(out.markets).length;
}

// ---------- 4. TIC: rådata sparas, tolkas när formatet är kontrollerat ----------
async function tic() {
  const dir = path.join(OUT, "tic"); fs.mkdirSync(dir, { recursive: true });
  const pages = [
    "https://home.treasury.gov/data/treasury-international-capital-tic-system-home-page/tic-forms-instructions/securities-a-us-transactions-with-foreign-residents-in-long-term-securities",
  ];
  const got = [];
  for (const p of pages) {
    const html = await get(p, { src: "tic" }); if (!html) continue;
    const links = [...html.matchAll(/href="([^"]+\.(?:csv|txt))"[^>]*>([^<]*)</gi)].map(m => ({ url: new URL(m[1], p).href, text: m[2].trim() }));
    note("tic", `${links.length} datalänkar på sidan`);
    status.sources.tic.links = links.slice(0, 80);
    for (const l of links.filter(l => /\.csv$/i.test(l.url)).slice(0, 12)) {
      const t = await get(l.url, { src: "tic" }); if (!t) continue;
      const name = path.basename(new URL(l.url).pathname);
      fs.writeFileSync(path.join(dir, name + ".gz"), zlib.gzipSync(t)); got.push({ name, text: l.text, bytes: t.length, head: t.slice(0, 600) });
      await sleep(1500);
    }
  }
  // Federal Reserves skattade flöden per land (bygger på TIC SLT)
  for (const u of ["https://www.federalreserve.gov/econres/notes/feds-notes/slt_ticpub.csv", "https://www.federalreserve.gov/econres/notes/feds-notes/slt_ticpub_data_definitions.txt"]) {
    const t = await get(u, { src: "tic" }); if (!t) continue;
    const name = path.basename(new URL(u).pathname);
    fs.writeFileSync(path.join(dir, name + ".gz"), zlib.gzipSync(t)); got.push({ name, bytes: t.length, head: t.slice(0, 600) });
  }
  status.sources.tic.files = got; status.sources.tic.count = got.length;
  note("tic", `${got.length} filer sparade`);
}

// ---------- 5. Avanza: månadens köp- och säljlista ----------
const MONTHS = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];
const strip = h => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr|li|h\d)>/gi, "\n").replace(/<\/t[dh]>/gi, "\t").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#(\d+);/g, (m, c) => String.fromCharCode(+c)).replace(/[ \u00a0]+/g, " ");
const PARSER = 4;   // höjs när tolkningen ändras: då läses sidor som misslyckats om
const names = t => t.replace(/\s+(som|vilket|vilka|efter|trots|när|medan)\s+.*$/i, "").replace(/\s+(under|i|denna|den här)\s+(månaden|månad).*$/i, "").replace(/\s+och\s+/g, ", ").split(/\s*,\s*/).map(x => x.replace(/^\d+\.\s*/, "").replace(/^(främst|framför allt|bland annat)\s+/i, "").replace(/[”"“]/g, "").trim()).filter(x => x && x.length < 60);
function parseLists(html) {
  const txt = strip(html).replace(/\s+/g, " ");
  let buy = null, sell = null;
  // nyare: "I juni nettoköper aktiespararna SpaceX, Micron Technology och EQT." / "I februari säljer aktiespararna främst Volvo B, Boliden och Lundin Gold."
  let m = txt.match(/(?:netto)?köper\s+(?:aktie)?(?:spararna|sparare|kunderna|aktiespararna)\s+(?:främst\s+|framför allt\s+)?([^.!?]{3,160}?)\./i); if (m) buy = names(m[1]);
  m = txt.match(/(?:netto)?säljer\s+(?:aktie)?(?:spararna|sparare|kunderna|aktiespararna)\s+(?:främst\s+|framför allt\s+)?([^.!?]{3,160}?)\./i); if (m) sell = names(m[1]);
  // äldre: "Månadens köplista toppas av Tele2, följt av Telia Company och Intrum."
  m = txt.match(/köplista(?:n)?\s+toppas\s+av\s+([^.!?]{2,80}?)(?:,?\s+följt\s+av\s+([^.!?]{2,120}?))?\./i); if (m && !buy) buy = names(m[1] + (m[2] ? ", " + m[2] : ""));
  m = txt.match(/säljlista(?:n)?\s+toppas\s+av\s+([^.!?]{2,80}?)(?:,?\s+följt\s+av\s+([^.!?]{2,120}?))?\./i); if (m && !sell) sell = names(m[1] + (m[2] ? ", " + m[2] : ""));
  // tabell med två kolumner (finns på en del sidor): ger hela topp 10
  for (const t of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows = [...t[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(r => [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => strip(c[1]).trim()));
    const h = rows.findIndex(r => r.length >= 2 && /k[öo]p/i.test(r[0]) && /s[äa]lj|s[åa]ld/i.test(r[1]));
    if (h >= 0) { const body = rows.slice(h + 1).filter(r => r.length >= 2 && (r[0] || r[1])); if (body.length >= 3) { const cl = x => x.replace(/^\d+\.\s*/, ""); buy = body.map(r => cl(r[0])).filter(Boolean); sell = body.map(r => cl(r[1])).filter(Boolean); } }
  }
  return (buy && buy.length) || (sell && sell.length) ? { buy: buy || [], sell: sell || [] } : null;
}
function pubMonth(html, slug, fallback) {   // månaden listan gäller: månadsnamnet i rubriken, året från publiceringsdatum
  let y = null, pm = null, day = 15, m;
  if ((m = html.match(/"datePublished"\s*:\s*"(\d{4})-(\d\d)-(\d\d)/)) || (m = html.match(/article:published_time"\s+content="(\d{4})-(\d\d)-(\d\d)/)) || (m = html.match(/datetime="(\d{4})-(\d\d)-(\d\d)/))) { y = +m[1]; pm = +m[2]; day = +m[3]; }
  if (!y && (m = strip(html).match(/(\d{1,2}) (januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december) (20\d\d) \d\d:\d\d/i))) { y = +m[3]; pm = MONTHS.indexOf(m[2].toLowerCase()) + 1; day = +m[1]; }
  if (!y && fallback) { y = +fallback.slice(0, 4); pm = +fallback.slice(5, 7); }
  if (!y) return null;
  const sm = MONTHS.findIndex(mn => slug.startsWith(mn)) + 1;
  if (sm) return `${sm > pm ? y - 1 : y}-${String(sm).padStart(2, "0")}`;
  if (day <= 10) { pm -= 1; if (!pm) { pm = 12; y -= 1; } }   // publicerat i början av månaden: gäller månaden innan
  return `${y}-${String(pm).padStart(2, "0")}`;
}
async function avanza() {
  let old = rd(path.join(OUT, "avanza.json"), { months: {} });
  if (old.parser !== PARSER) old = { months: {}, misses: {} };   // ny tolkning: läs om alla sidor (även Cisions äldre månader)
  const out = { fetched: new Date().toISOString(), parser: PARSER, months: old.months || {}, misses: old.misses || {} };
  const cand = new Map();   // url -> månad (ÅÅÅÅ-MM för pressmeddelandet)
  // a) Cision (äldre pressmeddelanden), månad för månad via sitemaps
  const now = new Date();
  for (let y = 2015; y <= now.getUTCFullYear(); y++) for (let m = 1; m <= 12; m++) {
    if (y === now.getUTCFullYear() && m > now.getUTCMonth() + 1) break;
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    if (out.misses["cision-" + ym]) continue;   // äldre månader läses bara en gång
    const gz = await get(`https://news.cision.com/sitemaps/se/sitemap_r_${ym}.xml.gz`, { binary: true, src: "avanza", tries: 2 });
    if (!gz) continue;
    let xml = ""; try { xml = zlib.gunzipSync(gz).toString("utf8"); } catch { xml = gz.toString("utf8"); }
    let n = 0;
    for (const mm of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const loc = mm[1], p = loc.match(/\/se\/(avanza[^/]*)\/r\/([^,]+),c\d+/);
      if (p && (MONTHS.some(mn => p[2].startsWith(mn)) || /sparar/.test(p[2])) && !/manadsstatistik|monthly|fond|rapport|kvartal|bokslut|delars|arsstamma|kallelse/.test(p[2])) { cand.set(loc, ym); n++; }
    }
    if (Date.UTC(y, m, 1) < Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)) out.misses["cision-" + ym] = n ? "klar" : "inga";
    await sleep(400);
  }
  note("avanza", `Cision: ${cand.size} möjliga pressmeddelanden`);
  // b) MFN (nyare pressmeddelanden)
  for (const listUrl of ["https://mfn.se/all/a/avanza-bank-holding?limit=2000", "https://mfn.se/a/avanza-bank-holding?limit=2000"]) {
    const html = await get(listUrl, { src: "avanza", tries: 2 }); if (!html) continue;
    let n = 0;
    for (const m of html.matchAll(/href="(\/a\/avanza-bank-holding\/[^"?#]+)"/g)) {
      const slug = m[1].split("/").pop();
      if ((MONTHS.some(mn => slug.startsWith(mn)) || /sparar/.test(slug)) && !/fond|manadsstatistik|monthly-statistics/.test(slug)) { cand.set(new URL(m[1], "https://mfn.se").href, null); n++; }
    }
    note("avanza", `MFN-lista ${listUrl}: ${n} möjliga`);
    if (n) break;
  }
  let ok = 0, fail = 0, sample = null; const debug = [];
  for (const [url, ym] of cand) {
    if (Object.values(out.months).some(x => x.url === url) || out.misses[url]) continue;
    const html = await get(url, { src: "avanza", tries: 2 }); if (!html) { out.misses[url] = "hämtning"; continue; }
    const L = parseLists(html), slug = decodeURIComponent(url.split("/").pop().split(",")[0]), month = pubMonth(html, slug, ym);
    if (L && month) { out.months[month] = { url, buy: L.buy.slice(0, 10), sell: L.sell.slice(0, 10) }; ok++; }
    else { out.misses[url] = "ingen lista"; fail++; if (debug.length < 3 && /sparar/.test(slug)) debug.push({ url, text: strip(html).replace(/\s+/g, " ").slice(0, 4000) }); }
    await sleep(900);
  }
  note("avanza", `${ok} nya månader, ${fail} utan lista, totalt ${Object.keys(out.months).length} månader`);
  if (debug.length) status.sources.avanza.debug = debug;
  wr("avanza.json", out);
  status.sources.avanza.count = Object.keys(out.months).length;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [k, fn] of [["ssga", ssga], ["cot", cot], ["tic", tic], ["avanza", avanza]]) {
    if (!want(k)) continue;
    status.sources[k] = status.sources[k] || { log: [] };
    try { await fn(); } catch (e) { note(k, `fel: ${e.stack || e.message}`); }
  }
  status.finished = new Date().toISOString();
  const prev = rd(path.join(OUT, "status.json"), {});
  wr("status.json", { ...prev, ...status, sources: { ...(prev.sources || {}), ...status.sources } });
}
if (process.argv[1] && process.argv[1].endsWith("flows.mjs")) main().catch(e => { console.error(e); process.exit(1); });
