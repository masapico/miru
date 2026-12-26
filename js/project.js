/*
 * project.js — スナップショット(.miru.json)の形式・検査・データの同梱(DOM 非依存)
 *
 * ブラウザでは window.VizProject、Node では module.exports。
 *
 * スナップショットは、読み込みの設定・列の型と書式・グラフの設定と、元のデータファイル(任意)を 1 つの JSON にしたもの。
 * データは元のファイルのバイト列を gzip で圧縮して base64 にする(ブラウザ標準の CompressionStream)。
 * 先頭のキーを "format" にして、データの JSON と先頭の数十バイトで見分けられるようにしている。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.VizProject = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var FORMAT = "miru-project";
  var VERSION = 1;
  var EXT = ".miru.json";
  var SNIFF_BYTES = 256;

  var CHART_TYPES = ["line", "area", "bar", "stacked", "scatter", "histogram", "pie"];
  var RIGHT_TYPES = ["line", "area", "bar", "stacked"];
  var AGGS = ["none", "sum", "avg", "max", "min", "count"];
  var COL_TYPES = ["datetime", "number", "category", "text", "empty"];
  var BIN_RULES = ["auto", "sturges", "scott", "fd", "count", "width"];
  var LABEL_KEYS = ["title", "subtitle", "xTitle", "yTitle", "y2Title", "note", "source"];

  /* ---------- 判別 ---------- */

  /** スナップショットか。名前が .miru.json で終わるか、先頭が {"format": "miru-project" で始まる */
  function isProject(buf, name) {
    if (name && String(name).toLowerCase().slice(-EXT.length) === EXT) return true;
    if (!buf) return false;
    var u8 = new Uint8Array(buf, 0, Math.min(SNIFF_BYTES, buf.byteLength));
    var head = "";
    for (var i = 0; i < u8.length; i++) head += String.fromCharCode(u8[i]);
    return /^(\xEF\xBB\xBF)?\s*\{\s*"format"\s*:\s*"miru-project"/.test(head);
  }

  /* ---------- 書き出し・読み込み ---------- */

  /** スナップショットの文字列にする。format・version を先頭に置く */
  function serialize(p) {
    var out = { format: FORMAT, version: VERSION };
    Object.keys(p).forEach(function (k) { if (k !== "format" && k !== "version") out[k] = p[k]; });
    return JSON.stringify(out, null, 1);
  }

  function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
  function str(v, d) { return typeof v === "string" ? v : d; }
  function strOrNull(v) { return typeof v === "string" && v !== "" ? v : null; }
  function num(v, d) { return typeof v === "number" && isFinite(v) ? v : d; }
  function bool(v, d) { return typeof v === "boolean" ? v : d; }
  function intOrNull(v) { return typeof v === "number" && isFinite(v) && v >= 1 ? Math.floor(v) : null; }
  function oneOf(v, list, d) { return list.indexOf(v) >= 0 ? v : d; }

  /**
   * スナップショットの文字列を読み、欠けた値を既定値で補う。
   * @returns {{project: object, warnings: string[]}}  形式が違うときは Error を投げる
   */
  function parse(text) {
    var p;
    try {
      p = JSON.parse(String(text).replace(/^﻿/, ""));
    } catch (err) {
      throw new Error("スナップショットを JSON として読めません(" + (err && err.message || err) + ")");
    }
    if (!isObj(p) || p.format !== FORMAT) throw new Error("Miru のスナップショットではありません");
    if (typeof p.version !== "number" || p.version < 1) throw new Error("スナップショットの版が分かりません");
    if (p.version > VERSION) {
      throw new Error("新しい版の Miru で保存されたスナップショットです(ファイルの版 " + p.version + "、対応している版 " + VERSION + ")");
    }
    var warnings = [];
    return { project: normalize(p, warnings), warnings: warnings };
  }

  function normalize(p, warnings) {
    var src = isObj(p.source) ? p.source : {};
    var source = {
      name: str(src.name, ""),
      size: num(src.size, null),
      sha256: strOrNull(src.sha256),
      columns: Array.isArray(src.columns) ? src.columns.map(String) : [],
    };

    var data = null;
    if (isObj(p.data)) {
      if (typeof p.data.bytes !== "string" || ["gzip+base64", "base64"].indexOf(p.data.encoding) < 0) {
        warnings.push("同梱のデータの形式が分からないため、データは使いません。");
      } else data = { encoding: p.data.encoding, bytes: p.data.bytes };
    }

    var l = isObj(p.load) ? p.load : {};
    var load = {
      format: str(l.format, "auto"),
      encoding: str(l.encoding, "auto"),
      sheetName: strOrNull(l.sheetName),
      sheet: typeof l.sheet === "number" && l.sheet >= 0 ? Math.floor(l.sheet) : null,
      header: l.header === "no" ? "no" : "yes",
      headerRow: intOrNull(l.headerRow),
      dataRow: intOrNull(l.dataRow),
      colNames: Array.isArray(l.colNames) ? l.colNames.map(function (n) { return typeof n === "string" && n !== "" ? n : null; }) : [],
      tz: oneOf(l.tz, ["JST", "UTC", "local"], "JST"),
      fyStart: num(l.fyStart, 4) >= 1 && num(l.fyStart, 4) <= 12 ? Math.floor(num(l.fyStart, 4)) : 4,
    };

    var columns = (Array.isArray(p.columns) ? p.columns : []).filter(isObj).map(function (c) {
      return {
        index: num(c.index, -1),
        source: str(c.source, ""),
        name: str(c.name, ""),
        type: oneOf(c.type, COL_TYPES, null),
        dtFormat: strOrNull(c.dtFormat),
      };
    }).filter(function (c) { return c.index >= 0 && c.type; });

    var c = isObj(p.chart) ? p.chart : {};
    var h = isObj(c.histogram) ? c.histogram : {};
    var range = isObj(c.range) ? c.range : {};
    var labels = isObj(c.labels) ? c.labels : {};
    var an = isObj(c.analysis) ? c.analysis : {};
    var disp = isObj(c.display) ? c.display : {};
    var chart = {
      chartType: oneOf(c.chartType, CHART_TYPES, "line"),
      chartTypeRight: oneOf(c.chartTypeRight, RIGHT_TYPES, "line"),
      x: strOrNull(c.x),
      ys: (Array.isArray(c.ys) ? c.ys : []).filter(function (y) { return isObj(y) && typeof y.name === "string"; })
        .map(function (y) { return { name: y.name, right: !!y.right }; }),
      agg: oneOf(c.agg, AGGS, "none"),
      aggRight: oneOf(c.aggRight, AGGS, "none"),
      bucket: str(c.bucket, "raw"),
      split: strOrNull(c.split),
      size: strOrNull(c.size),
      range: { from: num(range.from, null), to: num(range.to, null) },
      filters: (Array.isArray(c.filters) ? c.filters : []).filter(function (f) {
        return isObj(f) && typeof f.col === "string" && (f.kind === "values" || f.kind === "range");
      }).map(function (f) {
        return {
          col: f.col,
          kind: f.kind,
          values: Array.isArray(f.values) ? f.values.map(String) : null,
          min: num(f.min, null),
          max: num(f.max, null),
        };
      }),
      histogram: {
        rule: oneOf(h.rule, BIN_RULES, "auto"),
        value: num(h.value, null),
        yMode: h.yMode === "percent" ? "percent" : "count",
        start: num(h.start, null),
        cumulative: bool(h.cumulative, false),
        mean: bool(h.mean, false),
        median: bool(h.median, false),
      },
      display: { tz: oneOf(disp.tz, ["JST", "UTC", "local"], "JST"), calendar: disp.calendar === "japanese" ? "japanese" : "gregorian" },
      labels: {},
      legend: oneOf(c.legend, ["top", "bottom", "right", "none"], "top"),
      beginAtZero: bool(c.beginAtZero, false),
      showPoints: bool(c.showPoints, false),
      gapFactor: num(c.gapFactor, 3),
      analysis: { quadrant: bool(an.quadrant, false), correlation: bool(an.correlation, false), regression: bool(an.regression, false) },
      colors: {},
      annotations: (Array.isArray(c.annotations) ? c.annotations : []).filter(function (n) {
        return isObj(n) && (typeof n.x === "number" || typeof n.x === "string") && typeof n.y === "number";
      }).map(function (n) {
        return { x: n.x, y: n.y, axis: n.axis === "y2" ? "y2" : "y", text: str(n.text, ""), dx: num(n.dx, 0), dy: num(n.dy, 0) };
      }),
      beforeHist: null,
    };
    LABEL_KEYS.forEach(function (k) { chart.labels[k] = str(labels[k], ""); });
    if (isObj(c.colors)) {
      Object.keys(c.colors).forEach(function (k) {
        if (/^#[0-9a-f]{6}$/i.test(c.colors[k])) chart.colors[k] = c.colors[k];
      });
    }
    if (isObj(c.beforeHist)) {
      var b = c.beforeHist;
      chart.beforeHist = {
        x: str(b.x, ""), agg: oneOf(b.agg, AGGS, "none"), aggRight: oneOf(b.aggRight, AGGS, "none"),
        bucket: str(b.bucket, "raw"), split: str(b.split, ""),
      };
    }

    return {
      format: FORMAT,
      version: VERSION,
      savedAt: str(p.savedAt, ""),
      source: source,
      data: data,
      load: load,
      columns: columns,
      chart: chart,
    };
  }

  /* ---------- データの同梱 ---------- */

  var B64_CHUNK = 3 * 8192; // 3 の倍数にすると、区切りごとに base64 にしてつなげられる

  function toBase64(u8) {
    var parts = [];
    for (var i = 0; i < u8.length; i += B64_CHUNK) {
      var sub = u8.subarray(i, i + B64_CHUNK);
      parts.push(btoa(String.fromCharCode.apply(null, sub)));
    }
    return parts.join("");
  }

  function fromBase64(s) {
    var bin = atob(s);
    var u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }

  function pipe(u8, stream) {
    var blob = new Blob([u8]);
    return new Response(blob.stream().pipeThrough(stream)).arrayBuffer();
  }

  /** 元のファイルのバイト列を同梱の形にする。gzip が使えない環境では base64 だけ */
  function encodeData(buf) {
    var u8 = new Uint8Array(buf);
    if (typeof CompressionStream === "undefined") return Promise.resolve({ encoding: "base64", bytes: toBase64(u8) });
    return pipe(u8, new CompressionStream("gzip")).then(function (gz) {
      return { encoding: "gzip+base64", bytes: toBase64(new Uint8Array(gz)) };
    });
  }

  /** 同梱のデータを元のバイト列(ArrayBuffer)に戻す */
  function decodeData(d) {
    return Promise.resolve().then(function () {
      var u8;
      try {
        u8 = fromBase64(d.bytes);
      } catch (err) {
        throw new Error("同梱のデータが壊れています(base64 として読めません)");
      }
      if (d.encoding === "base64") return u8.buffer;
      if (typeof DecompressionStream === "undefined") throw new Error("このブラウザは圧縮されたデータを展開できません");
      return pipe(u8, new DecompressionStream("gzip")).catch(function () {
        throw new Error("同梱のデータが壊れています(展開できません)");
      });
    });
  }

  /** SHA-256 の 16 進。使えない環境(安全でないコンテキストなど)では null */
  function sha256(buf) {
    var c = typeof crypto !== "undefined" ? crypto : null;
    if (!c || !c.subtle) return Promise.resolve(null);
    return c.subtle.digest("SHA-256", buf).then(function (h) {
      return Array.prototype.map.call(new Uint8Array(h), function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join("");
    }, function () { return null; });
  }

  /* ---------- データの照合 ---------- */

  function fmtSize(n) {
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(1) + " MB";
  }

  /**
   * 保存時のデータと、選ばれたデータを比べる
   * @param saved   project.source
   * @param actual  {name, size, sha256, columns}  columns は保存時と同じ読み込みの設定で読んだ元の列名(省略可)
   * @returns {{ok: boolean, same: boolean, diffs: string[]}}  same は内容(ハッシュ)が一致したことが分かったとき true。
   *   内容が同じならファイル名の違いは問わない
   */
  function compareSource(saved, actual) {
    var diffs = [];
    var same = !!(saved.sha256 && actual.sha256 && saved.sha256 === actual.sha256);
    if (saved.sha256 && actual.sha256 && !same) diffs.push("ファイルの内容が保存時と違います");
    else if (!same && saved.size != null && actual.size != null && saved.size !== actual.size) {
      diffs.push("ファイルの大きさが保存時と違います(保存時 " + fmtSize(saved.size) + "、選んだファイル " + fmtSize(actual.size) + ")");
    }
    if (!same && saved.name && actual.name && saved.name !== actual.name) {
      diffs.push("ファイル名が保存時と違います(保存時「" + saved.name + "」)");
    }
    if (actual.columns && saved.columns.length) {
      var have = new Set(actual.columns);
      var missing = saved.columns.filter(function (n) { return !have.has(n); });
      if (missing.length) diffs.push("保存時にあった列がありません: " + missing.map(function (n) { return "「" + n + "」"; }).join(""));
    }
    return { ok: !diffs.length, same: same, diffs: diffs };
  }

  return {
    FORMAT: FORMAT,
    VERSION: VERSION,
    EXT: EXT,
    isProject: isProject,
    serialize: serialize,
    parse: parse,
    encodeData: encodeData,
    decodeData: decodeData,
    sha256: sha256,
    compareSource: compareSource,
    fmtSize: fmtSize,
  };
});
