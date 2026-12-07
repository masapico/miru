/*
 * histogram.js — 度数分布(階級の決め方)と要約統計量(DOM 非依存)
 *
 * ブラウザでは window.VizHistogram、Node では module.exports。
 *
 * 階級は「lo 以上 hi 未満」。始点は幅の倍数にそろえ、最大値が入るまで階級を並べる。
 * 自動の階級幅はスタージェスとフリードマン=ダイアコニスの狭い方(NumPy の "auto" と同じ考え方)で、
 * 1・2・2.5・5 × 10^k のきりのよい値に丸める。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.VizHistogram = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MAX_BINS = 200;
  var RULE_LABEL = {
    auto: "自動",
    sturges: "スタージェス",
    scott: "スコット",
    fd: "フリードマン=ダイアコニス",
    count: "階級数を指定",
    width: "階級幅を指定",
  };

  /** 小さい順に並んだ配列の分位点(線形補間。Excel の QUARTILE.INC・R の type 7 と同じ) */
  function quantile(sorted, p) {
    var n = sorted.length;
    if (!n) return null;
    var h = (n - 1) * p;
    var lo = Math.floor(h);
    if (lo >= n - 1) return sorted[n - 1];
    return sorted[lo] + (h - lo) * (sorted[lo + 1] - sorted[lo]);
  }

  /**
   * 要約統計量。sorted は小さい順に並んだ数値の配列。
   * sd は n−1 で割る標本標準偏差、skew は Excel の SKEW と同じ補正つきの歪度。
   */
  function stats(sorted) {
    var n = sorted.length;
    if (!n) return { n: 0, mean: null, sd: null, min: null, q1: null, median: null, q3: null, max: null, iqr: null, skew: null };
    var sum = 0;
    for (var i = 0; i < n; i++) sum += sorted[i];
    var mean = sum / n;
    var m2 = 0, m3 = 0;
    for (var j = 0; j < n; j++) {
      var d = sorted[j] - mean;
      m2 += d * d;
      m3 += d * d * d;
    }
    var sd = n > 1 ? Math.sqrt(m2 / (n - 1)) : null;
    var skew = null;
    if (n > 2 && sd > 0) skew = (n / ((n - 1) * (n - 2))) * (m3 / (sd * sd * sd));
    var q1 = quantile(sorted, 0.25), q3 = quantile(sorted, 0.75);
    return {
      n: n,
      mean: mean,
      sd: sd,
      min: sorted[0],
      q1: q1,
      median: quantile(sorted, 0.5),
      q3: q3,
      max: sorted[n - 1],
      iqr: q3 - q1,
      skew: skew,
    };
  }

  /** 幅の小数の桁数(境界の値を丸めるのに使う) */
  function decimalsOf(w) {
    var s = String(+w.toPrecision(12));
    var m = /e-(\d+)$/.exec(s);
    if (m) {
      var mant = s.split("e")[0];
      var md = mant.indexOf(".") >= 0 ? mant.length - mant.indexOf(".") - 1 : 0;
      return +m[1] + md;
    }
    var dot = s.indexOf(".");
    return dot < 0 ? 0 : s.length - dot - 1;
  }

  function roundTo(v, dec) {
    return dec > 100 ? v : +v.toFixed(dec);
  }

  /** h に最も近い(対数で比べて)きりのよい幅。integer なら 1 以上の整数 */
  function niceWidth(h, integer) {
    if (!(h > 0) || !isFinite(h)) return integer ? 1 : null;
    var e = Math.floor(Math.log10(h));
    var f = h / Math.pow(10, e);
    var best = 1, bestD = Infinity;
    [1, 2, 2.5, 5, 10].forEach(function (c) {
      var d = Math.abs(Math.log(c) - Math.log(f));
      if (d < bestD) { bestD = d; best = c; }
    });
    var w = roundTo(best * Math.pow(10, e), Math.max(0, 1 - e));
    if (integer) w = Math.max(1, Math.round(w));
    return w;
  }

  /** h 以上で最小の、有効数字 2 桁の幅(階級数の指定・上限で使う) */
  function ceilWidth(h, integer) {
    if (!(h > 0) || !isFinite(h)) return integer ? 1 : null;
    var e = Math.floor(Math.log10(h)) - 1;
    var unit = Math.pow(10, e);
    var w = roundTo(Math.ceil(roundTo(h / unit, 9)) * unit, Math.max(0, -e));
    if (integer) w = Math.max(1, Math.ceil(w));
    return w;
  }

  /**
   * 規則から求めた(丸める前の)階級幅。{h, ruleUsed}
   * 範囲が 0(全部同じ値)なら h は 0。
   */
  function rawWidth(sorted, st, rule) {
    var n = sorted.length;
    var range = st.max - st.min;
    var sturges = range / (Math.ceil(Math.log2(n)) + 1);
    var fd = 2 * st.iqr * Math.pow(n, -1 / 3);
    if (rule === "sturges") return { h: sturges, ruleUsed: "sturges" };
    if (rule === "scott") {
      if (st.sd > 0) return { h: 3.49 * st.sd * Math.pow(n, -1 / 3), ruleUsed: "scott" };
      return { h: sturges, ruleUsed: "sturges" };
    }
    if (rule === "fd") {
      if (fd > 0) return { h: fd, ruleUsed: "fd" };
      return { h: sturges, ruleUsed: "sturges" };
    }
    // auto: 両方の狭い方。四分位範囲が 0 ならスタージェス
    if (fd > 0 && fd < sturges) return { h: fd, ruleUsed: "fd" };
    return { h: sturges, ruleUsed: "sturges" };
  }

  /**
   * 階級を決める。
   * @param sorted 小さい順に並んだ数値の配列(全グループ分)
   * @param opt {rule: "auto"|"sturges"|"scott"|"fd"|"count"|"width", count, width, start}
   * @return {start, width, decimals, bins:[{lo, hi, mid}], rule, ruleUsed, capped, below, discrete, index(v)}
   *   discrete: 整数のデータを幅 1 で数えた(階級の中心が整数)
   *   index(v) は v の階級の番号(始点より小さければ -1)
   */
  function makeBins(sorted, opt) {
    opt = opt || {};
    var rule = RULE_LABEL[opt.rule] ? opt.rule : "auto";
    var start0 = typeof opt.start === "number" && isFinite(opt.start) ? opt.start : null;
    var below = 0;
    if (start0 !== null) {
      while (below < sorted.length && sorted[below] < start0) below++;
      if (below) sorted = sorted.slice(below);
    }
    var empty = !sorted.length;
    var st = empty ? null : stats(sorted);
    var integer = !empty && sorted.every(function (v) { return v === Math.floor(v); }) &&
      (start0 === null || start0 === Math.floor(start0));
    var range = empty ? 0 : st.max - st.min;

    var w = null, ruleUsed = rule;
    if (rule === "width" && opt.width > 0) {
      w = opt.width;
    } else if (rule === "count" && opt.count >= 1) {
      w = ceilWidth(range / Math.floor(opt.count), integer);
    } else if (!empty) {
      var r = rawWidth(sorted, st, rule === "width" || rule === "count" ? "auto" : rule);
      ruleUsed = r.ruleUsed;
      w = niceWidth(r.h, integer);
    }
    if (!(w > 0)) {
      // 全部同じ値など: 値の大きさの 1/10 ほどの幅にする
      var v0 = empty ? 0 : Math.abs(st.min);
      w = integer || empty ? 1 : niceWidth(v0 > 0 ? v0 / 10 : 1, false);
    }

    // 整数のデータを幅 1 で数えるときは、階級を「k − 0.5 以上 k + 0.5 未満」にして、棒の中心を整数に合わせる
    var discrete = false;
    function setup(width) {
      discrete = integer && width === 1 && start0 === null && !empty;
      var dec = Math.min(decimalsOf(width), 15) + (discrete ? 1 : 0);
      var st0 = start0 !== null ? start0 : empty ? 0
        : discrete ? st.min - 0.5
        : roundTo(Math.floor(roundTo(st.min / width, 9)) * width, dec);
      var d2 = Math.max(dec, Math.min(decimalsOf(st0), 15));
      function b(i) { return roundTo(st0 + i * width, d2); }
      function index(v) {
        if (v < st0) return -1;
        var i = Math.floor((v - st0) / width);
        if (v >= b(i + 1)) i++;
        else if (v < b(i)) i--;
        return i;
      }
      var k = empty ? 1 : index(st.max) + 1;
      return { start: st0, dec: d2, b: b, index: index, k: k };
    }
    var s = setup(w);
    var capped = false;
    if (s.k > MAX_BINS) {
      capped = true;
      w = ceilWidth((range || w) / (MAX_BINS - 1), integer);
      s = setup(w);
      while (s.k > MAX_BINS) { w = ceilWidth(w * 1.01, integer); s = setup(w); }
    }

    var bins = [];
    for (var i = 0; i < s.k; i++) {
      var lo = s.b(i), hi = s.b(i + 1);
      bins.push({ lo: lo, hi: hi, mid: roundTo((lo + hi) / 2, s.dec + 1) });
    }
    return {
      start: s.start,
      width: w,
      decimals: s.dec,
      bins: bins,
      rule: rule,
      ruleUsed: ruleUsed,
      capped: capped,
      below: below,
      discrete: discrete,
      index: s.index,
    };
  }

  /** 階級ごとの度数。values は数値の配列(並び不問)。範囲外(始点より小さい)は数えない */
  function countBins(hist, values) {
    var counts = new Array(hist.bins.length).fill(0);
    var k = hist.bins.length;
    for (var i = 0; i < values.length; i++) {
      var j = hist.index(values[i]);
      if (j >= 0 && j < k) counts[j]++;
    }
    return counts;
  }

  return {
    MAX_BINS: MAX_BINS,
    RULE_LABEL: RULE_LABEL,
    quantile: quantile,
    stats: stats,
    niceWidth: niceWidth,
    ceilWidth: ceilWidth,
    makeBins: makeBins,
    countBins: countBins,
  };
});
