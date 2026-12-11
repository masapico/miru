/*
 * analysis.js — 四象限マトリクス・相関係数・回帰直線の計算(DOM 非依存)
 *
 * 入力は VizTransform.build の結果(描画中のデータ)。ブラウザでは window.VizAnalysis、Node では module.exports。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.VizAnalysis = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DAY_MS = 864e5;

  function isNum(v) { return typeof v === "number" && isFinite(v); }

  /**
   * 系列のデータを数値の対 [{x, y}] にする。空の値は除く。
   * カテゴリ・期間軸(res.labels あり)では x を項目の番号(0, 1, 2 …)にする。
   */
  function points(s, res) {
    var out = [];
    if (res.labels) {
      s.data.forEach(function (y, i) { if (isNum(y)) out.push({ x: i, y: y }); });
    } else {
      s.data.forEach(function (p) { if (p && isNum(p.x) && isNum(p.y)) out.push({ x: p.x, y: p.y }); });
    }
    return out;
  }

  function mean(arr) {
    if (!arr.length) return null;
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  /** 平均を引いてから積和を取る(時刻のような大きな x でも桁落ちしにくい) */
  function moments(pts) {
    var n = pts.length;
    var mx = mean(pts.map(function (p) { return p.x; }));
    var my = mean(pts.map(function (p) { return p.y; }));
    var sxx = 0, syy = 0, sxy = 0;
    pts.forEach(function (p) {
      var dx = p.x - mx, dy = p.y - my;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    });
    return { n: n, mx: mx, my: my, sxx: sxx, syy: syy, sxy: sxy };
  }

  /** ピアソンの相関係数。3 点未満、または X・Y のどちらかが一定なら null */
  function pearson(pts) {
    if (pts.length < 3) return null;
    var m = moments(pts);
    if (!(m.sxx > 0) || !(m.syy > 0)) return null;
    var r = m.sxy / Math.sqrt(m.sxx * m.syy);
    return Math.max(-1, Math.min(1, r));
  }

  /**
   * 最小二乗の回帰直線 y = slope * x + intercept。2 点未満、または X が一定なら null
   * @returns {{slope, intercept, r2, n, x0, x1}|null}  x0・x1 はデータの X の範囲(線を引く両端)
   */
  function linearFit(pts) {
    if (pts.length < 2) return null;
    var m = moments(pts);
    if (!(m.sxx > 0)) return null;
    var slope = m.sxy / m.sxx;
    var x0 = Infinity, x1 = -Infinity;
    pts.forEach(function (p) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; });
    return {
      slope: slope,
      intercept: m.my - slope * m.mx,
      r2: m.syy > 0 ? (m.sxy * m.sxy) / (m.sxx * m.syy) : null,
      n: m.n,
      x0: x0,
      x1: x1,
    };
  }

  /** 傾きを表示する単位。factor を掛けると「label あたり」の値になる */
  function slopeUnit(res) {
    if (res.labels) return { label: "1 項目あたり", factor: 1 };
    if (res.xKind === "time") return { label: "1 日あたり", factor: DAY_MS };
    return { label: "", factor: 1 };
  }

  /**
   * 分析ごとに、いまのグラフの設定で描けるか。画面で押せなくするときの理由も返す
   * @param opt  {chartType, chartTypeRight, xType}  chartTypeRight は右軸を使うときだけ(散布図では無視)。
   *             xType は X の列の型(datetime / number / category / text)
   * @returns {{quadrant: {ok, reason}, correlation: {ok, reason}, regression: {ok, reason}}}
   */
  function availability(opt) {
    opt = opt || {};
    var t = opt.chartType || "line";
    var right = t !== "scatter" && opt.chartTypeRight ? opt.chartTypeRight : null;
    function res(reason) { return { ok: !reason, reason: reason || null }; }
    var scatterOnly = t === "scatter" ? null : "散布図でのみ表示できます";
    var reg = null;
    if (t === "pie" || t === "histogram") reg = "円グラフ・ヒストグラムでは表示できません";
    else if (opt.xType && opt.xType !== "datetime" && opt.xType !== "number") reg = "X 軸が数値・日時のときだけ表示できます";
    else if (t === "stacked" && (!right || right === "stacked")) reg = "積み上げ棒では表示できません";
    return { quadrant: res(scatterOnly), correlation: res(scatterOnly), regression: res(reg) };
  }

  /**
   * @param res  VizTransform.build の結果
   * @param opt  {quadrant, correlation, regression, chartType, chartTypeRight}
   * @returns {{any: boolean, quadrant: {mx, my, counts, onLine, n}|null,
   *            series: {r, fit}[], notes: string[], slopeUnit: {label, factor}}}
   *   quadrant.counts は [右上, 左上, 左下, 右下] の点数。平均線の上にある点は onLine に数える
   */
  function analyze(res, opt) {
    opt = opt || {};
    var chartType = opt.chartType || "line";
    var isScatter = chartType === "scatter";
    var rightType = !isScatter && opt.chartTypeRight ? opt.chartTypeRight : chartType;
    var out = {
      any: false,
      quadrant: null,
      series: res.series.map(function () { return { r: null, fit: null }; }),
      notes: [],
      slopeUnit: slopeUnit(res),
    };
    if (chartType === "pie") return out;
    var pts = res.series.map(function (s) { return points(s, res); });

    if (opt.quadrant && isScatter) {
      var all = [];
      var hasRight = false;
      res.series.forEach(function (s, i) {
        if (s.axis === "y2") hasRight = true;
        else all = all.concat(pts[i]);
      });
      if (hasRight) out.notes.push("四象限マトリクスは左軸の系列の点で描いています。");
      if (all.length) {
        var mx = mean(all.map(function (p) { return p.x; }));
        var my = mean(all.map(function (p) { return p.y; }));
        var counts = [0, 0, 0, 0], onLine = 0;
        all.forEach(function (p) {
          if (p.x === mx || p.y === my) onLine++;
          else if (p.y > my) counts[p.x > mx ? 0 : 1]++;
          else counts[p.x < mx ? 2 : 3]++;
        });
        out.quadrant = { mx: mx, my: my, counts: counts, onLine: onLine, n: all.length };
        out.any = true;
      }
    }

    if (opt.correlation && isScatter) {
      res.series.forEach(function (s, i) { out.series[i].r = pearson(pts[i]); });
      out.any = true;
    }

    var avail = availability({ chartType: chartType, chartTypeRight: opt.chartTypeRight, xType: res.xType });
    if (opt.regression) {
      if (!avail.regression.ok) {
        out.notes.push("回帰直線は表示していません(" + avail.regression.reason + ")。");
      } else {
        var skippedStack = false;
        res.series.forEach(function (s, i) {
          var t = s.axis === "y2" ? rightType : chartType;
          if (t === "stacked") { skippedStack = true; return; }
          out.series[i].fit = linearFit(pts[i]);
        });
        if (skippedStack) out.notes.push("積み上げ棒の系列には回帰直線を表示しません。");
        out.any = true;
      }
    }
    return out;
  }

  return {
    points: points,
    mean: mean,
    pearson: pearson,
    linearFit: linearFit,
    slopeUnit: slopeUnit,
    availability: availability,
    analyze: analyze,
  };
});
