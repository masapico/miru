// node --test tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

globalThis.Papa = require("../vendor/papaparse/papaparse.min.js");
const P = require("../js/parser.js");
const S = require("../js/schema.js");
const T = require("../js/transform.js");
const A = require("../js/analysis.js");

const display = { tz: "JST", calendar: "gregorian", fyStart: 4 };

function load(text, fileName) {
  const table = P.parse(text, { fileName });
  const defs = S.infer(table, display);
  const cols = {}, mat = {};
  defs.forEach((c) => { cols[c.name] = c; mat[c.name] = S.materialize(table, c, display); });
  return { cols, mat, rowCount: table.rows.length };
}

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≒ ${b}`);
const pts = (xs, ys) => xs.map((x, i) => ({ x, y: ys[i] }));

test("相関係数", () => {
  close(A.pearson(pts([1, 2, 3, 4], [2, 4, 6, 8])), 1);
  close(A.pearson(pts([1, 2, 3, 4], [8, 6, 4, 2])), -1);
  assert.equal(A.pearson(pts([1, 2, 3], [5, 5, 5])), null); // Y が一定
  assert.equal(A.pearson(pts([1, 2], [1, 2])), null);       // 3 点未満
  // 時刻のような大きな X でも桁落ちしない
  const t0 = Date.UTC(2026, 0, 1);
  close(A.pearson(pts([t0, t0 + 864e5, t0 + 2 * 864e5], [1, 2, 3])), 1);
});

test("回帰直線", () => {
  const f = A.linearFit(pts([0, 1, 2, 3], [1, 3, 5, 7]));
  close(f.slope, 2);
  close(f.intercept, 1);
  close(f.r2, 1);
  assert.equal(f.n, 4);
  assert.equal(f.x0, 0);
  assert.equal(f.x1, 3);
  assert.equal(A.linearFit(pts([2, 2, 2], [1, 2, 3])), null); // X が一定
  assert.equal(A.linearFit(pts([1], [1])), null);
  // Y が一定なら傾き 0、R² は求まらない
  const flat = A.linearFit(pts([1, 2, 3], [4, 4, 4]));
  close(flat.slope, 0);
  assert.equal(flat.r2, null);
});

test("points: 空の値を除き、カテゴリ軸は項目の番号にする", () => {
  assert.deepEqual(A.points({ data: [{ x: 1, y: 2 }, { x: 2, y: null }, { x: 3, y: 4 }] }, {}), [{ x: 1, y: 2 }, { x: 3, y: 4 }]);
  assert.deepEqual(A.points({ data: [5, null, 7] }, { labels: ["a", "b", "c"] }), [{ x: 0, y: 5 }, { x: 2, y: 7 }]);
});

test("散布図の四象限・相関係数・回帰直線", () => {
  const text = "x,y,g\n1,1,a\n2,3,a\n3,2,b\n4,6,b\n5,5,a\n";
  const ctx = load(text, "s.csv");
  const res = T.build(ctx, { chartType: "scatter", x: "x", ys: [{ name: "y" }], agg: "none", display });
  const an = A.analyze(res, { quadrant: true, correlation: true, regression: true, chartType: "scatter" });
  assert.equal(an.any, true);
  close(an.quadrant.mx, 3);
  close(an.quadrant.my, 3.4);
  // (4,6)(5,5) は右上、(2,3)(1,1) は左下、(3,2) は X 平均の線の上
  assert.deepEqual(an.quadrant.counts, [2, 0, 2, 0]);
  assert.equal(an.quadrant.onLine, 1);
  const total = an.quadrant.counts.reduce((a, b) => a + b, 0) + an.quadrant.onLine;
  assert.equal(total, res.pointCount);
  assert.ok(an.series[0].r > 0.8);
  close(an.series[0].fit.slope, 1.1);

  // 系列分割しても四象限は全点で 1 組
  const split = T.build(ctx, { chartType: "scatter", x: "x", ys: [{ name: "y" }], split: "g", agg: "none", display });
  const an2 = A.analyze(split, { quadrant: true, correlation: true, chartType: "scatter" });
  close(an2.quadrant.mx, 3);
  assert.equal(an2.series.length, 2);
  assert.equal(an2.series.every((s) => s.fit === null), true);
});

test("散布図以外では四象限・相関係数を計算しない", () => {
  const ctx = load("x,y\n1,1\n2,3\n3,2\n4,6\n", "s.csv");
  const res = T.build(ctx, { chartType: "line", x: "x", ys: [{ name: "y" }], agg: "none", display });
  const an = A.analyze(res, { quadrant: true, correlation: true, chartType: "line" });
  assert.equal(an.any, false);
  assert.equal(an.quadrant, null);
  assert.equal(an.series[0].r, null);
});

test("すべて OFF なら何も計算しない", () => {
  const ctx = load("x,y\n1,1\n2,3\n3,2\n", "s.csv");
  const res = T.build(ctx, { chartType: "scatter", x: "x", ys: [{ name: "y" }], agg: "none", display });
  const an = A.analyze(res, { chartType: "scatter" });
  assert.equal(an.any, false);
  assert.deepEqual(an.notes, []);
});

test("期間軸の棒グラフの回帰直線は項目の番号で計算する", () => {
  const ctx = load(fs.readFileSync(path.join(__dirname, "../sample/monthly_wareki.csv"), "utf8"), "monthly_wareki.csv");
  const res = T.build(ctx, { chartType: "bar", x: "年月", ys: [{ name: "申請件数" }], agg: "sum", bucket: "quarter", display });
  assert.ok(res.labels);
  const an = A.analyze(res, { regression: true, chartType: "bar" });
  const f = an.series[0].fit;
  assert.ok(f);
  assert.equal(f.x0, res.series[0].data.findIndex((v) => v !== null));
  assert.equal(an.slopeUnit.label, "1 項目あたり");
});

test("時間軸の傾きは 1 日あたり", () => {
  const ctx = load("t,y\n2026-01-01,0\n2026-01-02,2\n2026-01-03,4\n2026-01-04,6\n2026-01-05,8\n", "t.csv");
  const res = T.build(ctx, { chartType: "line", x: "t", ys: [{ name: "y" }], agg: "none", bucket: "raw", display });
  assert.equal(res.xKind, "time");
  const an = A.analyze(res, { regression: true, chartType: "line" });
  close(an.series[0].fit.slope * an.slopeUnit.factor, 2, 1e-6);
});

test("文字列のカテゴリ軸・積み上げ棒では回帰直線を描かない", () => {
  const ctx = load(fs.readFileSync(path.join(__dirname, "../sample/monthly_wareki.csv"), "utf8"), "monthly_wareki.csv");
  const cat = T.build(ctx, { chartType: "bar", x: "地域", ys: [{ name: "申請件数" }], agg: "sum", display });
  const an = A.analyze(cat, { regression: true, chartType: "bar" });
  assert.equal(an.series[0].fit, null);
  assert.equal(an.notes.length, 1);

  const stk = T.build(ctx, { chartType: "stacked", x: "年月", ys: [{ name: "申請件数" }], split: "地域", agg: "sum", bucket: "month", display });
  const an2 = A.analyze(stk, { regression: true, chartType: "stacked" });
  assert.equal(an2.series.every((s) => s.fit === null), true);
  assert.ok(an2.notes.some((n) => n.includes("積み上げ")));

  // 左は積み上げ・右は折れ線: 右軸の系列にだけ引く
  const mix = T.build(ctx, { chartType: "stacked", chartTypeRight: "line", x: "年月", ys: [{ name: "申請件数" }, { name: "処理日数", right: true }], agg: "sum", bucket: "month", display });
  const an3 = A.analyze(mix, { regression: true, chartType: "stacked", chartTypeRight: "line" });
  assert.equal(an3.series[0].fit, null);
  assert.ok(an3.series[1].fit);
});

test("右軸の系列があるときの四象限は左軸の点で計算する", () => {
  const ctx = load("x,a,b\n1,1,100\n2,2,200\n3,3,300\n", "s.csv");
  const res = T.build(ctx, { chartType: "scatter", x: "x", ys: [{ name: "a" }, { name: "b", right: true }], agg: "none", display });
  const an = A.analyze(res, { quadrant: true, chartType: "scatter" });
  close(an.quadrant.my, 2);
  assert.ok(an.notes.length);
});

test("分析の可否(availability)", () => {
  const av = (o) => A.availability(o);
  // 四象限・相関係数は散布図だけ
  assert.equal(av({ chartType: "scatter", xType: "number" }).quadrant.ok, true);
  assert.equal(av({ chartType: "scatter", xType: "category" }).correlation.ok, true);
  for (const t of ["line", "area", "bar", "stacked", "pie", "histogram"]) {
    const a = av({ chartType: t, xType: "number" });
    assert.equal(a.quadrant.ok, false, t);
    assert.equal(a.correlation.ok, false, t);
    assert.match(a.quadrant.reason, /散布図/);
  }
  // 回帰直線
  assert.equal(av({ chartType: "line", xType: "datetime" }).regression.ok, true);
  assert.equal(av({ chartType: "scatter", xType: "number" }).regression.ok, true);
  assert.match(av({ chartType: "pie", xType: "datetime" }).regression.reason, /円グラフ/);
  assert.match(av({ chartType: "histogram", xType: "number" }).regression.reason, /ヒストグラム/);
  assert.match(av({ chartType: "line", xType: "category" }).regression.reason, /数値・日時/);
  assert.match(av({ chartType: "bar", xType: "text" }).regression.reason, /数値・日時/);
  assert.match(av({ chartType: "stacked", xType: "datetime" }).regression.reason, /積み上げ棒/);
  assert.equal(av({ chartType: "stacked", chartTypeRight: "stacked", xType: "datetime" }).regression.ok, false);
  // 一部の系列だけ積み上げなら描ける
  assert.equal(av({ chartType: "stacked", chartTypeRight: "line", xType: "datetime" }).regression.ok, true);
  assert.equal(av({ chartType: "line", chartTypeRight: "stacked", xType: "datetime" }).regression.ok, true);
  // 散布図では右軸の種類を見ない
  assert.equal(av({ chartType: "scatter", chartTypeRight: "stacked", xType: "number" }).regression.ok, true);
});

test("analyze は availability で描けない回帰直線を理由つきで注記する", () => {
  const ctx = load("cat,v\na,1\nb,2\nc,4\n", "x.csv");
  const res = T.build(ctx, { chartType: "bar", x: "cat", ys: [{ name: "v", color: 0 }], agg: "none", display });
  const an = A.analyze(res, { regression: true, chartType: "bar" });
  assert.equal(an.any, false);
  assert.equal(an.series[0].fit, null);
  assert.match(an.notes[0], /X 軸が数値・日時のときだけ/);
});
