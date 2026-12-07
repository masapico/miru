// node --test tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("../js/histogram.js");

const asc = (a) => a.slice().sort((x, y) => x - y);
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

/** 再現できる乱数(線形合同法)と正規乱数 */
function rng(seed) {
  let s = seed;
  const u = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  return { u, norm: () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()) };
}

test("分位点は線形補間(Excel の QUARTILE.INC と同じ)", () => {
  const xs = [1, 2, 3, 4, 10];
  assert.equal(H.quantile(xs, 0), 1);
  assert.equal(H.quantile(xs, 0.25), 2);
  assert.equal(H.quantile(xs, 0.5), 3);
  assert.equal(H.quantile(xs, 1), 10);
  close(H.quantile([1, 2, 3, 4], 0.25), 1.75);
  close(H.quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(H.quantile([], 0.5), null);
});

test("要約統計量(標準偏差は n−1、歪度は Excel の SKEW と同じ)", () => {
  const st = H.stats([1, 2, 3, 4, 10]);
  assert.equal(st.n, 5);
  assert.equal(st.mean, 4);
  close(st.sd, Math.sqrt(12.5)); // STDEV.S
  assert.equal(st.median, 3);
  assert.equal(st.iqr, 2);
  close(st.skew, 1.6970562748477, 1e-9); // SKEW(1,2,3,4,10)
  // 左右対称なら歪度 0
  close(H.stats([1, 2, 3, 4, 5]).skew, 0);
  // 件数が少ない・ばらつきがないときは計算しない
  assert.equal(H.stats([5]).sd, null);
  assert.equal(H.stats([5, 5, 5]).skew, null);
  assert.equal(H.stats([]).mean, null);
});

test("きりのよい幅に丸める", () => {
  assert.equal(H.niceWidth(0.37), 0.5);
  assert.equal(H.niceWidth(1.3), 1);
  assert.equal(H.niceWidth(1.6), 2);
  assert.equal(H.niceWidth(3), 2.5);
  assert.equal(H.niceWidth(4), 5);
  assert.equal(H.niceWidth(7.5), 10);
  assert.equal(H.niceWidth(0.0031), 0.0025);
  assert.equal(H.niceWidth(26), 25);
  // 整数のデータでは 1 以上の整数
  assert.equal(H.niceWidth(0.3, true), 1);
  assert.equal(H.niceWidth(2.6, true), 3);
});

test("自動はスタージェスと FD の狭い方。データが多いと FD になる", () => {
  const r = rng(1);
  const big = asc(Array.from({ length: 20000 }, () => 50 + 10 * r.norm()));
  const hb = H.makeBins(big, {});
  assert.equal(hb.ruleUsed, "fd");
  assert.equal(hb.width, 1); // 2·IQR·n^(-1/3) ≈ 0.99
  // スタージェスを指定すると階級が少ない
  const hs = H.makeBins(big, { rule: "sturges" });
  assert.equal(hs.ruleUsed, "sturges");
  assert.ok(hs.bins.length < hb.bins.length);
  // スコット
  assert.equal(H.makeBins(big, { rule: "scott" }).ruleUsed, "scott");
  // 少ないデータではスタージェス
  const small = asc(Array.from({ length: 20 }, () => r.u() * 100));
  assert.equal(H.makeBins(small, {}).ruleUsed, "sturges");
});

test("四分位範囲が 0 ならスタージェス", () => {
  const xs = asc([...Array(50).fill(3), 1, 9, 10]);
  const h = H.makeBins(xs, { rule: "fd" });
  assert.equal(h.ruleUsed, "sturges");
});

test("階級は「以上・未満」で、最小値から最大値まで全部の値が入る", () => {
  const r = rng(2);
  const xs = Array.from({ length: 5000 }, () => Math.exp(3 + r.norm()));
  const h = H.makeBins(asc(xs), {});
  const counts = H.countBins(h, xs);
  assert.equal(counts.reduce((a, b) => a + b, 0), xs.length);
  assert.ok(h.bins[0].lo <= Math.min(...xs));
  assert.ok(h.bins[h.bins.length - 1].hi > Math.max(...xs));
  // 境界は幅の倍数で、浮動小数点の端数が出ない
  h.bins.forEach((b, i) => {
    assert.equal(b.hi, h.bins[i + 1] ? h.bins[i + 1].lo : b.hi);
    assert.ok(Math.abs(b.lo / h.width - Math.round(b.lo / h.width)) < 1e-9);
  });
});

test("境界ちょうどの値は上の階級に入る(浮動小数点の誤差があっても)", () => {
  const h = H.makeBins([0, 0.1, 0.2, 0.3], { rule: "width", width: 0.1 });
  assert.deepEqual(h.bins.map((b) => b.lo), [0, 0.1, 0.2, 0.3]);
  assert.deepEqual(H.countBins(h, [0, 0.1, 0.2, 0.3]), [1, 1, 1, 1]);
  // 最大値が境界ちょうどなら、その値の階級を足す
  const h2 = H.makeBins([0, 5, 10], { rule: "width", width: 5 });
  assert.deepEqual(h2.bins.map((b) => [b.lo, b.hi]), [[0, 5], [5, 10], [10, 15]]);
});

test("整数のデータを幅 1 で数えるときは、整数を中心にした階級", () => {
  const xs = [0, 1, 1, 2, 2, 2, 3, 4];
  const h = H.makeBins(xs, {});
  assert.equal(h.width, 1);
  assert.equal(h.discrete, true);
  assert.deepEqual(h.bins.map((b) => b.mid), [0, 1, 2, 3, 4]);
  assert.deepEqual(h.bins[0], { lo: -0.5, hi: 0.5, mid: 0 });
  assert.deepEqual(H.countBins(h, xs), [1, 2, 3, 1, 1]);
  // 広い範囲の整数は整数の幅(端数の階級を作らない)
  const r = rng(3);
  const wide = asc(Array.from({ length: 300 }, () => Math.floor(r.u() * 1000)));
  const hw = H.makeBins(wide, {});
  assert.ok(Number.isInteger(hw.width) && hw.width > 1);
  assert.equal(hw.discrete, false);
});

test("階級数・階級幅・始点の指定", () => {
  const xs = asc([0.1, 0.2, 0.3, 0.35, 0.9]);
  // 階級数は目安(きりのよい幅にして始点を幅の倍数にそろえる)
  const hc = H.makeBins(xs, { rule: "count", count: 4 });
  assert.equal(hc.width, 0.2);
  assert.ok(Math.abs(hc.bins.length - 4) <= 1);
  // 階級幅はそのまま
  const hw = H.makeBins(xs, { rule: "width", width: 0.25 });
  assert.equal(hw.width, 0.25);
  assert.deepEqual(hw.bins.map((b) => b.lo), [0, 0.25, 0.5, 0.75]);
  // 始点より小さい値は除く
  const hs = H.makeBins(xs, { rule: "width", width: 0.25, start: 0.25 });
  assert.equal(hs.below, 2);
  assert.equal(hs.bins[0].lo, 0.25);
  assert.deepEqual(H.countBins(hs, xs), [2, 0, 1]);
});

test("階級は 200 までに抑える", () => {
  const xs = asc([0, 0.5, 1]);
  const h = H.makeBins(xs, { rule: "width", width: 0.0001 });
  assert.equal(h.capped, true);
  assert.ok(h.bins.length <= H.MAX_BINS);
  assert.deepEqual(H.countBins(h, xs).reduce((a, b) => a + b, 0), 3);
});

test("全部同じ値・1 件だけでも 1 階級になる", () => {
  const h = H.makeBins([5, 5, 5], {});
  assert.equal(h.bins.length, 1);
  assert.deepEqual(H.countBins(h, [5, 5, 5]), [3]);
  const h1 = H.makeBins([3.7], {});
  assert.equal(h1.bins.length, 1);
  assert.deepEqual(H.countBins(h1, [3.7]), [1]);
  assert.equal(H.makeBins([], {}).bins.length, 1);
});
