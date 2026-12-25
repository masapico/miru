// 学習コンテンツ(learn/)の検査: スナップショット・本文の数値・リンク
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
globalThis.Papa = require("../vendor/papaparse/papaparse.min.js");
const P = require("../js/parser.js");
const S = require("../js/schema.js");
const H = require("../js/histogram.js");
const A = require("../js/analysis.js");
const J = require("../js/project.js");
const { DATA, SNAPSHOTS, DRAWINGS } = require("../tools/build-learn.js");
const { FIGURES } = require("../tools/build-learn-images.js");

const LEARN = path.join(__dirname, "..", "learn");
const list = (dir, ext) => fs.readdirSync(path.join(LEARN, dir)).filter((f) => f.endsWith(ext));
const pages = list(".", ".html").map((f) => ({ name: f, html: fs.readFileSync(path.join(LEARN, f), "utf8") }));

const tables = {};
function loadTable(name) {
  if (tables[name]) return tables[name];
  const buf = fs.readFileSync(path.join(LEARN, "data", name));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
  return tables[name] = P.parse(P.decode(ab, "auto").text, { format: "auto", fileName: name, hasHeader: true });
}

/**
 * data-check の値を計算する。書き方は「データ 計算」
 *   データ: ファイル名/列名、ファイル名/列名?条件;条件(すべてに当てはまる行)、list:1,2,3
 *           条件は 列名=値・列名^=先頭の文字・列名<=値・列名>=値(数値か、年月などの文字列)
 *           ファイル名/列X,列Y と pairs:x:y,x:y は 2 つの量の組
 *   計算:   n・mean・median・sd など(VizHistogram.stats の項目)
 *           bin 幅 下限 count|pct|cum|cumpct(幅の倍数で区切った階級)
 *           range・cv(変動係数)・var(n−1 で割る分散)・sdn(n で割る標準偏差)・mode(最頻値)
 *           share 条件(条件に当てはまる行の割合 %)
 *           sum(合計)
 *           組では r・slope・intercept・r2・predict X・covn(n で割る共分散)・rmeans(X の値ごとに Y を平均した後の r)
 *           grouped 幅(度数分布表から求めた平均)
 */
function evaluate(expr) {
  const [src, what, ...args] = expr.trim().split(/\s+/);
  let values, pairs;
  if (src.startsWith("pairs:")) pairs = src.slice(6).split(",").map((s) => s.split(":").map(Number));
  else if (src.startsWith("list:")) values = src.slice(5).split(",").map(Number);
  else {
    const [, file, column, conds] = /^([^/]+)\/([^?]+)(?:\?(.+))?$/.exec(src);
    const t = loadTable(file);
    const col = (name) => { const i = t.columns.indexOf(name); assert.ok(i >= 0, "列がありません: " + name); return i; };
    const matcher = (cond) => {
      const [, name, op, value] = /^(.+?)(\^=|<=|>=|=)(.+)$/.exec(cond);
      const i = col(name);
      const num = (v) => (/^-?[\d.]+$/.test(v) ? Number(v) : v);
      return (r) => (op === "=" ? r[i] === value : op === "^=" ? r[i].startsWith(value)
        : r[i] !== "" && (op === "<=" ? num(r[i]) <= num(value) : num(r[i]) >= num(value)));
    };
    const rows = (conds ? conds.split(";") : []).reduce((rs, cond) => rs.filter(matcher(cond)), t.rows);
    assert.ok(rows.length, "当てはまる行がありません: " + expr);
    if (what === "share") return (rows.filter(matcher(args[0])).length / rows.length) * 100;
    const read = (name) => rows.map((r) => S.toNumber(r[col(name)]));
    if (column.includes(",")) {
      const [xs, ys] = column.split(",").map(read);
      pairs = xs.map((x, i) => [x, ys[i]]).filter((p) => p[0] !== null && p[1] !== null);
    } else values = read(column).filter((v) => v !== null);
  }
  if (pairs) {
    const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
    let pts = pairs.map(([x, y]) => ({ x, y }));
    if (what === "covn") {
      const mx = mean(pts.map((p) => p.x)), my = mean(pts.map((p) => p.y));
      return mean(pts.map((p) => (p.x - mx) * (p.y - my)));
    }
    if (what === "rmeans") pts = [...new Set(pts.map((p) => p.x))].map((x) => ({ x, y: mean(pts.filter((p) => p.x === x).map((p) => p.y)) }));
    if (what === "r" || what === "rmeans") return A.pearson(pts);
    const fit = A.linearFit(pts);
    if (what === "predict") return fit.slope * Number(args[0]) + fit.intercept;
    assert.ok(what in fit, "計算の名前が違います: " + expr);
    return fit[what];
  }
  values.sort((a, b) => a - b);
  if (what === "bin" || what === "grouped") {
    const bins = H.makeBins(values, { rule: "width", width: Number(args[0]) });
    const counts = H.countBins(bins, values);
    if (what === "grouped") return bins.bins.reduce((s, b, i) => s + b.mid * counts[i], 0) / values.length;
    const k = bins.bins.findIndex((b) => b.lo === Number(args[1]));
    assert.ok(k >= 0, "階級がありません: " + expr);
    const cum = counts.slice(0, k + 1).reduce((a, b) => a + b, 0);
    const out = { count: counts[k], pct: (counts[k] / values.length) * 100, cum, cumpct: (cum / values.length) * 100 };
    assert.ok(args[2] in out, "計算の名前が違います: " + expr);
    return out[args[2]];
  }
  const st = H.stats(values);
  const count = (v) => values.filter((x) => x === v).length;
  Object.assign(st, {
    sum: values.reduce((a, b) => a + b, 0), range: st.max - st.min, cv: st.sd / st.mean, var: st.sd ** 2, sdn: st.sd * Math.sqrt((st.n - 1) / st.n),
    mode: values.reduce((a, b) => (count(b) > count(a) ? b : a)),
  });
  assert.ok(what in st, "計算の名前が違います: " + expr);
  return st[what];
}

test("教材のデータは生成スクリプトの出力と一致する", () => {
  assert.deepStrictEqual(list("data", ".csv").sort(), Object.keys(DATA).sort());
  for (const [name, make] of Object.entries(DATA)) {
    assert.ok(fs.readFileSync(path.join(LEARN, "data", name), "utf8") === make(), name + " が違います(node tools/build-learn.js で作り直す)");
  }
});

test("日ごとの受付件数の合計は、月次の申請件数と一致する", () => {
  const read = (f) => fs.readFileSync(path.join(LEARN, "data", f), "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(","));
  const totals = {};
  for (const [date, , n] of read("daily.csv")) totals[date.slice(0, 7)] = (totals[date.slice(0, 7)] || 0) + Number(n);
  assert.deepStrictEqual(Object.keys(totals), ["2025-06", "2025-07", "2025-08"]);
  for (const [ym, n] of read("monthly.csv")) if (ym in totals) assert.strictEqual(totals[ym], Number(n), ym);
});

test("スナップショットは警告なく読め、同梱データが learn/data と一致する", async () => {
  assert.deepStrictEqual(list("snapshots", ".miru.json").sort(), SNAPSHOTS.map((s) => s.file).sort());
  for (const spec of SNAPSHOTS) {
    const { project: p, warnings } = J.parse(fs.readFileSync(path.join(LEARN, "snapshots", spec.file), "utf8"));
    assert.deepStrictEqual(warnings, [], spec.file);
    const bytes = Buffer.from(await J.decodeData(p.data));
    assert.ok(bytes.equals(fs.readFileSync(path.join(LEARN, "data", p.source.name))), spec.file + " のデータが違います");
    assert.strictEqual(await J.sha256(bytes), p.source.sha256, spec.file);
    const c = p.chart;
    const names = p.columns.map((x) => x.name);
    [c.x, c.split].concat(c.ys.map((y) => y.name), c.filters.map((f) => f.col)).filter(Boolean)
      .forEach((n) => assert.ok(names.includes(n), spec.file + ": 列「" + n + "」がありません"));
  }
});

test("本文の数値は Miru の計算結果と一致する", () => {
  let checked = 0;
  for (const { name, html } of pages) {
    const re = /data-check="([^"]+)">([^<]*)</g;
    for (let m = re.exec(html); m; m = re.exec(html)) {
      const text = m[2].trim();
      assert.match(text, /^-?\d+(\.\d+)?$/, name + ": 数値ではありません: " + m[0]);
      const decimals = (text.split(".")[1] || "").length;
      const actual = evaluate(m[1]);
      // 本文に書いた桁で四捨五入した値と比べる
      assert.ok(Math.abs(actual - Number(text)) <= 0.5 * 10 ** -decimals + 1e-9, name + ": " + m[1] + " は " + actual + "(本文は " + text + ")");
      checked++;
    }
    assert.strictEqual((html.match(/data-check=/g) || []).length, (html.match(/data-check="[^"]+">[^<]*</g) || []).length, name);
  }
  assert.ok(checked > 0);
});

test("リンク・画像の参照先があり、外部の読み込みやスクリプトがない", () => {
  const used = new Set();
  for (const { name, html } of pages) {
    assert.doesNotMatch(html, /<script|\son[a-z]+=|https?:\/\//i, name);
    assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'/, name);
    for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      if (m[1].startsWith("data:")) continue; // スナップショットの保存リンク(別のテストで調べる)
      const [file, hash] = m[1].split("#");
      const full = file ? path.join(LEARN, file) : path.join(LEARN, name);
      assert.ok(fs.existsSync(full), name + ": " + m[1] + " がありません");
      if (hash) assert.ok(fs.readFileSync(full, "utf8").includes('id="' + hash + '"'), name + ": " + m[1] + " がありません");
      if (file.startsWith("images/")) used.add(file.slice(7));
    }
    for (const m of html.matchAll(/<img [^>]*>/g)) assert.match(m[0], /alt="[^"]+"/, name);
  }
  const images = list("images", ".svg").sort();
  assert.deepStrictEqual(images, FIGURES.map((f) => f.file).concat(Object.keys(DRAWINGS)).sort());
  assert.deepStrictEqual(images.filter((f) => !used.has(f)), [], "使っていない図");
});

test("スナップショットの保存リンクは learn/snapshots と同じ内容で、目次と章のページにある", () => {
  const linked = {};
  for (const { name, html } of pages) {
    for (const [a] of html.matchAll(/<a data-snapshot=[^>]*>/g)) {
      const file = /data-snapshot="([^"]+)"/.exec(a)[1];
      assert.ok(a.includes('download="' + file + '"'), name + ": download のファイル名が違います");
      const m = /href="data:application\/json;base64,([^"]+)"/.exec(a);
      assert.ok(m, name + ": " + file + " が埋め込まれていません(node tools/build-learn.js を実行する)");
      const text = Buffer.from(m[1], "base64").toString("utf8");
      assert.ok(text === fs.readFileSync(path.join(LEARN, "snapshots", file), "utf8"), name + ": " + file + " の内容が古い");
      (linked[file] = linked[file] || new Set()).add(name === "index.html" ? "index" : "chapter");
    }
    for (const [a] of html.matchAll(/<a data-csv=[^>]*>/g)) {
      const file = /data-csv="([^"]+)"/.exec(a)[1];
      assert.ok(a.includes('download="' + file + '"'), name + ": download のファイル名が違います");
      const m = /href="data:text\/csv;base64,([^"]+)"/.exec(a);
      assert.ok(m && Buffer.from(m[1], "base64").equals(fs.readFileSync(path.join(LEARN, "data", file))), name + ": " + file + " の内容が古い");
    }
    assert.ok(!/href="(?:snapshots|data)\//.test(html), name + ": スナップショットへの直接のリンクは file:// で保存できません");
  }
  for (const s of SNAPSHOTS) assert.deepStrictEqual([...(linked[s.file] || [])].sort(), ["chapter", "index"], s.file);
});

test("用語索引と、各章の用語の位置が対応している", () => {
  const index = pages.find((p) => p.name === "index.html").html;
  const linked = [...index.matchAll(/href="([^"#]+#t-[^"]+)"/g)].map((m) => m[1]).sort();
  const ids = pages.flatMap(({ name, html }) => [...html.matchAll(/id="(t-[^"]+)"/g)].map((m) => name + "#" + m[1])).sort();
  assert.ok(ids.length > 0);
  assert.deepStrictEqual(linked, ids);
});

test("許諾の要る検定の名称を使わない", () => {
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");
  for (const { name, html } of pages.concat({ name: "README.md", html: readme })) assert.ok(!html.includes("統計検定"), name);
});
