// node --test tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// PapaParse はブラウザ同様グローバルに置く
globalThis.Papa = require("../vendor/papaparse/papaparse.min.js");
const D = require("../js/datetime.js");
const P = require("../js/parser.js");
const S = require("../js/schema.js");
const T = require("../js/transform.js");

const display = { tz: "JST", calendar: "gregorian", fyStart: 4 };

function load(text, fileName, opt) {
  const table = P.parse(text, Object.assign({ fileName }, opt));
  const defs = S.infer(table, display);
  const cols = {}, mat = {};
  defs.forEach((c) => { cols[c.name] = c; mat[c.name] = S.materialize(table, c, display); });
  return { table, defs, ctx: { cols, mat, rowCount: table.rows.length } };
}

/** 接続数ログと同じ形式の JSONL を生成(10 分間隔、途中に欠測あり) */
function makeConnectionLog() {
  const lines = [];
  const pad = (n) => String(n).padStart(2, "0");
  let t = Date.UTC(2026, 9, 30, 7, 42, 16); // 2026-10-30T16:42:16+09:00
  for (let i = 0; i < 400; i++, t += 600000) {
    if (i >= 150 && i < 200) continue; // 収集停止
    const d = new Date(t + 9 * 3600000);
    const time = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+09:00`;
    const online = (i * 7) % 6;
    lines.push(JSON.stringify({ time, online_users: online, total_connections: online + (i % 2), enabled_users: 58, utilization_rate: Math.round((online / 58) * 1000) / 10 }));
  }
  return lines.join("\n") + "\n";
}

test("接続数ログ形式の JSONL", () => {
  const text = makeConnectionLog();
  const { table, defs, ctx } = load(text, "connection_counts.log");
  assert.equal(table.format, "jsonl");
  assert.equal(table.errorCount, 0);
  assert.deepEqual(defs.map((d) => d.type), ["datetime", "number", "number", "number", "number"]);
  assert.equal(defs[0].granularity, "second");

  const raw = T.build(ctx, { chartType: "line", x: "time", ys: [{ name: "online_users" }, { name: "utilization_rate", right: true }], agg: "none", bucket: "raw", display });
  assert.equal(raw.xKind, "time");
  assert.equal(raw.sharedX, true);
  assert.equal(raw.series.length, 2);
  assert.equal(raw.series[0].data.length, table.rows.length);
  assert.equal(raw.series[1].axis, "y2");

  const daily = T.build(ctx, { chartType: "bar", x: "time", ys: [{ name: "online_users" }], agg: "max", bucket: "day", display });
  assert.equal(daily.xKind, "time");
  const firstDay = D.format(daily.series[0].data[0].x, "day", display);
  assert.equal(firstDay, "2026/10/30");
  const maxByHand = Math.max(...table.rows.filter((r) => r[0].startsWith("2026-10-30")).map((r) => r[1]));
  assert.equal(daily.series[0].data[0].y, maxByHand);

  const csv = T.toCSV(T.toTable(daily, display));
  assert.match(csv.split("\r\n")[1], /^2026-10-30T00:00:00\+09:00,/);
});

test("和暦の月次 CSV(行順ばらばら)→ 時刻順・年度集計", () => {
  const csv = [
    "年月,地域,件数",
    "令和8年6月,東京,30",
    "令和8年4月,東京,10",
    "令和8年5月,東京,20",
    "令和8年4月,大阪,5",
    "令和9年3月,大阪,7",
    "令和9年4月,東京,1",
  ].join("\n");
  const { defs, ctx } = load(csv, "m.csv");
  assert.deepEqual(defs.map((d) => [d.type, d.dtFormat, d.granularity]), [
    ["datetime", "wareki", "month"], ["category", null, null], ["number", null, null],
  ]);
  const r = T.build(ctx, { chartType: "line", x: "年月", ys: [{ name: "件数" }], agg: "none", bucket: "raw", display });
  assert.equal(r.xKind, "time");
  const xs = r.series[0].data.map((p) => D.format(p.x, "month", Object.assign({}, display, { calendar: "japanese" })));
  assert.deepEqual(xs, ["令和8年4月", "令和8年4月", "令和8年5月", "令和8年6月", "令和9年3月", "令和9年4月"]);

  const fy = T.build(ctx, { chartType: "bar", x: "年月", ys: [{ name: "件数" }], agg: "sum", bucket: "fiscal", display: Object.assign({}, display, { calendar: "japanese" }) });
  assert.equal(fy.xKind, "period");
  assert.deepEqual(fy.labels, ["令和8年度", "令和9年度"]);
  assert.deepEqual(fy.series[0].data, [72, 1]);

  const split = T.build(ctx, { chartType: "stacked", x: "年月", ys: [{ name: "件数" }], split: "地域", agg: "sum", bucket: "month", display });
  assert.deepEqual(split.series.map((s) => s.label), ["東京", "大阪"]);

  const filtered = T.build(ctx, { chartType: "line", x: "年月", ys: [{ name: "件数" }], agg: "none", bucket: "raw", filters: [{ col: "地域", kind: "values", values: ["大阪"] }], display });
  assert.equal(filtered.rowsUsed, 2);

  // 年度データは欠けた年度も軸に並ぶ
  const { ctx: c2 } = load("年度,値\n令和3年度,1\n令和5年度,3\n", "f.csv");
  const g = T.build(c2, { chartType: "bar", x: "年度", ys: [{ name: "値" }], agg: "none", bucket: "raw", display });
  assert.deepEqual(g.labels, ["2021年度", "2022年度", "2023年度"]);
  assert.deepEqual(g.series[0].data, [1, null, 3]);
});

test("Shift_JIS・引用符・カンマ入り CSV", () => {
  const sjis = fs.readFileSync(path.join(__dirname, "fixtures/sjis.csv"));
  const dec = P.decode(sjis.buffer.slice(sjis.byteOffset, sjis.byteOffset + sjis.length), "auto");
  assert.equal(dec.encoding, "shift_jis");
  const { table, defs } = load(dec.text, "sjis.csv");
  assert.deepEqual(table.columns, ["日付", "支店", "売上", "備考"]);
  assert.equal(defs[2].type, "number");
  assert.equal(table.rows[0][3], "カンマ, 入り");
  assert.equal(S.toNumber("1,234"), 1234);
  assert.equal(S.toNumber("12.5%"), 12.5);
  assert.equal(S.toNumber("１２３"), 123);
});

test("壊れた行・ネストを含む JSONL", () => {
  const text = '{"t":"2026-01-01","a":{"b":1}}\n{broken\n\n{"t":"2026-01-02","a":{"b":2},"c":[1,2]}\n[1,2]\n';
  const t = P.parse(text, { fileName: "x.jsonl" });
  assert.equal(t.errorCount, 2);
  assert.deepEqual(t.columns, ["t", "a.b", "c"]);
  assert.equal(t.rows[1][2], "[1,2]");
});

test("系列が多いときは「その他」にまとめる", () => {
  const lines = ["d,k,v"];
  for (let i = 0; i < 12; i++) for (let j = 0; j <= i; j++) lines.push(`2026-01-0${(j % 9) + 1},k${i},1`);
  const { ctx } = load(lines.join("\n"), "x.csv");
  const r = T.build(ctx, { chartType: "line", x: "d", ys: [{ name: "v" }], split: "k", agg: "sum", bucket: "day", display });
  assert.equal(r.series.length, 8);
  assert.equal(r.series[7].label, "その他");
  assert.equal(new Set(r.series.map((s) => s.colorIndex)).size, 8);
});

test("右軸だけ棒のときも、数値の X はカテゴリ軸にする", () => {
  const { ctx } = load("n,a,b\n1,10,100\n2,20,200\n3,30,300\n", "n.csv");
  const ys = [{ name: "a" }, { name: "b", right: true }];
  const line = T.build(ctx, { chartType: "line", x: "n", ys, agg: "none", bucket: "raw", display });
  assert.equal(line.xKind, "linear");
  const mixed = T.build(ctx, { chartType: "line", chartTypeRight: "bar", x: "n", ys, agg: "none", bucket: "raw", display });
  assert.equal(mixed.xKind, "category");
  assert.deepEqual(mixed.series.map((s) => s.axis), ["y", "y2"]);
  const stacked = T.build(ctx, { chartType: "area", chartTypeRight: "stacked", x: "n", ys, agg: "none", bucket: "raw", display });
  assert.equal(stacked.xKind, "category");
});

test("前置きつき CSV: 列名の行を自動で決める", () => {
  const text = fs.readFileSync(path.join(__dirname, "..", "sample", "preamble_units.csv"), "utf8");
  const auto = P.parse(text, { fileName: "preamble_units.csv" });
  assert.equal(auto.headerRow, 4);
  assert.equal(auto.dataRow, 5);
  assert.deepEqual(auto.columns, ["年月", "地域", "売上", "来客数"]);
  assert.deepEqual(auto.rows[0], [null, null, "千円", "人"]); // 単位行はデータの開始行を指定して外す
  assert.deepEqual(auto.rawHead[0], ["地域別 月次売上(サンプル)", "", "", ""]);

  const { table, defs } = load(text, "preamble_units.csv", { dataRow: 6 });
  assert.equal(table.dataRow, 6);
  assert.equal(table.rows.length, 12);
  assert.deepEqual(table.rows[0], ["2025-04", "東", "1200", "340"]);
  assert.deepEqual(defs.map((c) => c.type), ["datetime", "category", "number", "number"]);
  assert.equal(table.errorCount, 0);

  // 先頭が普通のヘッダーなら今までどおり 1 行目
  const plain = P.parse(fs.readFileSync(path.join(__dirname, "..", "sample", "monthly_wareki.csv"), "utf8"), { fileName: "m.csv" });
  assert.equal(plain.headerRow, 1);
  assert.equal(plain.dataRow, 2);
});

test("列名の行・データの開始行の指定と、警告の行番号", () => {
  const text = "メモ\na,b,c\n(単位),,\n\n1,2,3\n4,5\n7,8,9\n";
  const t = P.parse(text, { fileName: "x.csv", headerRow: 2, dataRow: 4 });
  assert.deepEqual(t.columns, ["a", "b", "c"]);
  assert.deepEqual(t.rows, [["1", "2", "3"], ["4", "5", null], ["7", "8", "9"]]);
  assert.equal(t.errorCount, 1);
  assert.equal(t.errors[0].line, 6); // 空行も数えた、ファイル上の行番号

  // データの開始行が列名の行以前なら、列名の行の次から
  assert.equal(P.parse(text, { fileName: "x.csv", headerRow: 2, dataRow: 1 }).dataRow, 3);

  // タブ区切りで前置きが長くても区切り文字を判定できる
  const tsv = "表題\n作成者\n部署\n日付\n備考1\n備考2\n備考3\n備考4\nx\ty\n1\t2\n3\t4\n";
  const tt = P.parse(tsv, { fileName: "x.txt" });
  assert.equal(tt.delimiter, "\t");
  assert.equal(tt.headerRow, 9);
  assert.deepEqual(tt.columns, ["x", "y"]);
  assert.deepEqual(tt.rows, [["1", "2"], ["3", "4"]]);
});

test("ファイルの先頭(rawHead): 列名の行が 20 行より下にあっても含む", () => {
  const pre = [];
  for (let i = 1; i <= 26; i++) pre.push(i % 5 === 0 ? "" : "前置き " + i);
  const text = pre.join("\n") + "\n日付,地域,値\n2026-01-01,東,10\n2026-01-02,西,20\n";
  const t = P.parse(text, { fileName: "x.csv" });
  assert.equal(t.headerRow, 27);
  assert.equal(t.dataRow, 28);
  assert.equal(t.rawTotal, 29); // 末尾の改行による空行は数えない
  assert.equal(t.rawHead.length, 29);
  assert.deepEqual(t.rawHead[26], ["日付", "地域", "値"]);

  // 長いファイルは先頭 1000 行まで。全体の行数は rawTotal でわかる
  let long = "a,b\n";
  for (let i = 0; i < 1500; i++) long += i + "," + i * 2 + "\n";
  const lt = P.parse(long, { fileName: "x.csv" });
  assert.equal(lt.rawHead.length, 1000);
  assert.equal(lt.rawTotal, 1501);
});

test("列名なしの CSV に列名を付ける・列名の変更", () => {
  const text = "出力結果\n\n2026-01-01,東,10\n2026-01-02,西,20\n";
  const none = P.parse(text, { fileName: "x.csv", hasHeader: false });
  assert.equal(none.headerRow, null);
  assert.equal(none.dataRow, 3);
  assert.deepEqual(none.columns, ["列1", "列2", "列3"]);
  assert.equal(none.rows.length, 2);

  const named = P.parse(text, { fileName: "x.csv", hasHeader: false, columnNames: ["日付", " ", "列1"] });
  assert.deepEqual(named.columns, ["日付", "列2", "列1"]);
  assert.deepEqual(named.sourceColumns, ["列1", "列2", "列3"]);
  assert.deepEqual(P.parse(text, { fileName: "x.csv", hasHeader: false, columnNames: ["値", "値"] }).columns, ["値", "値_2", "列3"]);

  const jsonl = P.parse('{"very.long.name":1,"b":2}\n', { fileName: "x.jsonl", columnNames: ["短い名前"] });
  assert.deepEqual(jsonl.columns, ["短い名前", "b"]);
  assert.deepEqual(jsonl.sourceColumns, ["very.long.name", "b"]);
});

test("利用者が指定した色(colorKey・cfg.colors)", () => {
  const { ctx } = load("月,地域,件数,日数\n2026-04,東京,10,3\n2026-04,大阪,5,4\n2026-05,東京,12,2\n2026-05,名古屋,7,5\n", "c.csv");
  const base = { chartType: "line", x: "月", agg: "sum", bucket: "month", display };

  // 系列分割なし: Y 列ごとのキー。指定がなければ color は null で、自動の色(colorIndex)は従来どおり
  const plain = T.build(ctx, Object.assign({}, base, { ys: [{ name: "件数", color: 0 }, { name: "日数", color: 1 }] }));
  assert.deepEqual(plain.series.map((s) => s.colorKey), [T.colorKey("y", "件数"), T.colorKey("y", "日数")]);
  assert.deepEqual(plain.series.map((s) => s.color), [null, null]);
  assert.deepEqual(plain.series.map((s) => s.colorIndex), [0, 1]);

  const colored = T.build(ctx, Object.assign({}, base, { ys: [{ name: "件数", color: 0 }, { name: "日数", color: 1 }], colors: { [T.colorKey("y", "日数")]: "#123456" } }));
  assert.deepEqual(colored.series.map((s) => s.color), [null, "#123456"]);
  assert.deepEqual(colored.series.map((s) => s.colorIndex), [0, 1]);

  // 件数
  const count = T.build(ctx, Object.assign({}, base, { ys: [], agg: "count" }));
  assert.equal(count.series[0].colorKey, T.colorKey("y", null));
  assert.equal(T.colorKey("y", null), "y\u0000#count");

  // 系列分割・Y が 1 列: 分割列と値のキー(Y 列を替えても同じ)
  const colors = { [T.colorKey("g", "地域", "大阪")]: "#ff0000" };
  const split = T.build(ctx, Object.assign({}, base, { ys: [{ name: "件数" }], split: "地域", colors }));
  const osaka = split.series.find((s) => s.label === "大阪");
  assert.equal(osaka.colorKey, "g\u0000地域\u0000大阪");
  assert.equal(osaka.color, "#ff0000");
  const split2 = T.build(ctx, Object.assign({}, base, { ys: [{ name: "日数" }], split: "地域", colors }));
  assert.equal(split2.series.find((s) => s.label === "大阪").color, "#ff0000");

  // 絞り込みで系列が減っても、値の色は変わらない
  const filtered = T.build(ctx, Object.assign({}, base, { ys: [{ name: "件数" }], split: "地域", colors, filters: [{ col: "地域", kind: "values", values: ["大阪"] }] }));
  assert.equal(filtered.series.length, 1);
  assert.equal(filtered.series[0].color, "#ff0000");
  assert.equal(filtered.series[0].colorIndex, osaka.colorIndex);

  // 系列分割・Y が複数: 分割値 × Y 列ごと
  const multi = T.build(ctx, Object.assign({}, base, { ys: [{ name: "件数" }, { name: "日数" }], split: "地域", colors: { [T.colorKey("s", "東京", "日数")]: "#00ff00" } }));
  const tokyoDays = multi.series.find((s) => s.label === "東京 - 日数");
  assert.equal(tokyoDays.colorKey, "s\u0000東京\u0000日数");
  assert.equal(tokyoDays.color, "#00ff00");
  assert.equal(multi.series.filter((s) => s.color).length, 1);
});

test("絞り込み: 複数の条件(AND)・数値の範囲・空の値", () => {
  const csv = [
    "日付,地域,種別,値",
    "2026-04-01,東京,A,10",
    "2026-04-02,東京,B,20",
    "2026-04-03,大阪,A,30",
    "2026-04-04,大阪,B,40",
    "2026-04-05,,A,50",
    "2026-04-06,東京,A,",
  ].join("\n");
  const { ctx } = load(csv, "f.csv");
  const base = { chartType: "line", x: "日付", ys: [{ name: "値" }], agg: "none", bucket: "raw", display };
  const used = (filters) => T.build(ctx, Object.assign({}, base, { filters })).rowsUsed;

  // カテゴリ 2 列の AND
  assert.equal(used([
    { col: "地域", kind: "values", values: ["東京", "大阪"] },
    { col: "種別", kind: "values", values: ["A"] },
  ]), 3);
  // 空の値は「(空)」で選ぶ
  assert.equal(used([{ col: "地域", kind: "values", values: [T.EMPTY_LABEL] }]), 1);

  // 範囲: 境界を含む・片側だけ・空の値は除く
  assert.equal(used([{ col: "値", kind: "range", min: 20, max: 40 }]), 3);
  assert.equal(used([{ col: "値", kind: "range", min: 30, max: null }]), 3);
  assert.equal(used([{ col: "値", kind: "range", min: null, max: 10 }]), 1);

  // カテゴリ + 範囲の AND
  const r = T.build(ctx, Object.assign({}, base, { filters: [
    { col: "地域", kind: "values", values: ["東京"] },
    { col: "値", kind: "range", min: 15, max: null },
  ] }));
  assert.equal(r.rowsUsed, 1);
  assert.equal(r.rowsFiltered, 5);
  assert.deepEqual(r.series[0].data.map((p) => p.y), [20]);

  // 効かない条件は無視する(列がない・values が null・min/max がどちらも null)
  const none = T.build(ctx, Object.assign({}, base, { filters: [
    { col: "ない列", kind: "values", values: [] },
    { col: "地域", kind: "values", values: null },
    { col: "値", kind: "range", min: null, max: null },
  ] }));
  assert.equal(none.rowsUsed, 6);
  assert.equal(none.rowsFiltered, 0);
  assert.equal(T.compileFilters(ctx, []), null);
});

test("左右の軸で集計を変える(cfg.aggRight)・件数の軸", () => {
  const csv = "月,地域,売上,単価\n2026-04,東京,10,3\n2026-04,大阪,5,4\n2026-04,東京,20,5\n2026-05,東京,12,2\n2026-05,名古屋,7,6\n";
  const { ctx } = load(csv, "a.csv");
  const base = { chartType: "bar", chartTypeRight: "line", x: "月", bucket: "raw", display };
  const yv = (s) => s.data.map((p) => (p && typeof p === "object" ? p.y : p));
  const ys = [{ name: "売上", color: 0 }, { name: "単価", right: true, color: 1 }];

  // 左 件数 + 右 平均: 左軸の Y 列(売上)は使わない
  const a = T.build(ctx, Object.assign({}, base, { ys, agg: "count", aggRight: "avg" }));
  assert.deepEqual(a.series.map((s) => [s.label, s.axis, s.agg]), [["件数", "y", "count"], ["単価", "y2", "avg"]]);
  assert.deepEqual(yv(a.series[0]), [3, 2]);
  assert.deepEqual(yv(a.series[1]), [4, 4]);
  assert.equal(a.agg, "count");
  assert.equal(a.aggRight, "avg");
  assert.ok(a.notes.some((n) => n.includes("左軸は件数のため、「売上」")));
  assert.notEqual(a.series[0].colorIndex, a.series[1].colorIndex);

  // 左 合計 + 右 件数(右軸の Y 列だけ)
  const b = T.build(ctx, Object.assign({}, base, { ys: [{ name: "売上", color: 0 }], agg: "sum", aggRight: "count" }));
  assert.deepEqual(b.series.map((s) => s.label), ["売上"]);
  assert.equal(b.aggRight, null);
  const b2 = T.build(ctx, Object.assign({}, base, { ys, agg: "sum", aggRight: "count" }));
  assert.deepEqual(b2.series.map((s) => [s.label, s.axis]), [["売上", "y"], ["件数", "y2"]]);
  assert.deepEqual(yv(b2.series[0]), [35, 19]);
  assert.deepEqual(yv(b2.series[1]), [3, 2]);
  assert.ok(b2.notes.some((n) => n.includes("右軸は件数のため、「単価」")));

  // aggRight を省いた件数は従来どおり件数 1 つ(右軸の Y 列についての注記は出さない)
  const c = T.build(ctx, Object.assign({}, base, { ys, agg: "count" }));
  assert.deepEqual(c.series.map((s) => [s.label, s.axis]), [["件数", "y"]]);
  assert.ok(!c.notes.some((n) => n.includes("右軸は件数")));
  // 左右とも件数でも 1 つ
  const c2 = T.build(ctx, Object.assign({}, base, { ys, agg: "count", aggRight: "count" }));
  assert.equal(c2.series.length, 1);

  // 系列分割 + 左 件数 + 右 合計
  const d = T.build(ctx, Object.assign({}, base, { ys, split: "地域", agg: "count", aggRight: "sum" }));
  const tokyo = d.series.filter((s) => s.label.startsWith("東京"));
  assert.deepEqual(tokyo.map((s) => s.label), ["東京 - 件数", "東京 - 単価"]);
  assert.deepEqual(tokyo.map(yv), [[2, 1], [8, 2]]);

  // 集計なしの自動合計は、集計なしの軸だけ
  const e = T.build(ctx, Object.assign({}, base, { x: "地域", ys, agg: "none", aggRight: "max" }));
  assert.deepEqual(e.labels, ["東京", "大阪", "名古屋"]);
  assert.deepEqual(e.series.map((s) => s.agg), ["sum", "max"]);
  assert.deepEqual(e.series.map(yv), [[42, 5, 7], [5, 4, 6]]);

  // 散布図は件数を使わず、Y 列をそのまま描く
  const f = T.build(ctx, Object.assign({}, base, { chartType: "scatter", x: "単価", ys: [{ name: "売上" }], agg: "count" }));
  assert.deepEqual(f.series.map((s) => [s.label, s.agg]), [["売上", "none"]]);
  assert.equal(f.series[0].data.length, 5);
});

test("時間軸で集計なしの軸と集計ありの軸が混ざる", () => {
  const csv = "時刻,値\n2026-04-01 10:00,1\n2026-04-01 10:00,2\n2026-04-01 11:00,3\n";
  const { ctx } = load(csv, "t.csv");
  const r = T.build(ctx, { chartType: "line", x: "時刻", ys: [{ name: "値" }, { name: "値", right: true }], agg: "none", aggRight: "count", bucket: "raw", display });
  assert.equal(r.xKind, "time");
  assert.deepEqual(r.series.map((s) => s.data.map((p) => p.y)), [[1, 2, 3], [2, 1]]);
  assert.equal(r.sharedX, false);
});

/* ---------- ヒストグラム ---------- */

function histData() {
  const lines = ["日時,拠点,値,件数"];
  const vals = [1.2, 3.4, 5.5, 2.2, 8.9, 4.4, 6.1, 7.7, 3.3, 9.9, 0.5, 5.0];
  vals.forEach((v, i) => lines.push(`2026-01-${String(i + 1).padStart(2, "0")},${i % 3 ? "東京" : "大阪"},${v},${i % 4}`));
  lines.push("2026-01-20,東京,,1"); // 値が空の行
  return lines.join("\n");
}

test("ヒストグラム: 度数の合計 = 対象行数。階級は全グループ共通", () => {
  const { ctx } = load(histData(), "h.csv");
  const r = T.build(ctx, { chartType: "histogram", x: "値", ys: [], display, histogram: { rule: "width", width: 2 } });
  assert.equal(r.xKind, "linear");
  assert.equal(r.rowsUsed, 12);
  assert.equal(r.excludedX, 1);
  assert.deepEqual(r.histogram.bins.map((b) => b.lo), [0, 2, 4, 6, 8]);
  assert.deepEqual(r.series[0].data.map((p) => p.y), [2, 3, 3, 2, 2]);
  assert.deepEqual(r.series[0].data.map((p) => p.x), [1, 3, 5, 7, 9]);
  assert.equal(r.series[0].role, "freq");
  assert.equal(r.histogram.groups[0].stats.n, 12);
  assert.equal(r.agg, null);

  const sp = T.build(ctx, { chartType: "histogram", x: "値", split: "拠点", display, histogram: { rule: "width", width: 2, yMode: "percent", cumulative: true } });
  const freq = sp.series.filter((s) => s.role === "freq");
  const cum = sp.series.filter((s) => s.role === "cumulative");
  assert.deepEqual(freq.map((s) => s.label).sort(), ["大阪", "東京"]);
  freq.forEach((s) => {
    assert.equal(s.data.length, 5);
    assert.ok(Math.abs(s.data.reduce((a, p) => a + p.y, 0) - 100) < 1e-9);
  });
  // 累積相対度数: 始点の 0% から各階級の上端を通り 100% で終わる。右軸、色はグループと同じ
  cum.forEach((s, i) => {
    assert.equal(s.axis, "y2");
    assert.deepEqual(s.data[0], { x: 0, y: 0 });
    assert.equal(s.data[s.data.length - 1].x, 10);
    assert.ok(Math.abs(s.data[s.data.length - 1].y - 100) < 1e-9);
    assert.equal(s.colorKey, freq[i].colorKey);
  });
  assert.equal(sp.histogram.total.n, 12);
});

test("ヒストグラム: 絞り込み・期間・始点で除いた行", () => {
  const { ctx } = load(histData(), "h.csv");
  const tokyo = T.build(ctx, {
    chartType: "histogram", x: "値", display, histogram: { rule: "width", width: 2 },
    filters: [{ col: "拠点", kind: "values", values: ["東京"] }],
  });
  assert.equal(tokyo.rowsUsed, 8);
  assert.equal(tokyo.rowsFiltered, 4);
  // 期間は別の日時の列(rangeCol)に当てる
  const from = ctx.mat["日時"].values[0], to = ctx.mat["日時"].values[5];
  const period = T.build(ctx, { chartType: "histogram", x: "値", display, rangeCol: "日時", from, to, histogram: {} });
  assert.equal(period.rowsUsed, 6);
  const start = T.build(ctx, { chartType: "histogram", x: "値", display, histogram: { rule: "width", width: 2, start: 2 } });
  assert.equal(start.rowsUsed, 10);
  assert.equal(start.histogram.bins[0].lo, 2);
  assert.ok(start.notes.some((n) => n.includes("始点より小さい 2 行")));
});

test("ヒストグラム: 数値でない列はエラー", () => {
  const { ctx } = load(histData(), "h.csv");
  assert.match(T.build(ctx, { chartType: "histogram", x: "日時", display }).error, /棒/);
  assert.match(T.build(ctx, { chartType: "histogram", x: "拠点", display }).error, /数値の列/);
});

test("ヒストグラム: CSV は度数分布表", () => {
  const { ctx } = load(histData(), "h.csv");
  const r = T.build(ctx, { chartType: "histogram", x: "件数", split: "拠点", display, histogram: {} });
  const t = T.toTable(r, display);
  assert.deepEqual(t.header.slice(0, 3), ["件数(以上)", "件数(未満)", "階級値"]);
  assert.equal(t.header.length, 3 + 4 * 2);
  // 整数のデータ(0〜3)は整数を中心にした幅 1 の階級
  assert.deepEqual(t.rows.map((row) => row.slice(0, 3)), [[-0.5, 0.5, 0], [0.5, 1.5, 1], [1.5, 2.5, 2], [2.5, 3.5, 3]]);
  const g = r.histogram.groups[0];
  const last = t.rows[t.rows.length - 1];
  assert.equal(last[5], g.total); // 累積度数
  assert.equal(last[6], 100);    // 累積相対度数
});

/** 1 行目が列名の CSV にして読み込む */
function loadRows(rows) { return load(rows.join("\n"), "t.csv"); }
const sumAll = (r) => r.series.reduce((a, s) => a + s.data.reduce((b, v) => b + (v || 0), 0), 0);

test("系列分割: 元データの「その他」は、まとめた「その他」に合流し二重に数えない", () => {
  const rows = ["x,cat,v"];
  ["その他", "a", "b", "c", "d", "e", "f", "g", "h", "i"].forEach((c, i) => {
    for (let k = 0; k < 20 - i; k++) rows.push(`p,${c},1`);
  });
  const { ctx } = loadRows(rows);
  const r = T.build(ctx, { chartType: "bar", x: "x", ys: [{ name: "v" }], split: "cat", agg: "sum", display });
  assert.equal(r.series.filter((s) => s.label === "その他").length, 1);
  assert.equal(r.series.length, T.MAX_SERIES);
  assert.equal(sumAll(r), ctx.rowCount);
  const h = T.build(ctx, { chartType: "histogram", x: "v", split: "cat", display, histogram: {} });
  assert.equal(h.rowsUsed, ctx.rowCount);
});

test("系列分割: 空の値と文字列「(空)」は 1 つの系列になる", () => {
  const { ctx } = loadRows(["x,cat,v", "p,a,1", "p,,1", "p,(空),1"]);
  const r = T.build(ctx, { chartType: "bar", x: "x", ys: [{ name: "v" }], split: "cat", agg: "sum", display });
  assert.deepEqual(r.series.map((s) => s.label).sort(), ["(空)", "a"]);
  assert.equal(sumAll(r), 3);
});

test("1000 種類を超える列: 値の一覧・件数が欠けず、絞り込みと分割で行が消えない", () => {
  const rows = ["x,id,v"];
  for (let k = 0; k < 3; k++) for (let i = 0; i < 3000; i++) rows.push(`p,u${i},1`);
  for (let i = 0; i < 500; i++) rows.push("p,u2999,1");
  const { ctx } = loadRows(rows);
  const cats = ctx.mat.id.categories;
  assert.equal(ctx.cols.id.type, "category");
  assert.equal(cats.length, 3000);
  assert.deepEqual(cats[0], { value: "u2999", count: 503 });
  const values = cats.map((c) => c.value).filter((v) => v !== "u0");
  const f = T.build(ctx, { chartType: "bar", x: "x", ys: [], agg: "count", display, filters: [{ col: "id", kind: "values", values }] });
  assert.equal(f.rowsUsed, ctx.rowCount - 3);
  const s = T.build(ctx, { chartType: "bar", x: "x", ys: [{ name: "v" }], agg: "sum", split: "id", display, filters: [{ col: "id", kind: "values", values: ["u1", "u2999"] }] });
  assert.equal(sumAll(s), 506);
});

test("CSV 出力: 同じ X の点をすべて書き出す", () => {
  const { ctx } = loadRows(["x,y,z", "1,10,5", "1,20,", "1,30,7", "2,40,8"]);
  const r = T.build(ctx, { chartType: "scatter", x: "x", ys: [{ name: "y" }, { name: "z" }], agg: "none", display });
  assert.deepEqual(T.toTable(r, display).rows, [[1, 10, 5], [1, 20, null], [1, 30, 7], [2, 40, 8]]);
});

test("四半期・年度: 表示のタイムゾーンが読み込みと違っても、期間の名前と値がずれない", () => {
  const rows = ["期間,v"];
  for (let y = 2024; y < 2027; y++) for (let q = 1; q < 5; q++) rows.push(`${y}年第${q}四半期,${y * 10 + q}`);
  const { ctx } = loadRows(rows);
  const cfg = { chartType: "bar", x: "期間", ys: [{ name: "v" }], dataTz: "JST" };
  const utc = { tz: "UTC", calendar: "gregorian", fyStart: 4 };
  for (const o of [{ agg: "none" }, { agg: "sum", bucket: "year" }]) {
    const a = T.build(ctx, Object.assign({ display }, cfg, o));
    const b = T.build(ctx, Object.assign({}, cfg, o, { display: utc }));
    assert.deepEqual(b.labels, a.labels);
    assert.deepEqual(b.series[0].data, a.series[0].data);
  }
  // dataTz がなくても、値は失わない
  const c = T.build(ctx, Object.assign({}, cfg, { agg: "none", display: utc, dataTz: undefined }));
  assert.equal(c.series[0].data.filter((v) => v !== null).length, 12);
});

test("無限大になる文字列は、解析できない値として扱う", () => {
  assert.ok(Number.isNaN(S.toNumber("1e999")));
  const { ctx } = loadRows(["v"].concat(Array.from({ length: 20 }, (_, i) => String(i)), "1e999"));
  assert.equal(ctx.mat.v.invalid, 1);
  assert.ok(T.build(ctx, { chartType: "histogram", x: "v", display, histogram: {} }).histogram.bins.length > 0);
});

test("constructor などの名前の列・値も普通に扱う", () => {
  const t = P.parse('{"constructor":"x","a":1}\n{"a":2,"toString":"y"}', { fileName: "t.jsonl" });
  assert.deepEqual(t.columns, ["constructor", "a", "toString"]);
  assert.deepEqual(t.rows, [["x", 1, null], [null, 2, "y"]]);
  assert.deepEqual(P.uniqueHeaders(["constructor", "a", "a"]), ["constructor", "a", "a_2"]);
  const { ctx } = loadRows(["x,cat,v", "p,constructor,1", "p,__proto__,2", "p,b,4"]);
  const r = T.build(ctx, { chartType: "bar", x: "x", ys: [{ name: "v" }], split: "cat", agg: "sum", display });
  assert.equal(sumAll(r), 7);
  assert.ok(r.series.every((s) => Number.isInteger(s.colorIndex)));
});

test("値の大きさが 20 倍以上違う列を見つける(分割した系列は列ごとにまとめる)", () => {
  const s = (yName, min, max, axis) => ({ yName, axis: axis || "y", summary: { min, max } });
  assert.deepEqual(T.smallScaleYs([s("件数", 100, 1000), s("日数", 5, 50)]), ["日数"]);
  assert.deepEqual(T.smallScaleYs([s("件数", 100, 1000), s("日数", 5, 51)]), []);
  assert.deepEqual(T.smallScaleYs([s("損益", -1000, 2), s("率", -1, 1)]), ["率"]); // 絶対値で比べる
  assert.deepEqual(T.smallScaleYs([s("件数", 1, 2), s("件数", 1, 1000)]), []); // 同じ列の系列どうし
  assert.deepEqual(T.smallScaleYs([s("件数", 1, 1000), s("日数", 1, 2, "y2")]), []); // 右軸は対象外
  assert.deepEqual(T.smallScaleYs([s("件数", 1, 1000), s("空", null, null), s("零", 0, 0)]), []);
});

test("散布図の点の大きさ", () => {
  const A = require("../js/analysis.js");
  const csv = "x,y,z,w,g\n3,30,7,100,A\n1,10,5,25,B\n2,20,,-4,A\n4,,9,999,B\n5,50,1,,A\n6,55,2,0,B\n";
  const { ctx } = load(csv, "t.csv");
  const base = { chartType: "scatter", x: "x", ys: [{ name: "y" }], agg: "none", display };
  const build = (o) => T.build(ctx, Object.assign({}, base, o));
  const sizes = (s) => s.data.map((p) => [p.x, p.size]);

  // 点は X の昇順。最大値・件数は Y が空の点(w = 999)を含めない
  const r = build({ size: "w" });
  assert.deepEqual(sizes(r.series[0]), [[1, 25], [2, -4], [3, 100], [4, 999], [5, null], [6, 0]]);
  assert.deepEqual(r.size, { name: "w", max: 100, invalid: 2 });
  assert.ok(r.notes.some((n) => n.includes("「w」が空または負の 2 点")));

  const sp = build({ size: "w", split: "g" });
  assert.deepEqual(Object.fromEntries(sp.series.map((s) => [s.label, sizes(s)])), {
    A: [[2, -4], [3, 100], [5, null]], B: [[1, 25], [6, 0]],
  });
  assert.deepEqual(sp.size, { name: "w", max: 100, invalid: 2 });

  const multi = build({ size: "w", ys: [{ name: "y" }, { name: "z" }] });
  assert.deepEqual(sizes(multi.series[1]), sizes(multi.series[0]));
  assert.equal(multi.size.max, 999); // z は x = 4 にも値がある

  assert.equal(build({ size: "w", filters: [{ col: "x", kind: "range", min: null, max: 1 }] }).size.max, 25);

  // 指定なし・ほかの種類・数値でない列・行をまとめる X では使わない
  const plain = build({});
  assert.equal(plain.size, null);
  assert.deepEqual(plain.series[0].data[0], { x: 1, y: 10 });
  assert.equal(build({ size: "w", chartType: "line" }).size, null);
  assert.equal(build({ size: "g" }).size, null);
  const cat = build({ size: "w", x: "g" });
  assert.equal(cat.size, null);
  assert.ok(cat.notes.some((n) => n.includes("点の大きさは変えていません")));

  // 点を除かないので、相関係数は変わらない
  const opt = { chartType: "scatter", correlation: true };
  assert.equal(A.analyze(r, opt).series[0].r, A.analyze(plain, opt).series[0].r);

  const t = T.toTable(sp, display);
  assert.deepEqual(t.header, ["x"].concat(...sp.series.map((s) => [s.label, s.label + " - 点の大きさ(w)"])));
  const a = 1 + 2 * sp.series.findIndex((s) => s.label === "A");
  assert.deepEqual(t.rows[2].slice(a, a + 2), [30, 100]);
  assert.deepEqual(T.toTable(plain, display).header, ["x", "y"]);
});
