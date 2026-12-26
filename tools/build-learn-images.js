/*
 * build-learn-images.js — 学習コンテンツの完成図(learn/images/*.svg)を作る(開発用。配布 zip には入れない)
 *
 *   node tools/build-learn-images.js [図の名前の一部]
 *
 * Edge のヘッドレスモードで Miru を開き、教材と同じスナップショットを読み込んで、教材の手順どおりに画面を操作し、
 * 「SVG保存」で図にする。教材の手順が実際の画面でできることの確認を兼ねる(警告・エラーが出たら失敗にする)。
 * Edge の場所は環境変数 MSEDGE で変えられる。
 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const execFile = promisify(require("node:child_process").execFile);
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
const LEARN = path.join(ROOT, "learn");
const PARALLEL = Math.max(1, Math.min(4, os.cpus().length >> 1)); // 同時に動かす Edge の数(1 つで複数の図を順に作る)
const EDGE = process.env.MSEDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

/* 操作は [CSS セレクター, 値]。値が true / false ならチェックの状態、文字列なら入力・選択する値、CLICK なら押す、
   note(番号, 文字) なら折れ線のその番号の点にコメントを付ける */
const width = (w) => ["#hist-value", String(w)];
const CLICK = { click: true };
const note = (index, text) => ["#chart", { note: index, text }];
const type = (t) => ['input[name="chartType"][value="' + t + '"]', true];
const PERCENT = ['input[name="histY"][value="percent"]', true];
const S1 = "01-data-types.miru.json", S2 = "02-choosing-charts.miru.json", S4 = "04-center-and-spread.miru.json", S5 = "05-comparing-groups.miru.json";
const byMethod = ["#split-col", "申請方法"];
// 教材の手順は続けて操作するので、前の図までの手順に足していく
const toDays = [["#col-type-2", "category"], ['[data-y="処理日数"]', true]];
const toOffice = [["#begin-zero", true], ["#x-col", "窓口"]];
const toStack = toOffice.concat([byMethod, type("stacked")]);
const toPie = toStack.concat([["#split-col", ""], ["#x-col", "申請方法"], type("pie")]);
const S6 = "06-time-series.miru.json", S7 = "07-correlation.miru.json", S7B = "07-spurious.miru.json", S7C = "07-day-of-month.miru.json", S8 = "08-regression.miru.json", S8B = "08-extrapolation.miru.json";
const y = (name, on) => ['[data-y="' + name + '"]', on];
// X 軸を変えると種類が折れ線になるので、散布図を選び直す(散布図は集計を使わない)
const scatterX = (x) => [["#x-col", x], type("scatter")];
const toAverage = [y("移動平均", true)];
const toFiscal = toAverage.concat([y("移動平均", false), type("bar"), ["#bucket", "fiscal"], ["#agg", "sum"]]);
const toYoy = toFiscal.concat([type("line"), ["#bucket", "raw"], ["#agg", "none"], y("申請件数", false), y("前年同月比", true)]);
const toPerCapita = scatterX("1万人あたりの椅子").concat([y("苦情の件数", false), y("1万人あたりの苦情", true)]);
const exWait = [type("histogram"), ["#x-col", "待ち時間"]];
const exReport = [["#x-col", "時間帯"], y("対応時間", false), y("満足度", false), y("待ち時間", true), ['[data-y-right="待ち時間"]', true], ["#agg", "count"], ["#agg-right", "avg"],
  ["#begin-zero", true], ["#chart-title", "待ち時間は 12・13 時台に長い"], ["#y2-title", "待ち時間の平均(分)"], ["#chart-note", "2026 年 1〜3 月の 320 件"], ["#chart-source", "電話対応の記録(架空のデータ)"]];
const exSatisfaction = scatterX("待ち時間").concat([y("対応時間", false), y("満足度", true), ["#show-corr", true]]);
const FIGURES = [
  { file: "01-code-mean.svg", snapshot: S1, steps: [] },
  { file: "01-days-mean.svg", snapshot: S1, steps: toDays },
  { file: "01-satisfaction.svg", snapshot: S1, steps: toDays.concat([type("histogram"), ["#x-col", "満足度"]]) },
  { file: "02-line.svg", snapshot: S2, steps: [] },
  { file: "02-line-zero.svg", snapshot: S2, steps: [["#begin-zero", true]] },
  { file: "02-bar.svg", snapshot: S2, steps: toOffice },
  { file: "02-stacked.svg", snapshot: S2, steps: toStack },
  { file: "02-pie.svg", snapshot: S2, steps: toPie },
  { file: "02-combo.svg", snapshot: S2, steps: toPie.concat([["#x-col", "受付日"], type("bar"), ["#bucket", "month"], ["#agg", "count"],
    ['[data-y="処理日数"]', true], ['[data-y-right="処理日数"]', true], ["#agg-right", "avg"]]) },
  { file: "04-mean-median.svg", snapshot: S4, steps: [] },
  { file: "04-filtered.svg", snapshot: S4, steps: [["#filter-add-col", "処理日数"], ["#filter-add", CLICK], ['[data-filter-id] input[id$="-max"]', "17"]] },
  { file: "04-split.svg", snapshot: S4, steps: [byMethod] },
  { file: "05-mean.svg", snapshot: S5, steps: [] },
  { file: "05-count.svg", snapshot: S5, steps: [["#agg", "count"], byMethod] },
  { file: "05-mean-split.svg", snapshot: S5, steps: [["#agg", "count"], byMethod, ["#agg", "avg"]] },
  { file: "05-histogram.svg", snapshot: S5, steps: [["#agg", "count"], byMethod, ["#agg", "avg"], type("histogram"), ["#hist-rule", "width"], width(5), PERCENT,
    ["#split-col", "窓口"], ["#filter-add-col", "窓口"], ["#filter-add", CLICK], ['[data-fv="北"]', false], ['[data-fv="南"]', false]] },
  { file: "06-line.svg", snapshot: S6, steps: [] },
  { file: "06-moving-average.svg", snapshot: S6, steps: toAverage },
  { file: "06-fiscal.svg", snapshot: S6, steps: toFiscal },
  { file: "06-yoy.svg", snapshot: S6, steps: toYoy },
  { file: "06-note.svg", snapshot: S6, steps: toYoy.concat([y("申請件数", true), y("前年同月比", false), ["#btn-note-mode", CLICK], note(30, "システム停止")]) },
  { file: "07-scatter.svg", snapshot: S7, steps: [] },
  { file: "07-split.svg", snapshot: S7, steps: [["#show-quadrant", false], byMethod] },
  { file: "07-chairs.svg", snapshot: S7B, steps: [] },
  { file: "07-per-capita.svg", snapshot: S7B, steps: toPerCapita },
  { file: "07-curve.svg", snapshot: S7C, steps: [] },
  { file: "08-scatter.svg", snapshot: S8, steps: [] },
  { file: "08-fit.svg", snapshot: S8, steps: [["#show-trend", true], ["#show-corr", true]] },
  { file: "08-partial.svg", snapshot: S8B, steps: [] },
  { file: "08-all.svg", snapshot: S8B, steps: [['[data-filter-id] button[aria-label$="条件を削除"]', CLICK]] },
  { file: "exercise-wait.svg", csv: "calls.csv", steps: exWait },
  { file: "exercise-report.svg", csv: "calls.csv", steps: exReport },
  { file: "exercise-satisfaction.svg", csv: "calls.csv", steps: exSatisfaction },
  { file: "03-width10.svg", snapshot: "03-distribution.miru.json", steps: [] },
  { file: "03-width1.svg", snapshot: "03-distribution.miru.json", steps: [width(1)] },
  { file: "03-split.svg", snapshot: "03-distribution.miru.json", steps: [width(1), ["#split-col", "申請方法"]] },
  { file: "03-cumulative.svg", snapshot: "03-distribution.miru.json", steps: [width(5), PERCENT, ["#hist-cum", true]] },
];

/** 検証用ページの中で動く処理(文字列にして埋め込む) */
function inPage(jobs) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  let out = null;
  let blob = null;
  window.addEventListener("error", (e) => out.errors.push(String(e.message)));
  const create = URL.createObjectURL;
  URL.createObjectURL = (b) => { blob = b; return create.call(URL, b); };
  HTMLAnchorElement.prototype.click = function () {};
  async function until(fn, label) {
    for (let i = 0; i < 100; i++) { if (fn()) return; await wait(50); }
    throw new Error("待ち時間を超えました: " + label);
  }
  async function run({ spec, text }) {
    blob = null;
    document.getElementById("chart-meta").textContent = ""; // 前の図の表示と見分ける
    const upload = document.getElementById("file-upload");
    upload.files.slice().forEach((f) => upload.removeFile(f.id)); // 前の図の設定を引き継ぐ提案を出さない
    upload.addFiles([new File([text], spec.snapshot || spec.csv)]);
    const meta = () => document.getElementById("chart-meta").textContent;
    await until(() => meta().startsWith("対象"), "グラフの表示"); // 読み込み中は別の文字が入る
    await wait(300);
    if (document.getElementById("load-result").hidden) document.getElementById("btn-data-settings").click();
    document.querySelectorAll("details").forEach((d) => { d.open = true; });
    for (const [sel, value] of spec.steps) {
      const e = document.querySelector(sel);
      if (!e) throw new Error("要素がありません: " + sel);
      if (e.disabled || !e.getClientRects().length && e.type !== "radio" && e.type !== "checkbox") throw new Error("操作できません: " + sel);
      if (value.text) {
        const pt = Chart.getChart(e).getDatasetMeta(0).data[value.note];
        const box = e.getBoundingClientRect();
        const at = { bubbles: true, button: 0, pointerId: 1, clientX: box.left + pt.x, clientY: box.top + pt.y };
        e.dispatchEvent(new PointerEvent("pointerdown", at));
        e.dispatchEvent(new PointerEvent("pointerup", at));
        const input = document.querySelector("#note-list textarea");
        input.value = value.text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await wait(300);
        continue;
      }
      if (value.click) { e.click(); await wait(300); continue; }
      if (typeof value === "boolean") e.checked = value;
      else {
        e.value = value;
        if (e.value !== value) throw new Error("値を選べません: " + sel + " = " + value);
      }
      e.dispatchEvent(new Event("input", { bubbles: true }));
      e.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(600);
    }
    out.banners = document.getElementById("banners").textContent.trim();
    out.meta = meta();
    out.summary = [...document.querySelectorAll("#summary-rows tr")].map((r) => [...r.children].map((c) => c.textContent.trim()).join(" | "));
    if (!document.getElementById("analysis-section").hidden) {
      out.summary.push("分析: " + [...document.querySelectorAll("#analysis-rows tr, #quadrant-rows tr")].map((r) => [...r.children].filter((c) => !c.hidden).map((c) => c.textContent.trim()).join(" | ")).join(" / "));
    }
    document.getElementById("btn-svg").click();
    await until(() => blob, "SVG の保存");
    out.svg = await blob.text();
  }
  (async () => {
    for (const job of jobs) {
      out = { errors: [] };
      results.push(out);
      await run(job).catch((e) => out.errors.push(String(e && e.message || e)));
    }
  })().then(() => {
    const pre = document.createElement("pre");
    pre.id = "learn-result";
    pre.textContent = btoa(unescape(encodeURIComponent(JSON.stringify(results))));
    document.body.appendChild(pre);
  });
}

async function build(specs, dir) {
  const arg = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
  const jobs = specs.map((spec) => ({ spec, text: fs.readFileSync(spec.csv ? path.join(LEARN, "data", spec.csv) : path.join(LEARN, "snapshots", spec.snapshot), "utf8") }));
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8")
    .replace("<head>", () => '<head><base href="' + pathToFileURL(ROOT + path.sep).href + '">')
    .replace("</body>", () => "<script>window.addEventListener('load', function () { (" + inPage + ")(" + arg(jobs) + "); });</script></body>");
  const page = path.join(dir, "page.html");
  fs.writeFileSync(page, html);
  const budget = specs.reduce((ms, s) => ms + 1500 + s.steps.length * 700, 3000);
  const { stdout: dom } = await execFile(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--allow-file-access-from-files",
    "--user-data-dir=" + path.join(dir, "profile"), "--window-size=1280,1000", "--virtual-time-budget=" + budget, "--dump-dom", pathToFileURL(page).href],
  { encoding: "utf8", maxBuffer: 1 << 28, timeout: 60000 });
  const m = /<pre id="learn-result">([^<]*)<\/pre>/.exec(dom);
  if (!m) throw new Error(specs.map((s) => s.file).join("、") + ": 結果を取り出せませんでした");
  JSON.parse(Buffer.from(m[1], "base64").toString("utf8")).forEach((r, k) => {
    const spec = specs[k];
    if (r.errors.length || r.banners || !r.svg) throw new Error(spec.file + ": " + JSON.stringify({ errors: r.errors, banners: r.banners }));
    // canvas2svg が付ける乱数の id を通し番号にして、作り直しても差分が出ないようにする
    let svg = r.svg;
    [...svg.matchAll(/ id="([A-Za-z]{12})"/g)].forEach((x, i) => { svg = svg.split(x[1]).join("c" + (i + 1)); });
    fs.writeFileSync(path.join(LEARN, "images", spec.file), svg.replace(/\r\n/g, "\n").trimEnd() + "\n");
    console.log(spec.file + "  " + r.meta + "\n  " + r.summary.join("\n  "));
  });
}

async function main(only) {
  const groups = Array.from({ length: PARALLEL }, () => []);
  FIGURES.filter((f) => f.file.includes(only)).forEach((f, i) => groups[i % PARALLEL].push(f));
  await Promise.all(groups.filter((g) => g.length).map(async (g) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "miru-learn-"));
    try {
      await build(g, dir);
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Edge が掴んでいる間は消せない */ }
    }
  }));
}

if (require.main === module) {
  main(process.argv[2] || "").catch((e) => { console.error(e.message); process.exitCode = 1; });
}
module.exports = { FIGURES };
