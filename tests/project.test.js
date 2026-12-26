// node --test tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const J = require("../js/project.js");

const enc = (s) => new TextEncoder().encode(s).buffer;

test("スナップショットの判別", () => {
  assert.equal(J.isProject(enc("[]"), "sales.miru.json"), true);
  assert.equal(J.isProject(enc("[]"), "SALES.MIRU.JSON"), true);
  assert.equal(J.isProject(enc('{"format":"miru-project","version":1}'), "x.json"), true);
  assert.equal(J.isProject(enc('﻿\n  { "format" : "miru-project" }'), "x.json"), true);
  // データの JSON はスナップショットではない
  assert.equal(J.isProject(enc('[{"format":"miru-project"}]'), "x.json"), false);
  assert.equal(J.isProject(enc('{"rows":[], "format":"miru-project"}'), "x.json"), false);
  assert.equal(J.isProject(enc("a,b\n1,2\n"), "x.csv"), false);
});

test("書き出しと読み込みの往復", () => {
  const p = {
    savedAt: "2026-12-11T00:00:00.000Z",
    source: { name: "a.csv", size: 10, sha256: "ab", columns: ["日付", "売上"] },
    data: null,
    load: { format: "csv", encoding: "shift_jis", sheetName: null, sheet: null, header: "yes", headerRow: 3, dataRow: 5, colNames: [null, "金額"], tz: "UTC", fyStart: 1 },
    columns: [{ index: 0, source: "日付", name: "日付", type: "datetime", dtFormat: "wareki" }],
    chart: {
      chartType: "scatter", x: "日付", ys: [{ name: "金額", right: true }], agg: "sum", size: "人数", range: { from: 1, to: 2 },
      filters: [{ col: "地域", kind: "values", values: ["東", "西"], min: null, max: null }],
      labels: { title: "題" }, colors: { "y\u0000金額": "#112233", bad: "red" },
      annotations: [{ x: 5, y: 1, axis: "y2", text: "メモ", dx: 3, dy: -4, id: 9 }],
      analysis: { regression: true },
    },
  };
  const text = J.serialize(p);
  assert.match(text, /^\{\s*"format": "miru-project",\s*"version": 1,/);
  const { project: q, warnings } = J.parse(text);
  assert.deepEqual(warnings, []);
  assert.deepEqual(q.load, p.load);
  assert.deepEqual(q.columns, p.columns);
  assert.equal(q.chart.chartType, "scatter");
  assert.deepEqual(q.chart.ys, [{ name: "金額", right: true }]);
  assert.deepEqual(q.chart.range, { from: 1, to: 2 });
  assert.equal(q.chart.size, "人数");
  assert.deepEqual(q.chart.filters, p.chart.filters);
  assert.equal(q.chart.labels.title, "題");
  assert.equal(q.chart.labels.note, "");
  assert.deepEqual(q.chart.colors, { "y\u0000金額": "#112233" }); // 色でない値は捨てる
  assert.deepEqual(q.chart.annotations, [{ x: 5, y: 1, axis: "y2", text: "メモ", dx: 3, dy: -4 }]);
  assert.deepEqual(q.chart.analysis, { quadrant: false, correlation: false, regression: true });
});

test("欠けた値は既定値で補う", () => {
  const { project: q } = J.parse('{"format":"miru-project","version":1}');
  assert.equal(q.data, null);
  assert.equal(q.load.format, "auto");
  assert.equal(q.load.fyStart, 4);
  assert.equal(q.chart.chartType, "line");
  assert.equal(q.chart.gapFactor, 3);
  assert.equal(q.chart.size, null); // 点の大きさがない以前の形式
  assert.deepEqual(q.chart.ys, []);
  assert.equal(q.chart.histogram.rule, "auto");
});

test("読めないスナップショットは断る", () => {
  assert.throws(() => J.parse("{"), /JSON として読めません/);
  assert.throws(() => J.parse("[]"), /Miru のスナップショットではありません/);
  assert.throws(() => J.parse('{"format":"other"}'), /Miru のスナップショットではありません/);
  assert.throws(() => J.parse('{"format":"miru-project","version":2}'), /新しい版の Miru/);
  assert.throws(() => J.parse('{"format":"miru-project"}'), /版が分かりません/);
});

test("データの同梱: 圧縮して戻す・ハッシュ", async () => {
  const bytes = new Uint8Array(100000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) % 251; // 区切り(base64 の塊)をまたぐ長さ
  const d = await J.encodeData(bytes.buffer);
  assert.equal(d.encoding, "gzip+base64");
  const back = new Uint8Array(await J.decodeData(d));
  assert.deepEqual(back, bytes);
  const raw = new Uint8Array(await J.decodeData({ encoding: "base64", bytes: Buffer.from("abc").toString("base64") }));
  assert.equal(new TextDecoder().decode(raw), "abc");
  assert.equal(await J.sha256(enc("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  await assert.rejects(J.decodeData({ encoding: "gzip+base64", bytes: Buffer.from("not gzip").toString("base64") }), /展開できません/);
});

test("保存時のデータとの照合", () => {
  const saved = { name: "a.csv", size: 2048, sha256: "h1", columns: ["日付", "売上"] };
  assert.deepEqual(J.compareSource(saved, { name: "a.csv", size: 2048, sha256: "h1", columns: ["日付", "売上"] }),
    { ok: true, same: true, diffs: [] });
  // 内容が同じなら名前の違いは問わない
  assert.equal(J.compareSource(saved, { name: "b.csv", size: 2048, sha256: "h1" }).ok, true);
  const r = J.compareSource(saved, { name: "b.csv", size: 4096, sha256: "h2", columns: ["日付"] });
  assert.equal(r.ok, false);
  assert.deepEqual(r.diffs, [
    "ファイルの内容が保存時と違います",
    "ファイル名が保存時と違います(保存時「a.csv」)",
    "保存時にあった列がありません: 「売上」",
  ]);
  // ハッシュが分からなければ大きさで比べる
  assert.match(J.compareSource({ name: "a.csv", size: 2048, sha256: null, columns: [] }, { name: "a.csv", size: 4096, sha256: null }).diffs[0],
    /大きさが保存時と違います\(保存時 2\.0 KB、選んだファイル 4\.0 KB\)/);
});
