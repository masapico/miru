/*
 * workbook.js — Excel(.xlsx / .xlsm)のブックを開き、シートを解析前の行の配列にする
 *
 * 解析は SheetJS(グローバル XLSX)を使う。行の配列は VizParser.parseRows に渡して、
 * CSV と同じように列名の行・データの開始行を決める。
 * ブラウザでは window.VizWorkbook、Node では module.exports。
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.VizWorkbook = api;
})(typeof self !== "undefined" ? self : this, function (root) {
  "use strict";

  var DAY_MS = 86400000;
  // シリアル値 0 にあたる日(UTC のミリ秒)。1900 年基準は 1900-03-01 より前を 1 日ずらす(1900-02-29 があるとする Excel の仕様)
  var EPOCH_1900 = Date.UTC(1899, 11, 30);
  var EPOCH_1900_EARLY = Date.UTC(1899, 11, 31);
  var EPOCH_1904 = Date.UTC(1904, 0, 1);

  function getXLSX() {
    if (root && root.XLSX) return root.XLSX;
    if (typeof XLSX !== "undefined") return XLSX; // eslint-disable-line no-undef
    throw new Error("SheetJS(xlsx)が読み込まれていません");
  }

  function startsWith(buf, sig) {
    if (buf.byteLength < sig.length) return false;
    var b = new Uint8Array(buf, 0, sig.length);
    for (var i = 0; i < sig.length; i++) if (b[i] !== sig[i]) return false;
    return true;
  }

  var ZIP_SIG = [0x50, 0x4b, 0x03, 0x04];
  // 旧形式の .xls と、パスワードで保護された .xlsx はこの形式(OLE 複合ドキュメント)
  var OLE_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

  /**
   * Excel のファイルとして扱うか: 先頭が ZIP・OLE の署名、または拡張子が .xlsx / .xlsm。
   * 読めない形式(.xls など)もここでは true にして、open() で理由を伝える。
   * 拡張子が .xls でも中身がテキスト(タブ区切りなど)のものは false(テキストとして解析する)。
   */
  function isWorkbook(buf, fileName) {
    return /\.xls[xm]$/i.test(String(fileName || "")) || startsWith(buf, ZIP_SIG) || startsWith(buf, OLE_SIG);
  }

  /**
   * ブックを開く
   * @param {ArrayBuffer} buf
   * @returns {{book: object, sheets: Array<{name: string, hidden: boolean}>, first: number, date1904: boolean}}
   *   first は最初に表示されるシートの番号
   */
  function open(buf) {
    var X = getXLSX();
    if (startsWith(buf, OLE_SIG)) {
      throw new Error("旧形式の Excel ファイル(.xls)と、パスワードで保護されたブックは読み込めません。Excel で .xlsx 形式(保護なし)または CSV で保存し直してください。");
    }
    if (!startsWith(buf, ZIP_SIG)) throw new Error("Excel のブック(.xlsx / .xlsm)ではありません。");
    var book;
    try {
      book = X.read(new Uint8Array(buf), { type: "array", dense: true, cellNF: true, cellFormula: false, cellHTML: false, cellStyles: false });
    } catch (e) {
      throw new Error("Excel のブックとして読み込めませんでした(" + String(e && e.message || e) + ")。");
    }
    var wbSheets = (book.Workbook && book.Workbook.Sheets) || [];
    var sheets = book.SheetNames.map(function (name, i) {
      return { name: name, hidden: !!(wbSheets[i] && wbSheets[i].Hidden) };
    });
    if (!sheets.length) throw new Error("ブックにシートがありません");
    var first = 0;
    while (first < sheets.length && sheets[first].hidden) first++;
    if (first === sheets.length) first = 0;
    var props = book.Workbook && book.Workbook.WBProps;
    return { book: book, sheets: sheets, first: first, date1904: !!(props && props.date1904) };
  }

  /** 表示形式の記号から、日付・時刻のどちらを含むか、日付の細かさを調べる(引用符・[色] などは除く) */
  function formatParts(fmt) {
    var s = String(fmt || "").split(";")[0]
      .replace(/"[^"]*"/g, "")
      .replace(/\\./g, "")
      .replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, "");
    return {
      elapsed: /\[(h+|m+|s+)\]/i.test(s),
      date: /[ydeg]/i.test(s),
      day: /d/i.test(s),
      month: /m/i.test(s),
      time: /[hs]|AM\/PM|A\/P/i.test(s),
    };
  }

  function pad(n, w) {
    var s = String(n);
    while (s.length < (w || 2)) s = "0" + s;
    return s;
  }

  /**
   * 日付の表示形式のセルの値(シリアル値)を、タイムゾーンを持たない文字列にする。
   * 表示形式の細かさに合わせ、日がなければ "YYYY-MM"、年だけなら "YYYY" にする(月次・年次のデータと判定させるため)。
   * 経過時間([h]:mm など)と、範囲外の値は数値のまま返す。
   */
  function serialToText(v, fmt, date1904) {
    var parts = formatParts(fmt);
    if (parts.elapsed || !(v >= 0) || v > 2958465) return v; // 2958465 = 9999-12-31
    var sec = Math.round(v * 86400);
    var days = Math.floor(sec / 86400);
    sec -= days * 86400;
    var time = pad(Math.floor(sec / 3600)) + ":" + pad(Math.floor(sec / 60) % 60) + ":" + pad(sec % 60);
    if (!parts.date && parts.time) return time;
    var epoch = date1904 ? EPOCH_1904 : days < 61 ? EPOCH_1900_EARLY : EPOCH_1900;
    var d = new Date(epoch + days * DAY_MS);
    var year = pad(d.getUTCFullYear(), 4);
    if (!parts.time && !sec && !parts.day) return parts.month ? year + "-" + pad(d.getUTCMonth() + 1) : year;
    var date = year + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
    return parts.time || sec ? date + " " + time : date;
  }

  function cellValue(cell, date1904) {
    if (!cell) return null;
    switch (cell.t) {
      case "n":
        if (typeof cell.v !== "number") return null;
        return cell.z && getXLSX().SSF.is_date(cell.z) ? serialToText(cell.v, cell.z, date1904) : cell.v;
      case "s": case "str": return cell.v == null ? null : String(cell.v);
      case "b": return cell.v ? "TRUE" : "FALSE";
      default: return null; // エラー(e)・空(z)
    }
  }

  /**
   * シートを、解析前の行の配列にする(セルの値は文字列・数値・null)。
   * 日付の表示形式のセルは "YYYY-MM-DD" / "YYYY-MM-DD HH:mm:ss" / "HH:mm:ss" の文字列、
   * 数式は保存されている計算結果、エラーのセルは null。結合セルは左上のセルだけに値がある。
   * @param {{book: object, date1904: boolean}} opened open() の結果
   * @param {number} index シートの番号
   * @returns {Array<Array>}
   */
  function readSheet(opened, index) {
    var X = getXLSX();
    var name = opened.book.SheetNames[index];
    var ws = name != null && opened.book.Sheets[name];
    if (!ws || !ws["!ref"]) return [];
    var range = X.utils.decode_range(ws["!ref"]);
    var data = ws["!data"] || [];
    var rows = [];
    for (var r = range.s.r; r <= range.e.r; r++) {
      var src = data[r];
      var row = [];
      if (src) {
        for (var c = range.s.c; c <= range.e.c; c++) row.push(cellValue(src[c], opened.date1904));
        while (row.length && row[row.length - 1] == null) row.pop();
      }
      rows.push(row);
    }
    // 範囲が 1 行目からでないときは空行を足して、行番号を Excel の行番号と揃える
    var lead = [];
    for (var k = 0; k < range.s.r; k++) lead.push([]);
    return lead.length ? lead.concat(rows) : rows;
  }

  return {
    isWorkbook: isWorkbook,
    open: open,
    readSheet: readSheet,
    serialToText: serialToText,
  };
});
