// node --test tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

// SheetJS・PapaParse はブラウザ同様グローバルに置く
globalThis.XLSX = require("../vendor/sheetjs/xlsx.mini.min.js");
globalThis.Papa = require("../vendor/papaparse/papaparse.min.js");
const X = globalThis.XLSX;
const W = require("../js/workbook.js");
const P = require("../js/parser.js");
const S = require("../js/schema.js");
const T = require("../js/transform.js");

const display = { tz: "JST", calendar: "gregorian", fyStart: 4 };

/**
 * テスト用のブックを作って ArrayBuffer で返す
 * @param {Array<{name: string, rows: Array<Array>, hidden?: boolean, formats?: Object<string,string>, cells?: Object<string,object>}>} sheets
 *   formats はセル番地 → 表示形式、cells はセル番地 → セルの中身(そのまま置く)
 */
function makeBook(sheets, opt) {
  const wb = X.utils.book_new();
  sheets.forEach((sh) => {
    const ws = X.utils.aoa_to_sheet(sh.rows);
    Object.entries(sh.formats || {}).forEach(([addr, z]) => { ws[addr].z = z; });
    Object.entries(sh.cells || {}).forEach(([addr, cell]) => { ws[addr] = cell; });
    if (sh.ref) ws["!ref"] = sh.ref;
    X.utils.book_append_sheet(wb, ws, sh.name);
  });
  wb.Workbook = { Sheets: sheets.map((sh) => ({ Hidden: sh.hidden ? 1 : 0 })), WBProps: { date1904: !!(opt && opt.date1904) } };
  const out = X.write(wb, { type: "array", bookType: "xlsx" });
  return out instanceof ArrayBuffer ? out : new Uint8Array(out).buffer;
}

function load(buf, sheet, opt) {
  const opened = W.open(buf);
  const table = P.parseRows(W.readSheet(opened, sheet == null ? opened.first : sheet), opt);
  const defs = S.infer(table, display);
  const cols = {}, mat = {};
  defs.forEach((c) => { cols[c.name] = c; mat[c.name] = S.materialize(table, c, display); });
  return { opened, table, defs, ctx: { cols, mat, rowCount: table.rows.length } };
}

test("isWorkbook: ZIP・OLE の署名と拡張子で判定する", () => {
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]).buffer;
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).buffer;
  const text = new TextEncoder().encode("a\tb\n1\t2\n").buffer;
  assert.equal(W.isWorkbook(zip, "data.bin"), true);
  assert.equal(W.isWorkbook(ole, "old.xls"), true);
  assert.equal(W.isWorkbook(text, "book.xlsx"), true);
  // 拡張子が .xls でも中身がテキストなら、テキストとして解析する
  assert.equal(W.isWorkbook(text, "export.xls"), false);
  assert.equal(W.isWorkbook(text, "data.csv"), false);
  assert.equal(W.isWorkbook(new ArrayBuffer(0), "empty.csv"), false);
});

test("open: 読めない形式は理由を伝える", () => {
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]).buffer;
  assert.throws(() => W.open(ole), /\.xls.*パスワード/);
  const text = new TextEncoder().encode("a,b\n1,2\n").buffer;
  assert.throws(() => W.open(text), /ではありません/);
  const brokenZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]).buffer;
  assert.throws(() => W.open(brokenZip), /読み込めませんでした/);
});

test("日付・日時・時刻の表示形式のセルは、タイムゾーンを持たない文字列にする", () => {
  // 45292 = 2024-01-01、.25 = 6 時
  const buf = makeBook([{
    name: "S1",
    rows: [["日付", "日時", "時刻", "値", "経過"], [45292, 45292.25, 0.5, 45292, 1.25], [45323, 45323.75, 0.75, 45323, 0.5]],
    formats: { A2: "yyyy/m/d", A3: "yyyy/m/d", B2: "yyyy-mm-dd hh:mm", B3: "yyyy-mm-dd hh:mm", C2: "h:mm", C3: "h:mm", E2: "[h]:mm", E3: "[h]:mm" },
  }]);
  const { table, defs } = load(buf);
  assert.deepEqual(table.rows[0], ["2024-01-01", "2024-01-01 06:00:00", "12:00:00", 45292, 1.25]);
  assert.deepEqual(table.rows[1], ["2024-02-01", "2024-02-01 18:00:00", "18:00:00", 45323, 0.5]);
  assert.equal(defs[0].type, "datetime");
  assert.equal(defs[1].type, "datetime");
  assert.equal(defs[3].type, "number"); // 表示形式が標準のままのシリアル値は数値
  assert.equal(defs[4].type, "number"); // 経過時間は数値のまま
});

test("serialToText: 1900 年基準の 2 月 29 日の扱いと 1904 年基準", () => {
  assert.equal(W.serialToText(1, "yyyy-mm-dd", false), "1900-01-01");
  assert.equal(W.serialToText(59, "yyyy-mm-dd", false), "1900-02-28");
  assert.equal(W.serialToText(61, "yyyy-mm-dd", false), "1900-03-01");
  assert.equal(W.serialToText(0, "yyyy-mm-dd", true), "1904-01-01");
  assert.equal(W.serialToText(43830, "yyyy-mm-dd", true), "2024-01-01");
  // 秒の丸めで日付が繰り上がる
  assert.equal(W.serialToText(45292.999999999, "yyyy/m/d h:mm:ss", false), "2024-01-02 00:00:00");
  // 和暦・日本語の書式(引用符の中の文字は記号とみなさない)
  assert.equal(W.serialToText(45292, '[$-ja-JP]ggge"年"m"月"d"日"', false), "2024-01-01");
  assert.equal(W.serialToText(0.5, 'h"時"mm"分"', false), "12:00:00");
  // 日のない表示形式は年月、年だけなら年(月次・年次と判定させる)
  assert.equal(W.serialToText(45292, "yyyy/m", false), "2024-01");
  assert.equal(W.serialToText(45292, 'ggge"年"m"月"', false), "2024-01");
  assert.equal(W.serialToText(45292, "yyyy", false), "2024");
  // 範囲外は数値のまま
  assert.equal(W.serialToText(-1, "yyyy-mm-dd", false), -1);
});

test("1904 年基準のブック", () => {
  const buf = makeBook([{ name: "S1", rows: [["日付", "値"], [43830, 1], [43861, 2]], formats: { A2: "yyyy/m/d", A3: "yyyy/m/d" } }], { date1904: true });
  const { opened, table } = load(buf);
  assert.equal(opened.date1904, true);
  assert.equal(table.rows[0][0], "2024-01-01");
  assert.equal(table.rows[1][0], "2024-02-01");
});

test("文字列・数値・空のセル・真偽値・エラー・数式の計算結果", () => {
  const buf = makeBook([{
    name: "S1",
    rows: [["名前", "数", "可否", "計算"], ["東京", 1.5, true, 0], ["大阪", null, false, 0], ["東京", 3, null, 0]],
    cells: {
      D2: { t: "n", v: 3, f: "B2*2" },
      D3: { t: "e", v: 0x2a, w: "#N/A" },
      D4: { t: "n", v: 6, f: "B4*2" },
    },
  }]);
  const { table, defs } = load(buf);
  assert.deepEqual(table.columns, ["名前", "数", "可否", "計算"]);
  assert.deepEqual(table.rows, [["東京", 1.5, "TRUE", 3], ["大阪", null, "FALSE", null], ["東京", 3, null, 6]]);
  assert.equal(table.format, "xlsx");
  assert.equal(table.formatLabel, "Excel(xlsx)");
  assert.deepEqual(table.errors, []);
  assert.equal(table.errorCount, 0);
  assert.equal(defs[0].type, "category");
  assert.equal(defs[1].type, "number");
  assert.equal(defs[3].type, "number");
});

test("前置きの行があるシート: 列名の行を推定し、行番号の指定も効く", () => {
  const rows = [["地域別 月次売上"], [], ["年月", "地域", "売上"], ["", "", "千円"], [45292, "東京", 100], [45292, "大阪", 80], [45323, "東京", 120]];
  const buf = makeBook([{ name: "売上", rows, formats: { A5: "yyyy/m", A6: "yyyy/m", A7: "yyyy/m" } }]);
  const auto = load(buf).table;
  assert.equal(auto.headerRow, 3);
  assert.equal(auto.dataRow, 4);
  assert.equal(auto.rawTotal, 7);
  assert.deepEqual(auto.rawHead[0], ["地域別 月次売上"]);
  assert.deepEqual(auto.rawHead[1], []);

  const { table, defs } = load(buf, null, { dataRow: 5 });
  assert.equal(table.headerRow, 3);
  assert.equal(table.dataRow, 5);
  assert.deepEqual(table.columns, ["年月", "地域", "売上"]);
  assert.equal(table.rows.length, 3);
  assert.deepEqual(table.rows[0], ["2024-01", "東京", 100]);
  assert.equal(defs[0].type, "datetime");
  assert.equal(defs[0].granularity, "month");
  assert.equal(defs[2].type, "number");

  const renamed = load(buf, null, { dataRow: 5, columnNames: ["", "", "売上(千円)"] }).table;
  assert.deepEqual(renamed.columns, ["年月", "地域", "売上(千円)"]);
  assert.deepEqual(renamed.sourceColumns, ["年月", "地域", "売上"]);
});

test("範囲が 1 行目からでないシートも、行番号を Excel と揃える", () => {
  const buf = makeBook([{ name: "S1", rows: [[]], cells: { B3: { t: "s", v: "x" }, C3: { t: "s", v: "y" }, B4: { t: "n", v: 1 }, C4: { t: "n", v: 2 } }, ref: "B3:C4" }]);
  const { table } = load(buf);
  assert.equal(table.headerRow, 3);
  assert.deepEqual(table.columns, ["x", "y"]);
  assert.deepEqual(table.rows, [[1, 2]]);
});

test("複数のシート: 一覧・非表示のシート・選んだシートを読む", () => {
  const buf = makeBook([
    { name: "メモ", rows: [["作業用"]], hidden: true },
    { name: "月次", rows: [["月", "値"], ["1月", 1], ["2月", 2]] },
    { name: "日次", rows: [["日", "件数", "備考"], ["1日", 5, "a"]] },
  ]);
  const opened = W.open(buf);
  assert.deepEqual(opened.sheets, [{ name: "メモ", hidden: true }, { name: "月次", hidden: false }, { name: "日次", hidden: false }]);
  assert.equal(opened.first, 1); // 最初に表示されるシート
  assert.deepEqual(load(buf).table.columns, ["月", "値"]);
  assert.deepEqual(load(buf, 2).table.columns, ["日", "件数", "備考"]);
  assert.deepEqual(W.readSheet(opened, 99), []);
});

test("Excel のシートから集計まで通る", () => {
  const rows = [["日付", "地域", "売上"]];
  for (let i = 0; i < 6; i++) {
    rows.push([45292 + i, "東京", 10 + i]);
    rows.push([45292 + i, "大阪", 20 + i]);
  }
  const formats = {};
  for (let r = 2; r <= rows.length; r++) formats["A" + r] = "yyyy/mm/dd";
  const { ctx, defs } = load(makeBook([{ name: "S1", rows, formats }]));
  assert.equal(defs[0].type, "datetime");
  assert.equal(defs[0].granularity, "day");
  const res = T.build(ctx, { chartType: "line", x: "日付", ys: [{ name: "売上" }], split: "地域", agg: "sum", bucket: "day", display });
  assert.equal(res.xKind, "time");
  assert.deepEqual(res.series.map((s) => s.label), ["東京", "大阪"]);
  assert.deepEqual(res.series[0].data.map((p) => p.y), [10, 11, 12, 13, 14, 15]);
});
