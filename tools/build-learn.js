/*
 * build-learn.js — 学習コンテンツ(learn/)のデータとスナップショットを作る(開発用。配布 zip には入れない)
 *
 *   node tools/build-learn.js
 *
 * データはすべて架空のもので、固定のシードの擬似乱数から作る(何度実行しても同じ CSV になる)。
 * データを変えると本文の数値も変わるので、実行した後は node --test tests/learn.test.js で本文と照合する。
 *
 * スナップショットは learn/snapshots/ に書き出し、教材のページの <a data-snapshot="ファイル名"> の href にも埋め込む。
 * ページを file:// で開くと、ファイルへのリンクは download 属性が効かず JSON が表示されてしまうため(data: なら保存される)。
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
global.Papa = require("../vendor/papaparse/papaparse.min.js"); // parser.js が使う
const P = require("../js/parser.js");
const S = require("../js/schema.js");
const H = require("../js/histogram.js");
const T = require("../js/transform.js");
const J = require("../js/project.js");

const LEARN = path.join(__dirname, "..", "learn");
const SAVED_AT = "2026-01-01T00:00:00.000Z";

/* ---------- 擬似乱数 ---------- */

function rng(seed) {
  let a = seed >>> 0;
  const next = () => { // mulberry32
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()),
    pick: (pairs) => { // [[値, 重み], …]
      let r = next() * pairs.reduce((s, p) => s + p[1], 0);
      for (const [v, w] of pairs) { r -= w; if (r < 0) return v; }
      return pairs[pairs.length - 1][0];
    },
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const pad = (n, w) => String(n).padStart(w, "0");

/* ---------- requests.csv: 申請の明細 ---------- */

/**
 * 処理日数は、電子申請(短い)と紙の申請(長い)の 2 つの山が重なった、右に裾が長い分布にする。
 * 書類が多いほど長くかかり、窓口によって紙の割合が違う。ごく一部に差し戻しで長引いた申請がある。
 */
function requests() {
  const r = rng(20260401);
  const offices = [["101", "中央", 0.35, 170], ["102", "北", 0.75, 60], ["103", "南", 0.45, 110], ["104", "西", 0.6, 60]];
  const start = Date.UTC(2025, 3, 1);
  const rows = [];
  while (rows.length < 400) {
    const day = new Date(start + r.int(0, 364) * 864e5);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    const [code, office, paper] = r.pick(offices.map((o) => [o, o[3]]));
    const method = r.next() < paper ? "紙" : "電子";
    const kind = r.pick([["新規", 45], ["更新", 35], ["変更", 20]]);
    const docs = clamp(Math.round((kind === "新規" ? 5 : 3) + r.normal() * 1.5), 1, 10);
    const base = method === "紙" ? 9.5 : 2.2;
    let days = base + docs * 0.55 + r.normal() * (method === "紙" ? 2.6 : 1.1);
    if (r.next() < 0.025) days += r.int(12, 26); // 差し戻し
    days = Math.max(1, Math.round(days));
    const satisfaction = clamp(Math.round(4.9 - days * 0.12 + r.normal() * 0.8), 1, 5);
    rows.push({ day, code, office, kind, method, docs, days, satisfaction });
  }
  rows.sort((a, b) => a.day - b.day);
  return toCsv(["受付番号", "受付日", "窓口コード", "窓口", "申請区分", "申請方法", "書類数", "処理日数", "満足度"],
    rows.map((o, i) => ["R" + pad(i + 1, 4), o.day.toISOString().slice(0, 10), o.code, o.office, o.kind, o.method, o.docs, o.days, o.satisfaction]));
}

/** Excel でも文字化けせずに開けるよう、BOM 付き UTF-8・CRLF にする */
function toCsv(header, rows) {
  return "\uFEFF" + [header].concat(rows).map((r) => r.join(",")).join("\r\n") + "\r\n";
}

/* ---------- 教材の一覧 ---------- */

const DATA = { "requests.csv": requests };

const COLORS = { 電子: "#3460fb", 紙: "#fb5b01" }; // chart-view.js の PALETTE の 1・2 番目
// 円グラフの色は並び順で決まるので、ほかの図の電子・紙と同じ色を指定しておく
const PIE_COLORS = Object.fromEntries(Object.keys(COLORS).map((k) => [T.colorKey("p", "申請方法", k), COLORS[k]]));
const SOURCE = { source: "架空のデータ" };

const SNAPSHOTS = [
  {
    file: "01-data-types.miru.json",
    data: "requests.csv",
    chart: { chartType: "bar", x: "申請区分", ys: [{ name: "窓口コード" }], agg: "avg", labels: SOURCE },
  },
  {
    file: "02-choosing-charts.miru.json",
    data: "requests.csv",
    chart: { chartType: "line", x: "受付日", bucket: "month", ys: [], agg: "count", aggRight: "avg", labels: SOURCE, colors: PIE_COLORS },
  },
  {
    file: "03-distribution.miru.json",
    data: "requests.csv",
    chart: {
      chartType: "histogram", x: "処理日数", agg: "none",
      histogram: { rule: "width", value: 10 },
      labels: { title: "申請の処理日数の分布", xTitle: "処理日数(日)", source: "架空のデータ" },
    },
  },
  {
    file: "04-center-and-spread.miru.json",
    data: "requests.csv",
    chart: {
      chartType: "histogram", x: "処理日数", agg: "none",
      histogram: { rule: "width", value: 1, mean: true, median: true },
      labels: { xTitle: "処理日数(日)", source: "架空のデータ" },
    },
  },
  {
    file: "05-comparing-groups.miru.json",
    data: "requests.csv",
    chart: { chartType: "bar", x: "窓口", ys: [{ name: "処理日数" }], agg: "avg", labels: SOURCE },
  },
];

/* ---------- Miru では描けない図(箱ひげ図・帯グラフ) ---------- */

const svgText = (x, y, s, attr) => '<text x="' + x + '" y="' + y + '" ' + (attr || "") + ">" + s + "</text>";
const svgDoc = (w, h, body) => '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h +
  '" font-family="Noto Sans JP, Hiragino Sans, Yu Gothic UI, Meiryo, sans-serif" font-size="14" fill="#333333">\n<rect width="' + w + '" height="' + h + '" fill="#ffffff"/>\n' +
  body.join("\n") + "\n</svg>\n";

function records(csv) {
  const t = P.parse(csv.replace(/^\uFEFF/, ""), { format: "auto", fileName: "x.csv", hasHeader: true });
  return t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));
}

/** 申請方法ごとの処理日数の箱ひげ図。ひげは箱の端から四分位範囲の 1.5 倍以内にある最も遠い値まで */
function boxplot(csv) {
  const rows = records(csv);
  const X = (v) => 80 + v * 15.5;
  const out = [];
  for (let v = 0; v <= 40; v += 5) {
    out.push('<line x1="' + X(v) + '" x2="' + X(v) + '" y1="40" y2="230" stroke="#e6e6e6"/>', svgText(X(v), 250, v, 'text-anchor="middle"'));
  }
  out.push(svgText(X(20), 276, "処理日数(日)", 'text-anchor="middle"'));
  ["電子", "紙"].forEach((name, i) => {
    const vals = rows.filter((r) => r.申請方法 === name).map((r) => Number(r.処理日数)).sort((a, b) => a - b);
    const st = H.stats(vals);
    const inside = vals.filter((v) => v >= st.q1 - 1.5 * st.iqr && v <= st.q3 + 1.5 * st.iqr);
    const lo = inside[0], hi = inside[inside.length - 1], y = 90 + i * 90, c = COLORS[name];
    const line = (x1, x2, y1, y2, w) => '<line x1="' + X(x1) + '" x2="' + X(x2) + '" y1="' + y1 + '" y2="' + y2 + '" stroke="' + c + '" stroke-width="' + (w || 2) + '"/>';
    out.push(svgText(62, y + 5, name, 'text-anchor="end" font-weight="bold"'),
      line(lo, st.q1, y, y), line(st.q3, hi, y, y), line(lo, lo, y - 12, y + 12), line(hi, hi, y - 12, y + 12),
      '<rect x="' + X(st.q1) + '" y="' + (y - 24) + '" width="' + (X(st.q3) - X(st.q1)) + '" height="48" fill="' + c + '" fill-opacity="0.2" stroke="' + c + '" stroke-width="2"/>',
      line(st.median, st.median, y - 24, y + 24, 4));
    [...new Set(vals.filter((v) => v < lo || v > hi))].forEach((v) => out.push('<circle cx="' + X(v) + '" cy="' + y + '" r="4" fill="none" stroke="' + c + '" stroke-width="2"/>'));
  });
  return svgDoc(749, 290, out);
}

/** 窓口ごとの申請方法の割合の帯グラフ */
function band(csv) {
  const rows = records(csv);
  const X = (p) => 80 + p * 6.2;
  const out = [];
  ["電子", "紙"].forEach((m, i) => out.push('<rect x="' + (300 + i * 90) + '" y="14" width="14" height="14" fill="' + COLORS[m] + '"/>', svgText(320 + i * 90, 26, m)));
  ["北", "中央", "南", "西"].forEach((o, i) => {
    const mine = rows.filter((r) => r.窓口 === o), y = 48 + i * 48;
    const e = mine.filter((r) => r.申請方法 === "電子").length / mine.length * 100;
    const label = (x, p, fill) => svgText(x.toFixed(1), y + 23, p.toFixed(1) + "%", 'text-anchor="middle" font-weight="bold" fill="' + fill + '"');
    out.push(svgText(68, y + 22, o, 'text-anchor="end" font-weight="bold"'),
      '<rect x="' + X(0) + '" y="' + y + '" width="' + (e * 6.2).toFixed(1) + '" height="34" fill="' + COLORS.電子 + '"/>',
      '<rect x="' + X(e).toFixed(1) + '" y="' + y + '" width="' + ((100 - e) * 6.2).toFixed(1) + '" height="34" fill="' + COLORS.紙 + '"/>',
      label(X(e / 2), e, "#ffffff"), label(X((100 + e) / 2), 100 - e, "#1a1a1a"));
  });
  for (let p = 0; p <= 100; p += 20) out.push(svgText(X(p), 262, p + "%", 'text-anchor="middle"'));
  return svgDoc(749, 280, out);
}

const DRAWINGS = { "04-boxplot.svg": [boxplot, "requests.csv"], "05-band.svg": [band, "requests.csv"] };

/** 列の型は Miru と同じ推定で決め、設定の欠けた項目は project.js の既定値で補う */
async function snapshot(spec, csv) {
  const buf = new TextEncoder().encode(csv);
  const table = P.parse(P.decode(buf.buffer, "auto").text, { format: "auto", fileName: spec.data, hasHeader: true });
  const defs = S.infer(table, { tz: "JST", fyStart: 4 });
  const raw = {
    savedAt: SAVED_AT,
    app: "miru",
    source: { name: spec.data, size: buf.length, sha256: await J.sha256(buf), columns: table.sourceColumns },
    data: await J.encodeData(buf),
    load: {},
    columns: defs.map((c) => ({ index: c.index, source: table.sourceColumns[c.index], name: c.name, type: c.type, dtFormat: c.dtFormat || null })),
    chart: spec.chart,
  };
  return J.serialize(J.parse(J.serialize(raw)).project) + "\n";
}

const dataUrl = (text) => "data:application/json;base64," + Buffer.from(text, "utf8").toString("base64");

/** 教材のページの保存リンクに、スナップショットを埋め込む */
function embedSnapshots(texts) {
  for (const name of fs.readdirSync(LEARN).filter((f) => f.endsWith(".html"))) {
    const file = path.join(LEARN, name);
    const before = fs.readFileSync(file, "utf8");
    const after = before.replace(/(<a data-snapshot="([^"]+)"[^>]* href=")[^"]*"/g, (m, head, snap) => {
      if (!texts[snap]) throw new Error(name + ": スナップショット " + snap + " がありません");
      return head + dataUrl(texts[snap]) + '"';
    });
    if (after !== before) fs.writeFileSync(file, after);
  }
}

async function main() {
  const csv = {};
  for (const name of Object.keys(DATA)) {
    csv[name] = DATA[name]();
    fs.writeFileSync(path.join(LEARN, "data", name), csv[name]);
  }
  for (const [name, [draw, data]] of Object.entries(DRAWINGS)) fs.writeFileSync(path.join(LEARN, "images", name), draw(csv[data]));
  const texts = {};
  for (const spec of SNAPSHOTS) {
    texts[spec.file] = await snapshot(spec, csv[spec.data]);
    fs.writeFileSync(path.join(LEARN, "snapshots", spec.file), texts[spec.file]);
  }
  embedSnapshots(texts);
  console.log("データ " + Object.keys(DATA).length + " 件、スナップショット " + SNAPSHOTS.length + " 件を作りました");
}

module.exports = { DATA, SNAPSHOTS, DRAWINGS };
if (require.main === module) main();
