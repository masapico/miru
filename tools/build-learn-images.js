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
const PARALLEL = 3; // 同時に動かす Edge の数
const EDGE = process.env.MSEDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

/* 操作は [CSS セレクター, 値]。値が true / false ならチェックの状態、文字列なら入力・選択する値 */
const width = (w) => ["#hist-value", String(w)];
const PERCENT = ['input[name="histY"][value="percent"]', true];
const FIGURES = [
  { file: "03-width10.svg", snapshot: "03-distribution.miru.json", steps: [] },
  { file: "03-width1.svg", snapshot: "03-distribution.miru.json", steps: [width(1)] },
  { file: "03-split.svg", snapshot: "03-distribution.miru.json", steps: [width(1), ["#split-col", "申請方法"]] },
  { file: "03-cumulative.svg", snapshot: "03-distribution.miru.json", steps: [width(5), PERCENT, ["#hist-cum", true]] },
];

/** 検証用ページの中で動く処理(文字列にして埋め込む) */
function inPage(spec, snapshotText) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { errors: [] };
  window.addEventListener("error", (e) => out.errors.push(String(e.message)));
  async function until(fn, label) {
    for (let i = 0; i < 100; i++) { if (fn()) return; await wait(50); }
    throw new Error("待ち時間を超えました: " + label);
  }
  async function run() {
    let blob = null;
    const create = URL.createObjectURL;
    URL.createObjectURL = (b) => { blob = b; return create.call(URL, b); };
    HTMLAnchorElement.prototype.click = function () {};
    document.getElementById("file-upload").addFiles([new File([snapshotText], spec.snapshot)]);
    const meta = () => document.getElementById("chart-meta").textContent;
    await until(meta, "グラフの表示");
    await wait(300);
    for (const [sel, value] of spec.steps) {
      const e = document.querySelector(sel);
      if (!e) throw new Error("要素がありません: " + sel);
      if (e.disabled || !e.getClientRects().length && e.type !== "radio" && e.type !== "checkbox") throw new Error("操作できません: " + sel);
      if (typeof value === "boolean") e.checked = value;
      else {
        e.value = value;
        if (e.value !== value) throw new Error("値を選べません: " + sel + " = " + value);
      }
      e.dispatchEvent(new Event("input", { bubbles: true }));
      e.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(500);
    }
    out.banners = document.getElementById("banners").textContent.trim();
    out.meta = meta();
    out.summary = [...document.querySelectorAll("#summary-rows tr")].map((r) => [...r.children].map((c) => c.textContent.trim()).join(" | "));
    document.getElementById("btn-svg").click();
    await until(() => blob, "SVG の保存");
    out.svg = await blob.text();
  }
  run().catch((e) => out.errors.push(String(e && e.message || e))).then(() => {
    const pre = document.createElement("pre");
    pre.id = "learn-result";
    pre.textContent = btoa(unescape(encodeURIComponent(JSON.stringify(out))));
    document.body.appendChild(pre);
  });
}

async function build(spec, dir) {
  const text = fs.readFileSync(path.join(LEARN, "snapshots", spec.snapshot), "utf8");
  const arg = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8")
    .replace("<head>", () => '<head><base href="' + pathToFileURL(ROOT + path.sep).href + '">')
    .replace("</body>", () => "<script>window.addEventListener('load', function () { (" + inPage + ")(" + arg(spec) + ", " + arg(text) + "); });</script></body>");
  const page = path.join(dir, "page.html");
  fs.writeFileSync(page, html);
  const { stdout: dom } = await execFile(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--allow-file-access-from-files",
    "--user-data-dir=" + path.join(dir, "profile"), "--window-size=1280,1000", "--virtual-time-budget=15000", "--dump-dom", pathToFileURL(page).href],
  { encoding: "utf8", maxBuffer: 1 << 28, timeout: 60000 });
  const m = /<pre id="learn-result">([^<]*)<\/pre>/.exec(dom);
  if (!m) throw new Error(spec.file + ": 結果を取り出せませんでした");
  const r = JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
  if (r.errors.length || r.banners || !r.svg) throw new Error(spec.file + ": " + JSON.stringify({ errors: r.errors, banners: r.banners }));
  // canvas2svg が付ける乱数の id を通し番号にして、作り直しても差分が出ないようにする
  let svg = r.svg;
  [...svg.matchAll(/ id="([A-Za-z]{12})"/g)].forEach((x, i) => { svg = svg.split(x[1]).join("c" + (i + 1)); });
  fs.writeFileSync(path.join(LEARN, "images", spec.file), svg.replace(/\r\n/g, "\n").trimEnd() + "\n");
  console.log(spec.file + "  " + r.meta + "\n  " + r.summary.join("\n  "));
}

async function main(only) {
  const queue = FIGURES.filter((f) => f.file.includes(only));
  async function worker() {
    for (let spec = queue.shift(); spec; spec = queue.shift()) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "miru-learn-"));
      try {
        await build(spec, dir);
      } finally {
        try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Edge が掴んでいる間は消せない */ }
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker));
}

if (require.main === module) {
  main(process.argv[2] || "").catch((e) => { console.error(e.message); process.exitCode = 1; });
}
module.exports = { FIGURES };
