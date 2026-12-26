/*
 * chart-view.js — transform の結果から Chart.js の設定を組み立てて描画する
 */
(function () {
  "use strict";
  var D = window.VizDate;

  // DADS プリミティブカラーから選定。色覚多様性シミュレーションで隣接ペアの識別性を検証済み
  // blue-600, orange-600, green-600, magenta-600, yellow-700, purple-600, cyan-600, red-900
  var PALETTE = ["#3460fb", "#fb5b01", "#259d63", "#db00db", "#b78f00", "#8843e1", "#00a3bf", "#ce0000"];
  var PALETTE_NAMES = ["青", "橙", "緑", "赤紫", "黄土", "紫", "水色", "赤"];
  var TEXT = "#333333";     // solid-gray-800
  var MUTED = "#666666";    // solid-gray-600
  var GRID = "#e6e6e6";     // solid-gray-100
  var AXIS = "#949494";     // solid-gray-420

  var Chart = window.Chart;
  Chart.defaults.font.family = '"Noto Sans JP", "Hiragino Sans", "Yu Gothic UI", "Meiryo", sans-serif';
  Chart.defaults.font.size = 13;
  Chart.defaults.color = TEXT;
  Chart.defaults.borderColor = GRID;

  // PNG 保存時に背景が透明にならないよう白で塗る
  var bgPlugin = {
    id: "vizBackground",
    beforeDraw: function (chart) {
      var c = chart.ctx;
      c.save();
      c.globalCompositeOperation = "destination-over";
      c.fillStyle = "#ffffff";
      c.fillRect(0, 0, chart.width, chart.height);
      c.restore();
    },
  };

  /* ---------- 下部の注記・出典 ---------- */

  var FOOTER_FONT = { size: 12, lineHeight: 1.5 };
  var FOOTER_PAD = { top: 10, x: 8, bottom: 4 };

  /** 幅に収まるよう折り返す。日本語は文字単位、空白があれば空白の位置で切る */
  function wrapText(measure, text, maxWidth) {
    var out = [];
    String(text).split(/\r?\n/).forEach(function (para) {
      var line = "";
      Array.from(para).forEach(function (ch) {
        if (line && measure(line + ch) > maxWidth) {
          var sp = line.lastIndexOf(" ");
          if (ch !== " " && sp > 0 && /[\x21-\x7e]$/.test(line)) {
            out.push(line.slice(0, sp));
            line = line.slice(sp + 1) + ch;
          } else {
            out.push(line);
            line = ch === " " ? "" : ch;
          }
        } else {
          line += ch;
        }
      });
      out.push(line);
    });
    return out;
  }

  /** Chart.js のレイアウトに参加する下部テキストの箱(組み込みの Title と同じ仕組み) */
  function FooterBox(chart) {
    this.chart = chart;
    this.ctx = chart.ctx;
    this.options = {};
    this.lines = [];
    this.top = this.bottom = this.left = this.right = this.width = this.height = 0;
  }
  FooterBox.prototype.isHorizontal = function () { return true; };
  FooterBox.prototype._font = function () {
    return FOOTER_FONT.size + "px " + Chart.defaults.font.family;
  };
  FooterBox.prototype.update = function (maxWidth) {
    var texts = this.options.texts || [];
    this.width = maxWidth;
    this.left = 0;
    this.right = maxWidth;
    if (!texts.length) { this.lines = []; this.height = 0; return; }
    var ctx = this.ctx;
    ctx.save();
    ctx.font = this._font();
    var w = Math.max(40, maxWidth - FOOTER_PAD.x * 2);
    var lines = [];
    texts.forEach(function (t) {
      lines = lines.concat(wrapText(function (s) { return ctx.measureText(s).width; }, t, w));
    });
    ctx.restore();
    this.lines = lines;
    this.height = FOOTER_PAD.top + lines.length * FOOTER_FONT.size * FOOTER_FONT.lineHeight + FOOTER_PAD.bottom;
  };
  FooterBox.prototype.draw = function () {
    if (!this.lines.length) return;
    var ctx = this.ctx;
    var lh = FOOTER_FONT.size * FOOTER_FONT.lineHeight;
    ctx.save();
    ctx.font = this._font();
    ctx.fillStyle = MUTED;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    var x = this.left + FOOTER_PAD.x;
    var y = this.top + FOOTER_PAD.top + lh / 2;
    this.lines.forEach(function (l, i) { ctx.fillText(l, x, y + i * lh); });
    ctx.restore();
  };

  var footerPlugin = {
    id: "vizFooter",
    start: function (chart, args, opts) {
      var box = new FooterBox(chart);
      box.options = opts;
      Chart.layouts.configure(chart, box, opts);
      Chart.layouts.addBox(chart, box);
      chart.$vizFooter = box;
    },
    stop: function (chart) {
      if (chart.$vizFooter) Chart.layouts.removeBox(chart, chart.$vizFooter);
      delete chart.$vizFooter;
    },
    beforeUpdate: function (chart, args, opts) {
      var box = chart.$vizFooter;
      if (!box) return;
      Chart.layouts.configure(chart, box, opts);
      box.options = opts;
    },
    // 凡例(1000)より外側に置く
    defaults: { position: "bottom", weight: 3000, fullSize: true, texts: [] },
  };

  /* ---------- 点の大きさ(散布図) ---------- */

  var SIZE_MAX_R = 18, SIZE_MIN_R = 2;
  var SIZE_LEGEND = { font: 12, padY: 4, gap: 6, itemGap: 16 };

  /** 点の半径。面積が値に比例する。大きさにできない値(空・負)は最小 */
  function sizeRadius(v, max) {
    if (!window.VizTransform.isValidSize(v) || !(max > 0)) return SIZE_MIN_R;
    return Math.max(SIZE_MIN_R, SIZE_MAX_R * Math.sqrt(v / max));
  }

  /** v 以下で最大の、きりのよい値(1・2・5 × 10^k) */
  function niceFloor(v) {
    var e = Math.floor(Math.log10(v));
    var m = v / Math.pow(10, e);
    var d = m >= 5 ? 5 : m >= 2 ? 2 : 1;
    return Number(d + "e" + e);
  }

  /** 凡例に出す見本の値(小さい順、最大 3 つ) */
  function sizeSamples(max) {
    if (!(max > 0)) return [];
    var top = niceFloor(max);
    return [niceFloor(top / 10), niceFloor(top / 3), top].filter(function (v, i, a) { return v > 0 && a.indexOf(v) === i; });
  }

  /** 大きさの見本。凡例と描画領域の間に 1 行で置く(グラフが狭いときは小さい見本から省く) */
  function SizeLegendBox(chart) {
    this.chart = chart;
    this.ctx = chart.ctx;
    this.options = {};
    this.items = [];
    this.height = this.width = 0;
  }
  SizeLegendBox.prototype.isHorizontal = function () { return true; };
  SizeLegendBox.prototype._font = function () { return SIZE_LEGEND.font + "px " + Chart.defaults.font.family; };
  SizeLegendBox.prototype.update = function (maxWidth) {
    var o = this.options, ctx = this.ctx, L = SIZE_LEGEND;
    this.width = maxWidth;
    this.items = [];
    this.height = 0;
    if (!(o.max > 0)) return;
    ctx.save();
    ctx.font = this._font();
    this.title = "点の大きさ: " + o.name;
    var titleW = ctx.measureText(this.title).width;
    var items = sizeSamples(o.max).map(function (v) {
      var r = sizeRadius(v, o.max), text = fmtNum(v);
      return { r: r, text: text, w: L.itemGap + r * 2 + L.gap + ctx.measureText(text).width };
    });
    ctx.restore();
    function total() { return items.reduce(function (a, it) { return a + it.w; }, titleW); }
    while (items.length > 1 && total() > maxWidth) items.shift();
    this.items = items;
    this.total = total();
    this.height = Math.ceil(items[items.length - 1].r * 2) + L.padY * 2;
  };
  SizeLegendBox.prototype.draw = function () {
    if (!this.items.length) return;
    var ctx = this.ctx, L = SIZE_LEGEND;
    var x = this.left + Math.max(0, (this.width - this.total) / 2);
    var y = this.top + this.height / 2;
    ctx.save();
    ctx.font = this._font();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 1;
    ctx.fillStyle = TEXT;
    ctx.fillText(this.title, x, y);
    x += this.total - this.items.reduce(function (a, it) { return a + it.w; }, 0);
    this.items.forEach(function (it) {
      ctx.beginPath();
      ctx.arc(x + L.itemGap + it.r, y, it.r, 0, Math.PI * 2);
      ctx.closePath();
      ctx.fillStyle = GRID;
      ctx.fill();
      ctx.strokeStyle = MUTED;
      ctx.stroke();
      ctx.fillStyle = TEXT;
      ctx.fillText(it.text, x + L.itemGap + it.r * 2 + L.gap, y);
      x += it.w;
    });
    ctx.restore();
  };

  var sizeLegendPlugin = {
    id: "vizSizeLegend",
    start: function (chart, args, opts) {
      var box = new SizeLegendBox(chart);
      box.options = opts;
      Chart.layouts.configure(chart, box, opts);
      Chart.layouts.addBox(chart, box);
      chart.$vizSizeLegend = box;
    },
    stop: function (chart) {
      if (chart.$vizSizeLegend) Chart.layouts.removeBox(chart, chart.$vizSizeLegend);
      delete chart.$vizSizeLegend;
    },
    beforeUpdate: function (chart, args, opts) {
      var box = chart.$vizSizeLegend;
      if (!box) return;
      Chart.layouts.configure(chart, box, opts);
      box.options = opts;
    },
    // 凡例(1000)より内側に置く
    defaults: { position: "top", weight: 900, fullSize: true, name: "", max: 0 },
  };

  /** 散布図のデータセットに、点ごとの大きさと色を付ける(重なりが見えるよう塗りは半透明、大きさにできない点は白抜き) */
  function applyPointSize(ds, s, size, c) {
    var fill = alpha(c, 0.55);
    function valueOf(ctx) { var p = s.data[ctx.dataIndex]; return p ? p.size : null; }
    Object.assign(ds, {
      pointRadius: function (ctx) { return sizeRadius(valueOf(ctx), size.max); },
      pointHoverRadius: function (ctx) { return sizeRadius(valueOf(ctx), size.max) + 2; },
      backgroundColor: function (ctx) { return window.VizTransform.isValidSize(valueOf(ctx)) ? fill : "#ffffff"; },
      borderColor: c,
      borderWidth: 1,
    });
  }

  /* ---------- グラフ上のコメント(点 + 引き出し線 + 吹き出し) ---------- */

  var NOTE_FONT = { size: 12, lineHeight: 1.45 };
  var NOTE_PAD = { x: 8, y: 5 };
  var NOTE_MAX_W = 240;
  // 引き出し線の先の矢じり(長さ px・片側の開き角)
  var NOTE_ARROW = { len: 8, spread: Math.PI / 7 };
  var NOTE_SNAP_PX = 12;

  function isCategoryScale(scale) { return scale && scale.type === "category"; }

  /** コメントの x 値(カテゴリ軸はラベル)を画素位置にする。描けないときは null */
  function noteXPixel(chart, x) {
    var xs = chart.scales.x;
    if (!xs) return null;
    if (isCategoryScale(xs)) {
      var idx = (chart.data.labels || []).indexOf(x);
      if (idx < 0 || idx < xs.min || idx > xs.max) return null;
      return xs.getPixelForValue(idx);
    }
    if (typeof x !== "number" || x < xs.min || x > xs.max) return null;
    return xs.getPixelForValue(x);
  }

  /** 角丸の四角のパス(canvas2svg に roundRect がないため arcTo で描く) */
  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  var notesPlugin = {
    id: "vizNotes",
    afterDatasetsDraw: function (chart, args, opts) {
      var hits = [];
      chart.$vizNotes = hits;
      var items = (opts && opts.items) || [];
      if (!items.length) return;
      var ctx = chart.ctx;
      var area = chart.chartArea;
      var lh = NOTE_FONT.size * NOTE_FONT.lineHeight;
      ctx.save();
      ctx.font = NOTE_FONT.size + "px " + Chart.defaults.font.family;
      items.forEach(function (n) {
        var ys = chart.scales[n.axis] || chart.scales.y;
        var px = noteXPixel(chart, n.x);
        if (px === null || !ys || typeof n.y !== "number") return;
        var py = ys.getPixelForValue(n.y);
        if (px < area.left - 1 || px > area.right + 1 || py < area.top - 1 || py > area.bottom + 1) return;

        var text = String(n.text || "").trim();
        var box = null;
        var lines = [];
        // 引き出し線の吹き出し側の端。文字がなければ (px + dx, py + dy)
        var ex = px + (n.dx || 0), ey = py + (n.dy || 0);
        if (text) {
          lines = wrapText(function (s) { return ctx.measureText(s).width; }, text, NOTE_MAX_W);
          var tw = 0;
          lines.forEach(function (l) { tw = Math.max(tw, ctx.measureText(l).width); });
          var bw = Math.ceil(tw) + NOTE_PAD.x * 2;
          var bh = Math.ceil(lines.length * lh) + NOTE_PAD.y * 2;
          // (px + dx, py + dy) を吹き出しの中心にし、キャンバスの内側に収める
          var bx = Math.min(Math.max(ex - bw / 2, 1), chart.width - bw - 1);
          var by = Math.min(Math.max(ey - bh / 2, 1), chart.height - bh - 1);
          box = { x: bx, y: by, w: bw, h: bh };
          ex = bx + bw / 2;
          ey = by + bh / 2;
        }

        // 引き出し線(吹き出しの中心へ向けて引き、吹き出しの白地で覆う)。
        // 指している位置は点ではなく矢じりで示す(点はデータの点と見分けにくい)
        ctx.strokeStyle = MUTED;
        ctx.lineWidth = 1.5;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        if (box) {
          ctx.lineWidth = 1;
          roundRectPath(ctx, bx, by, bw, bh, 4);
          ctx.fillStyle = "#ffffff";
          ctx.fill();
          roundRectPath(ctx, bx, by, bw, bh, 4);
          ctx.strokeStyle = AXIS;
          ctx.stroke();

          ctx.fillStyle = TEXT;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          lines.forEach(function (l, i) { ctx.fillText(l, bx + NOTE_PAD.x, by + NOTE_PAD.y + lh / 2 + i * lh); });
        }

        // 矢じり(塗らない V 字)。吹き出しより後に描き、吹き出しに隠れないようにする
        if (Math.hypot(ex - px, ey - py) > NOTE_ARROW.len) {
          var a = Math.atan2(ey - py, ex - px);
          ctx.strokeStyle = MUTED;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(px + Math.cos(a - NOTE_ARROW.spread) * NOTE_ARROW.len, py + Math.sin(a - NOTE_ARROW.spread) * NOTE_ARROW.len);
          ctx.lineTo(px, py);
          ctx.lineTo(px + Math.cos(a + NOTE_ARROW.spread) * NOTE_ARROW.len, py + Math.sin(a + NOTE_ARROW.spread) * NOTE_ARROW.len);
          ctx.stroke();
        }

        hits.push({ id: n.id, px: px, py: py, ex: ex, ey: ey, box: box });
      });
      ctx.restore();
    },
    defaults: { items: [] },
  };

  /* ---------- 分析(四象限の平均線・回帰直線・相関係数) ---------- */

  var ANALYSIS_FONT = { size: 12, lineHeight: 1.45 };

  /** 背景を白く塗った小さな文字(線の上に置くラベル) */
  function labelText(ctx, text, x, y, align, baseline) {
    var w = ctx.measureText(text).width;
    var h = ANALYSIS_FONT.size + 4;
    var left = align === "right" ? x - w - 3 : x - 3;
    var top = baseline === "bottom" ? y - h : y;
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillRect(left, top, w + 6, h);
    ctx.fillStyle = MUTED;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, left + 3, top + h / 2);
  }

  var analysisPlugin = {
    id: "vizAnalysis",
    afterDatasetsDraw: function (chart, args, opts) {
      if (!opts) return;
      var ctx = chart.ctx, area = chart.chartArea, xs = chart.scales.x;
      if (!xs || !area) return;
      ctx.save();
      ctx.font = ANALYSIS_FONT.size + "px " + Chart.defaults.font.family;

      // 線は描画領域の中だけに描く
      ctx.save();
      ctx.beginPath();
      ctx.rect(area.left, area.top, area.right - area.left, area.bottom - area.top);
      ctx.clip();
      (opts.trends || []).forEach(function (t) {
        var ys = chart.scales[t.axis];
        if (!ys || !chart.isDatasetVisible(t.index)) return;
        var f = t.fit;
        // カテゴリ軸の並んだ棒は、項目の中心ではなくその系列の棒の位置を通す
        var els = isCategoryScale(xs) ? chart.getDatasetMeta(t.index).data : null;
        function px(v) { return els && els[v] && isFinite(els[v].x) ? els[v].x : xs.getPixelForValue(v); }
        ctx.beginPath();
        ctx.moveTo(px(f.x0), ys.getPixelForValue(f.slope * f.x0 + f.intercept));
        ctx.lineTo(px(f.x1), ys.getPixelForValue(f.slope * f.x1 + f.intercept));
        ctx.setLineDash([8, 4]);
        ctx.strokeStyle = t.color;
        ctx.lineWidth = 2;
        ctx.stroke();
      });
      // ヒストグラムの平均・中央値の縦線
      var vls = (opts.vlines || []).filter(function (v) { return chart.isDatasetVisible(v.index); });
      vls.forEach(function (v) {
        var px = xs.getPixelForValue(v.x);
        ctx.beginPath();
        ctx.moveTo(px, area.top);
        ctx.lineTo(px, area.bottom);
        ctx.setLineDash(v.dash);
        ctx.strokeStyle = v.color;
        ctx.lineWidth = 2;
        ctx.stroke();
      });
      var q = opts.quadrant;
      var qx = null, qy = null;
      if (q && chart.scales.y) {
        qx = xs.getPixelForValue(q.mx);
        qy = chart.scales.y.getPixelForValue(q.my);
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = TEXT;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(qx, area.top);
        ctx.lineTo(qx, area.bottom);
        ctx.moveTo(area.left, qy);
        ctx.lineTo(area.right, qy);
        ctx.stroke();
      }
      ctx.restore();
      ctx.setLineDash([]);

      // 縦線のラベル(線の上端。重ならないよう段をずらす)
      vls.forEach(function (v, i) {
        var px = xs.getPixelForValue(v.x);
        if (px < area.left || px > area.right) return;
        var right = px > (area.left + area.right) / 2;
        labelText(ctx, v.label, right ? px - 4 : px + 4, area.top + 2 + i * (ANALYSIS_FONT.size + 6), right ? "right" : "left", "top");
      });

      // 平均線のラベル(X は線の下端、Y は線の右端)
      if (q) {
        if (qx >= area.left && qx <= area.right) labelText(ctx, "X 平均 " + q.xLabel, qx + 4, area.bottom - 2, "left", "bottom");
        if (qy >= area.top && qy <= area.bottom) labelText(ctx, "Y 平均 " + q.yLabel, area.right - 4, qy - 2, "right", "bottom");
      }

      // 相関係数(描画領域の左上の箱)
      var rows = (opts.corr || []).filter(function (c) { return chart.isDatasetVisible(c.index); });
      if (rows.length) {
        var lh = ANALYSIS_FONT.size * ANALYSIS_FONT.lineHeight;
        var swatch = rows.length > 1 ? 18 : 0;
        var texts = rows.map(function (c) {
          var r = c.r === null ? "—" : c.r.toFixed(3);
          return (rows.length > 1 ? c.label + "  " : "") + "r = " + r;
        });
        var tw = 0;
        texts.forEach(function (s) { tw = Math.max(tw, ctx.measureText(s).width); });
        var bw = Math.ceil(tw) + swatch + NOTE_PAD.x * 2;
        var bh = Math.ceil(rows.length * lh) + NOTE_PAD.y * 2;
        var bx = area.left + 8, by = area.top + 8;
        roundRectPath(ctx, bx, by, bw, bh, 4);
        ctx.fillStyle = "rgba(255,255,255,0.92)";
        ctx.fill();
        roundRectPath(ctx, bx, by, bw, bh, 4);
        ctx.strokeStyle = AXIS;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        rows.forEach(function (c, i) {
          var cy = by + NOTE_PAD.y + lh / 2 + i * lh;
          if (swatch) {
            ctx.beginPath();
            ctx.moveTo(bx + NOTE_PAD.x, cy);
            ctx.lineTo(bx + NOTE_PAD.x + swatch - 6, cy);
            ctx.strokeStyle = c.color;
            ctx.lineWidth = 3;
            ctx.stroke();
          }
          ctx.fillStyle = TEXT;
          ctx.fillText(texts[i], bx + NOTE_PAD.x + swatch, cy);
        });
      }
      ctx.restore();
    },
  };

  /** 画素位置にある吹き出し(または印)の id。なければ null。後に描いたものを優先する */
  function noteAt(chart, px, py) {
    var hits = (chart && chart.$vizNotes) || [];
    for (var i = hits.length - 1; i >= 0; i--) {
      var h = hits[i], b = h.box;
      if (b && px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return h.id;
      if (Math.abs(px - h.px) <= 6 && Math.abs(py - h.py) <= 6) return h.id;
      // 文字のないコメントは、吹き出しの代わりに引き出し線の端でつかむ
      if (!b && Math.abs(px - h.ex) <= 6 && Math.abs(py - h.ey) <= 6) return h.id;
    }
    return null;
  }

  /**
   * 画素位置のデータ座標。近くにデータ点があればその点にそろえる(スパイクの頂点を指しやすくする)
   * @returns {{x, y: number, axis: string}|null}
   */
  function valueAt(chart, px, py) {
    var xs = chart.scales.x, area = chart.chartArea;
    if (!xs || !chart.scales.y) return null;
    // 端の点も指せるよう、スナップは描画領域の少し外側のクリックでも受け付ける
    var m = NOTE_SNAP_PX;
    if (px < area.left - m || px > area.right + m || py < area.top - m || py > area.bottom + m) return null;
    var labels = chart.data.labels || [];
    // 線の点・棒の上端(element の x, y)との距離で探す。棒の中心で探すと、高い棒の上端を指せないため
    var best = null, bestD = NOTE_SNAP_PX;
    chart.getSortedVisibleDatasetMetas().forEach(function (meta) {
      meta.data.forEach(function (p, index) {
        if (!p || p.skip || isNaN(p.x) || isNaN(p.y)) return;
        var d = Math.hypot(p.x - px, p.y - py);
        if (d <= bestD) { bestD = d; best = { meta: meta, index: index, element: p }; }
      });
    });
    if (best) {
      var axis = best.meta.yAxisID || "y";
      var parsed = best.meta.controller.getParsed(best.index);
      var sx = isCategoryScale(xs) ? labels[parsed.x] : parsed.x;
      // 積み上げでは描かれた位置(山の上端)を指す
      return { x: sx, y: chart.scales[axis].getValueForPixel(best.element.y), axis: axis };
    }
    if (px < area.left || px > area.right || py < area.top || py > area.bottom) return null;
    var xv = xs.getValueForPixel(px);
    if (isCategoryScale(xs)) {
      var idx = Math.min(Math.max(Math.round(xv), 0), labels.length - 1);
      xv = labels[idx];
    }
    return { x: xv, y: chart.scales.y.getValueForPixel(py), axis: "y" };
  }

  var numFmt = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 3 });
  function fmtNum(v) {
    return v === null || v === undefined || isNaN(v) ? "—" : numFmt.format(v);
  }

  function color(i) {
    return PALETTE[((i % PALETTE.length) + PALETTE.length) % PALETTE.length];
  }

  /** 系列の色: 利用者の指定(s.color)があればそれ、なければ自動の色 */
  function seriesColor(s) {
    return s.color || color(s.colorIndex);
  }

  function alpha(hex, a) {
    var n = parseInt(hex.slice(1), 16);
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")";
  }

  /** 隣接点の間隔の中央値 × factor を超える区間で線を切る */
  function gapThreshold(res, factor) {
    if (!factor || factor <= 0) return true;
    var xs = new Set();
    res.series.forEach(function (s) {
      s.data.forEach(function (p) { if (p.y !== null && p.y !== undefined) xs.add(p.x); });
    });
    var arr = Array.from(xs).sort(function (a, b) { return a - b; });
    if (arr.length < 3) return true;
    var diffs = [];
    for (var i = 1; i < arr.length; i++) diffs.push(arr[i] - arr[i - 1]);
    diffs.sort(function (a, b) { return a - b; });
    var median = diffs[Math.floor(diffs.length / 2)];
    return median > 0 ? median * factor : true;
  }

  var TIME_UNIT = { millisecond: "millisecond", second: "second", minute: "minute", hour: "hour", day: "day", week: "week", month: "month" };
  var CJS_KIND = { line: "line", area: "line", bar: "bar", stacked: "bar", scatter: "scatter" };
  function isBarType(t) { return t === "bar" || t === "stacked"; }
  function byDatasetIndex(a, b) { return a.datasetIndex - b.datasetIndex; }

  var OTHER_GRAY = "#949494";

  /** 円グラフ: 9 件以上は上位 7 件 + その他。各項目の色(指定があればそれ)も決める */
  function pieData(res, colors) {
    var s = res.series[0];
    var items = res.labels.map(function (l, i) { return { label: l, value: s.data[i] || 0, i: i }; })
      .filter(function (it) { return it.value > 0; });
    var notes = [];
    if (res.labels.length !== items.length) notes.push("0 以下・空の値は円グラフから除外しています。");
    if (items.length > PALETTE.length) {
      items.sort(function (a, b) { return b.value - a.value; });
      var head = items.slice(0, PALETTE.length - 1);
      var rest = items.slice(PALETTE.length - 1).reduce(function (a, b) { return a + b.value; }, 0);
      head.push({ label: "その他", value: rest, i: -1 });
      notes.push("項目が多いため、上位 " + (PALETTE.length - 1) + " 件以外を「その他」にまとめました。");
      items = head;
    }
    colors = colors || {};
    items.forEach(function (it, k) {
      it.key = window.VizTransform.colorKey("p", res.xName, it.label);
      it.auto = it.i === -1 ? OTHER_GRAY : color(k);
      it.color = colors[it.key] || it.auto;
    });
    return { items: items, notes: notes };
  }

  function labelsOf(o) {
    var l = o.labels || {};
    return {
      title: (l.title || "").trim(),
      subtitle: (l.subtitle || "").trim(),
      xTitle: (l.xTitle || "").trim(),
      yTitle: (l.yTitle || "").trim(),
      y2Title: (l.y2Title || "").trim(),
      note: (l.note || "").trim(),
      source: (l.source || "").trim(),
    };
  }

  /** 軸名の自動値(入力欄が空のときに使い、placeholder にも表示する) */
  function autoAxisTitles(res, o) {
    function yName(id) {
      var onAxis = res.series.filter(function (s) { return s.axis === id; });
      var names = Array.from(new Set(onAxis.map(function (s) { return s.yName; })));
      var title = names.length === 1 ? (names[0] === null ? "件数" : names[0]) : "";
      var agg = onAxis.length ? onAxis[0].agg : null; // 集計は軸ごとに共通
      if (title && agg && agg !== "none" && agg !== "count") title += "(" + window.VizTransform.AGG_LABEL[agg] + ")";
      return title;
    }
    return {
      x: res.xName + (res.xType === "datetime" ? "(" + D.TZ_LABEL[o.display.tz] + ")" : ""),
      y: yName("y"),
      y2: yName("y2"),
    };
  }

  /** タイトル・説明・注記・出典(グラフの種類によらず共通) */
  function textPlugins(lb) {
    var footer = [];
    if (lb.note) footer.push("注: " + lb.note);
    if (lb.source) footer.push("出典: " + lb.source);
    return {
      title: {
        display: !!lb.title, text: lb.title, color: TEXT,
        font: { size: 16, weight: "bold" }, padding: { top: 4, bottom: lb.subtitle ? 4 : 12 },
      },
      subtitle: {
        display: !!lb.subtitle, text: lb.subtitle.split(/\r?\n/), color: MUTED,
        font: { size: 13 }, padding: { bottom: 12 },
      },
      vizFooter: { texts: footer },
    };
  }

  /**
   * Chart.js の設定を組み立てる(画面描画と SVG 出力で共用)
   * @param {object} res  VizTransform.build の結果
   * @param {object} o    {chartType, chartTypeRight, labels, beginAtZero, showPoints, legend, gapFactor, display,
   *                       analysis: {quadrant, correlation, regression}}
   * @returns {{config: object, notes: string[], axisTitles: {x, y, y2}, items: {key, label, color, auto}[],
   *            analysis: object|null}}  analysis は VizAnalysis.analyze の結果(分析が OFF なら null)
   *   items は描いた項目(円グラフはスライス、ほかは系列)と色。画面で色を変える一覧に使う
   */
  function buildConfig(res, o) {
    var notes = [];
    var lb = labelsOf(o);
    var auto = autoAxisTitles(res, o);
    var leftType = o.chartType;
    var config;

    if (leftType === "histogram" && res.histogram) return histogramConfig(res, o, lb);

    if (leftType === "pie") {
      var pd = pieData(res, o.colors);
      notes = pd.notes;
      config = {
        type: "doughnut",
        data: {
          labels: pd.items.map(function (it) { return it.label; }),
          datasets: [{
            label: res.series[0].label,
            data: pd.items.map(function (it) { return it.value; }),
            backgroundColor: pd.items.map(function (it) { return it.color; }),
            borderColor: "#ffffff",
            borderWidth: 2,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 300 },
          cutout: "55%",
          plugins: Object.assign(textPlugins(lb), {
            legend: { display: o.legend !== "none", position: o.legend === "none" ? "right" : o.legend, labels: { boxWidth: 14, boxHeight: 14 } },
            tooltip: {
              callbacks: {
                label: function (ctx) {
                  var total = ctx.dataset.data.reduce(function (a, b) { return a + b; }, 0);
                  return ctx.label + ": " + fmtNum(ctx.parsed) + "(" + (total ? (ctx.parsed / total * 100).toFixed(1) : 0) + "%)";
                },
              },
            },
          }),
        },
        plugins: [bgPlugin, footerPlugin],
      };
      var pieItems = pd.items.map(function (it) { return { key: it.key, label: it.label, color: it.color, auto: it.auto }; });
      return { config: config, notes: notes, axisTitles: auto, items: pieItems };
    }

    var isTime = res.xKind === "time";
    var isLinear = res.xKind === "linear";
    var isCat = !isTime && !isLinear;
    var isScatter = leftType === "scatter";
    var rightType = !isScatter && o.chartTypeRight ? o.chartTypeRight : leftType;
    var hasRight = res.series.some(function (s) { return s.axis === "y2"; });
    function typeOf(axis) { return axis === "y2" ? rightType : leftType; }

    var used = res.series.map(function (s) { return typeOf(s.axis); });
    var anyBar = used.some(isBarType);
    var anyLine = used.some(function (t) { return t === "line" || t === "area"; });
    var anyStacked = used.indexOf("stacked") >= 0;
    var cjsType = isScatter ? "scatter" : anyBar ? "bar" : "line";
    var spanGaps = anyLine && !isCat ? gapThreshold(res, o.gapFactor) : false;
    var many = res.pointCount > 5000;

    var datasets = res.series.map(function (s, i) {
      var t = typeOf(s.axis);
      var kind = CJS_KIND[t];
      var c = seriesColor(s);
      var ds = {
        type: kind,
        label: s.label,
        data: s.data,
        yAxisID: s.axis,
        borderColor: c,
        backgroundColor: c,
      };
      if (kind === "line") {
        Object.assign(ds, {
          order: 0, // 線を棒の上に描く
          borderWidth: 2,
          tension: 0,
          pointRadius: o.showPoints ? 3 : 0,
          pointHoverRadius: 5,
          pointHitRadius: 6,
          pointBackgroundColor: c,
          pointBorderColor: "#ffffff",
          pointBorderWidth: o.showPoints ? 1 : 0,
          spanGaps: spanGaps,
          fill: t === "area" ? "origin" : false,
          backgroundColor: t === "area" ? alpha(c, 0.14) : c,
        });
      } else if (kind === "bar") {
        var stk = t === "stacked";
        Object.assign(ds, {
          order: 1,
          borderWidth: stk ? { top: 2 } : 0,
          borderColor: stk ? "#ffffff" : c,
          borderRadius: stk ? 0 : 4,
          borderSkipped: "start",
          maxBarThickness: 56,
          categoryPercentage: 0.8,
          barPercentage: 0.9,
        });
        // 積み上げる系列は軸ごとに 1 つの山、積み上げない棒は 1 本ずつ横に並べる
        if (anyStacked) ds.stack = stk ? "stack-" + s.axis : "solo-" + i;
      } else {
        Object.assign(ds, { pointRadius: 4, pointHoverRadius: 6, borderColor: "#ffffff", borderWidth: 1 });
        if (res.size) applyPointSize(ds, s, res.size, c);
      }
      if (!isCat) ds.parsing = false;
      return ds;
    });

    var dateOpt = { tz: o.display.tz, calendar: o.display.calendar, fyStart: o.display.fyStart, gran: res.xGran };
    var x;
    if (isTime) {
      // 期間が短い(時刻目盛になる)ときだけ日付の境目を太字の目盛で示す。
      // 日単位以上の目盛で有効にすると、長い月ラベルが隣の目盛と重なるため。
      var xmin = Infinity, xmax = -Infinity;
      res.series.forEach(function (s) {
        if (s.data.length) {
          xmin = Math.min(xmin, s.data[0].x);
          xmax = Math.max(xmax, s.data[s.data.length - 1].x);
        }
      });
      var shortSpan = xmax - xmin <= 4 * 864e5;
      x = {
        type: "time",
        adapters: { date: dateOpt },
        time: { minUnit: TIME_UNIT[res.xGran] || "millisecond", tooltipFormat: "tooltip" },
        offset: anyBar,
        ticks: {
          source: "auto",
          maxRotation: 0,
          autoSkip: true,
          autoSkipPadding: 24,
          major: { enabled: shortSpan },
          font: function (ctx) { return ctx.tick && ctx.tick.major ? { weight: "bold" } : undefined; },
        },
      };
    } else if (isLinear) {
      x = { type: "linear", ticks: { callback: function (v) { return fmtNum(v); } } };
    } else {
      x = { type: "category", ticks: { maxRotation: 45, autoSkip: true } };
    }
    x.grid = { color: GRID, drawTicks: true };
    x.border = { color: AXIS };
    x.title = { display: true, text: lb.xTitle || auto.x, color: MUTED };
    x.stacked = anyStacked;

    function yAxis(id) {
      var t = typeOf(id);
      var title = (id === "y2" ? lb.y2Title : lb.yTitle) || auto[id];
      return {
        type: "linear",
        position: id === "y2" ? "right" : "left",
        // 棒の高さで比べるため、棒の軸は常に 0 から
        beginAtZero: !!o.beginAtZero || isBarType(t),
        stacked: t === "stacked",
        grid: { color: GRID, drawOnChartArea: id === "y" },
        border: { display: false },
        ticks: { callback: function (v) { return fmtNum(v); } },
        title: { display: !!title, text: title, color: MUTED },
      };
    }
    var scales = { x: x, y: yAxis("y") };
    if (hasRight) scales.y2 = yAxis("y2");

    var an = analysisOptions(res, o, isTime ? dateOpt : null);
    if (an) notes = notes.concat(an.result.notes);

    var interaction = res.sharedX
      ? { mode: "index", intersect: false }
      : { mode: "nearest", axis: "x", intersect: false };
    if (isScatter) interaction = { mode: "nearest", intersect: true };

    config = {
      type: cjsType,
      data: isCat ? { labels: res.labels, datasets: datasets } : { datasets: datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: many ? false : { duration: 300 },
        normalized: true,
        interaction: interaction,
        scales: scales,
        plugins: Object.assign(textPlugins(lb), {
          legend: {
            display: o.legend !== "none" && datasets.length > 1,
            position: o.legend === "none" ? "top" : o.legend,
            // 描画順(order)ではなく系列の順に並べる
            labels: { boxWidth: 14, boxHeight: 14, usePointStyle: false, sort: byDatasetIndex },
          },
          tooltip: {
            itemSort: byDatasetIndex,
            callbacks: {
              label: function (ctx) {
                var v = ctx.parsed.y;
                var text = ctx.dataset.label + ": " + fmtNum(v);
                return res.size ? [text, res.size.name + ": " + fmtNum(ctx.raw.size)] : text;
              },
            },
          },
          vizAnalysis: an ? an.plugin : false,
          vizNotes: { items: (o.annotations || []).map(function (n) {
            return Object.assign({}, n, { axis: n.axis === "y2" && hasRight ? "y2" : "y" });
          }) },
          decimation: {
            enabled: anyLine && !isCat && res.pointCount > 4000,
            algorithm: "min-max",
          },
          zoom: zoomOptions(o.onViewChange),
        }),
      },
      // コメントを分析の線より上に描くため、vizNotes を後に置く
      plugins: an ? [bgPlugin, footerPlugin, analysisPlugin, notesPlugin] : [bgPlugin, footerPlugin, notesPlugin],
    };
    if (res.size) {
      // 凡例の色見本は先頭の点の色になるので、系列の色にそろえる
      config.options.plugins.legend.labels.generateLabels = function (chart) {
        return Chart.defaults.plugins.legend.labels.generateLabels(chart).map(function (it) {
          it.fillStyle = it.strokeStyle = seriesColor(res.series[it.datasetIndex]);
          return it;
        });
      };
      if (o.legend !== "none") {
        config.plugins.push(sizeLegendPlugin);
        config.options.plugins.vizSizeLegend = { name: res.size.name, max: res.size.max };
      }
    }
    if (hasRight) notes.push("右軸を使用しています。左右で目盛が異なるため、線の交差や高さの比較には意味がない点に注意してください。");
    var items = res.series.map(function (s) {
      return { key: s.colorKey, label: s.label, color: seriesColor(s), auto: color(s.colorIndex) };
    });
    return { config: config, notes: notes, axisTitles: auto, items: items, analysis: an ? an.result : null };
  }

  /** 階級の表示「10 以上 20 未満」 */
  function binText(b) {
    return fmtNum(b.lo) + " 以上 " + fmtNum(b.hi) + " 未満";
  }

  /** ズーム(グラフの種類によらず共通)。onViewChange は表示範囲が変わったときに呼ぶ(省略可) */
  function zoomOptions(onViewChange) {
    function changed() { if (onViewChange) onViewChange(); }
    return {
      pan: { enabled: true, mode: "x", onPan: changed },
      zoom: {
        onZoom: changed,
        wheel: { enabled: true, modifierKey: "ctrl" },
        pinch: { enabled: true },
        drag: { enabled: true, modifierKey: "shift", backgroundColor: "rgba(52,96,251,0.12)", borderColor: "#3460fb", borderWidth: 1 },
        mode: "x",
      },
      limits: { x: { min: "original", max: "original" } },
    };
  }

  /**
   * ヒストグラム: 数値の X 軸に、階級幅ぴったりの棒を隙間なく並べる。
   * グループは重ねて描き(grouped: false)、累積相対度数は右軸の折れ線。
   * o.histogram = {mean, median} で平均・中央値の縦線(プラグイン vizAnalysis)
   */
  function histogramConfig(res, o, lb) {
    var h = res.histogram;
    var ho = o.histogram || {};
    var percent = h.yMode === "percent";
    var G = h.groups.length;
    var overlay = G > 1;
    var bins = h.bins;
    var auto = { x: res.xName, y: percent ? "相対度数(%)" : "度数", y2: h.cumulative ? "累積相対度数(%)" : "" };
    var many = res.pointCount > 5000;

    var datasets = res.series.map(function (s) {
      var c = seriesColor(s);
      if (s.role === "cumulative") {
        // 1 グループなら棒と同じ色では見えないので濃い灰色
        if (!overlay) c = TEXT;
        return {
          type: "line", label: s.label, data: s.data, yAxisID: "y2", parsing: false, order: 0,
          borderColor: c, backgroundColor: c, borderWidth: 2, tension: 0, fill: false,
          pointRadius: bins.length > 60 ? 0 : 3, pointHoverRadius: 5, pointHitRadius: 6,
          pointBackgroundColor: c, pointBorderColor: "#ffffff", pointBorderWidth: 1,
        };
      }
      return {
        type: "bar", label: s.label, data: s.data, yAxisID: "y", parsing: false, order: 1,
        backgroundColor: overlay ? alpha(c, 0.3) : c,
        borderColor: overlay ? c : "#ffffff",
        borderWidth: overlay ? 1.5 : (bins.length > 80 ? 0 : 1),
        borderRadius: 0,
        borderSkipped: false,
        barPercentage: 1,
        categoryPercentage: 1,
        grouped: false,
      };
    });

    var last = bins[bins.length - 1];
    var x = {
      type: "linear",
      min: h.start,
      max: last.hi,
      offset: false,
      grid: { color: GRID, drawTicks: true },
      border: { color: AXIS },
      title: { display: true, text: lb.xTitle || auto.x, color: MUTED },
      ticks: { callback: function (v) { return fmtNum(v); }, maxRotation: 0, autoSkip: true },
    };
    if (h.discrete) {
      // 整数のデータ: 目盛は棒の中心(整数)。多ければ自動の目盛(整数の値になる)
      if (bins.length <= 30) x.afterBuildTicks = function (axis) { axis.ticks = bins.map(function (b) { return { value: b.mid }; }); };
      else x.ticks.includeBounds = false;
    } else if (bins.length <= 20) {
      // 階級が少なければ目盛を階級の境界にそろえる
      x.ticks.stepSize = h.width;
    } else {
      x.ticks.includeBounds = false; // 端の半端な値(始点・終点)を目盛にしない
    }
    var pct = function (v) { return fmtNum(v) + (percent ? "%" : ""); };
    var scales = {
      x: x,
      y: {
        type: "linear", position: "left", beginAtZero: true, grace: "8%",
        grid: { color: GRID }, border: { display: false },
        ticks: { callback: pct },
        title: { display: true, text: lb.yTitle || auto.y, color: MUTED },
      },
    };
    if (h.cumulative) {
      scales.y2 = {
        type: "linear", position: "right", min: 0, max: 100,
        grid: { drawOnChartArea: false }, border: { display: false },
        ticks: { callback: function (v) { return fmtNum(v) + "%"; } },
        title: { display: true, text: lb.y2Title || auto.y2, color: MUTED },
      };
    }

    // 平均・中央値の縦線(グループごと。1 グループなら濃い灰色)
    var vlines = [];
    h.groups.forEach(function (g, gi) {
      var c = overlay ? seriesColor(res.series[gi]) : TEXT;
      var p = overlay ? g.label + " " : "";
      if (ho.mean && g.stats.mean !== null) vlines.push({ index: gi, x: g.stats.mean, color: c, dash: [8, 4], label: p + "平均 " + fmtNum(g.stats.mean) });
      if (ho.median && g.stats.median !== null) vlines.push({ index: gi, x: g.stats.median, color: c, dash: [2, 3], label: p + "中央値 " + fmtNum(g.stats.median) });
    });

    var config = {
      type: "bar",
      data: { datasets: datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: many ? false : { duration: 300 },
        normalized: true,
        interaction: { mode: "x", intersect: false },
        scales: scales,
        plugins: Object.assign(textPlugins(lb), {
          legend: {
            display: o.legend !== "none" && datasets.length > 1,
            position: o.legend === "none" ? "top" : o.legend,
            labels: { boxWidth: 14, boxHeight: 14, usePointStyle: false, sort: byDatasetIndex },
          },
          tooltip: {
            itemSort: byDatasetIndex,
            callbacks: {
              title: function (items) {
                var it = items[0];
                if (!it) return "";
                var s = res.series[it.datasetIndex];
                if (s.role === "cumulative") return it.dataIndex ? fmtNum(s.data[it.dataIndex].x) + " 未満" : "";
                return h.discrete ? fmtNum(bins[it.dataIndex].mid) : binText(bins[it.dataIndex]);
              },
              label: function (it) {
                var s = res.series[it.datasetIndex];
                var g = h.groups[it.datasetIndex % G];
                if (s.role === "cumulative") return s.label + ": " + fmtNum(it.parsed.y) + "%";
                var c = g.counts[it.dataIndex];
                return s.label + ": " + c.toLocaleString("ja-JP") + " 件(" + fmtNum(g.total ? (c / g.total) * 100 : 0) + "%)";
              },
            },
          },
          vizAnalysis: vlines.length ? { vlines: vlines } : false,
          vizNotes: { items: (o.annotations || []).map(function (n) {
            return Object.assign({}, n, { axis: n.axis === "y2" && h.cumulative ? "y2" : "y" });
          }) },
          zoom: zoomOptions(o.onViewChange),
        }),
      },
      plugins: [bgPlugin, footerPlugin, analysisPlugin, notesPlugin],
    };
    var items = res.series.filter(function (s) { return s.role !== "cumulative"; }).map(function (s) {
      return { key: s.colorKey, label: s.label, color: seriesColor(s), auto: color(s.colorIndex) };
    });
    return { config: config, notes: [], axisTitles: auto, items: items, analysis: null };
  }

  /**
   * 分析(o.analysis = {quadrant, correlation, regression})の計算結果と、プラグイン vizAnalysis の設定。
   * どれも OFF、または描くものがなければ null
   */
  function analysisOptions(res, o, dateOpt) {
    var a = o.analysis;
    if (!a || !(a.quadrant || a.correlation || a.regression) || !window.VizAnalysis) return null;
    var result = window.VizAnalysis.analyze(res, {
      quadrant: a.quadrant, correlation: a.correlation, regression: a.regression,
      chartType: o.chartType, chartTypeRight: o.chartTypeRight,
    });
    if (!result.any) return result.notes.length ? { result: result, plugin: false } : null;
    function fmtX(v) {
      if (!dateOpt) return fmtNum(v);
      var coarse = ["day", "week", "month", "quarter", "fquarter", "fiscal", "year"].indexOf(res.xGran) >= 0;
      return D.format(Math.round(v), coarse ? "day" : "minute", dateOpt);
    }
    var trends = [], corr = [];
    res.series.forEach(function (s, i) {
      var r = result.series[i];
      if (r.fit) trends.push({ index: i, axis: s.axis, fit: r.fit, color: seriesColor(s) });
      if (a.correlation && o.chartType === "scatter") corr.push({ index: i, label: s.label, r: r.r, color: seriesColor(s) });
    });
    var q = result.quadrant;
    return {
      result: result,
      plugin: {
        quadrant: q ? { mx: q.mx, my: q.my, xLabel: fmtX(q.mx), yLabel: fmtNum(q.my) } : null,
        trends: trends,
        corr: corr,
      },
    };
  }

  /**
   * @param {HTMLCanvasElement} canvas
   * @returns {{chart: Chart, notes: string[], axisTitles: {x, y, y2}}}
   */
  function render(canvas, res, o) {
    var b = buildConfig(res, o);
    return { chart: new Chart(canvas, b.config), notes: b.notes, axisTitles: b.axisTitles, items: b.items, analysis: b.analysis || null };
  }

  /* ---------- SVG 出力 ---------- */

  /** Path2D の代わりに描画命令を記録し、stroke(path) / fill(path) で canvas2svg 上に再生する */
  function RecordingPath() { this.cmds = []; }
  ["moveTo", "lineTo", "bezierCurveTo", "quadraticCurveTo", "arc", "arcTo", "ellipse", "rect", "closePath"].forEach(function (m) {
    RecordingPath.prototype[m] = function () { this.cmds.push([m, Array.prototype.slice.call(arguments)]); };
  });
  RecordingPath.prototype.addPath = function (p) { if (p && p.cmds) this.cmds = this.cmds.concat(p.cmds); };

  /** canvas2svg が持たない Canvas API を補う(Chart.js 4 が呼ぶもの) */
  function shimSvgContext(c) {
    // 破線は canvas2svg が扱わないので、stroke の後に stroke-dasharray を付ける。save / restore にも従わせる
    var dash = [];
    var dashStack = [];
    c.setLineDash = function (d) { dash = (d || []).slice(); };
    c.getLineDash = function () { return dash; };
    var save = c.save, restore = c.restore;
    c.save = function () { dashStack.push(dash); return save.call(this); };
    c.restore = function () { if (dashStack.length) dash = dashStack.pop(); return restore.call(this); };
    c.resetTransform = function () {};
    c.ellipse = function (x, y, rx, ry, rot, a0, a1, ccw) { this.arc(x, y, Math.max(rx, ry), a0, a1, ccw); };

    // canvas2svg 1.0.x の clip() はパスの d 属性を書き出さずに clipPath へ移すため、
    // 空のクリップになり目盛やデータが消える。先に d を確定させる(同梱版の内部 API に依存)。
    var clip = c.clip;
    c.clip = function () {
      if (this.__currentElement && this.__currentElement.nodeName === "path") this.__applyCurrentDefaultPath();
      return clip.call(this);
    };

    // stroke(path) / fill(path) / clip(path): 記録した命令を現在のパスとして再生してから実行する
    ["stroke", "fill", "clip"].forEach(function (m) {
      var orig = c[m];
      c[m] = function (path) {
        if (path instanceof RecordingPath) {
          var self = this;
          self.beginPath();
          path.cmds.forEach(function (cmd) { self[cmd[0]].apply(self, cmd[1]); });
        }
        var ret = orig.call(this);
        var el = this.__currentElement;
        if (m === "stroke" && dash.length && el && el.setAttribute) el.setAttribute("stroke-dasharray", dash.join(" "));
        return ret;
      };
    });
  }

  /**
   * 画面と同じ設定で SVG を作る。文字は <text> として残る。
   * @param {object} opt {width, height, xRange: {min, max}|null}
   * @returns {string} SVG 文字列
   */
  function exportSVG(res, o, opt) {
    if (typeof window.C2S !== "function") throw new Error("SVG 出力用のライブラリ(canvas2svg)を読み込めませんでした。");
    var w = Math.max(1, Math.round(opt.width)), h = Math.max(1, Math.round(opt.height));
    var b = buildConfig(res, o);
    var cfg = b.config;
    var svgCtx = new window.C2S(w, h);
    shimSvgContext(svgCtx);
    // Chart.js にはキャンバスとして渡す(BasicPlatform は getContext しか使わない)
    var fakeCanvas = { width: w, height: h, style: {}, getContext: function () { return svgCtx; } };
    svgCtx.canvas = fakeCanvas;

    cfg.platform = Chart.BasicPlatform;
    cfg.options.responsive = false;
    cfg.options.animation = false;
    cfg.options.devicePixelRatio = 1;
    cfg.options.events = [];
    cfg.options.plugins.zoom = false;
    cfg.options.plugins.tooltip = { enabled: false };
    if (opt.xRange && cfg.options.scales && cfg.options.scales.x) {
      cfg.options.scales.x.min = opt.xRange.min;
      cfg.options.scales.x.max = opt.xRange.max;
    }
    // 折れ線は Path2D で描かれるため、描画の間だけ記録用の Path2D に差し替える(処理は同期的に終わる)
    var origPath2D = window.Path2D;
    window.Path2D = RecordingPath;
    var chart;
    try {
      chart = new Chart(fakeCanvas, cfg);
      svgCtx.getSvg().setAttribute("viewBox", "0 0 " + w + " " + h);
      return svgCtx.getSerializedSvg(true);
    } finally {
      window.Path2D = origPath2D;
      if (chart) chart.destroy();
    }
  }

  window.VizChart = {
    render: render, buildConfig: buildConfig, binText: binText, exportSVG: exportSVG, autoAxisTitles: autoAxisTitles,
    noteAt: noteAt, valueAt: valueAt,
    wrapText: wrapText, PALETTE: PALETTE, PALETTE_NAMES: PALETTE_NAMES, color: color, seriesColor: seriesColor, fmtNum: fmtNum,
  };
})();
