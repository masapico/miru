/*
 * app.js — 画面の状態管理とイベント配線
 */
(function () {
  "use strict";
  var D = window.VizDate, P = window.VizParser, S = window.VizSchema, T = window.VizTransform, V = window.VizChart, H = window.VizHistogram, W = window.VizWorkbook, A = window.VizAnalysis, J = window.VizProject;

  var CHART_TYPES = [
    ["line", "折れ線"], ["area", "面"], ["bar", "棒"],
    ["stacked", "積み上げ棒"], ["scatter", "散布図"], ["histogram", "ヒストグラム"], ["pie", "円(ドーナツ)"],
  ];
  var BIN_RULES = [
    ["auto", "自動(推奨)"], ["sturges", "スタージェス"], ["scott", "スコット"],
    ["fd", "フリードマン=ダイアコニス"], ["count", "階級数を指定"], ["width", "階級幅を指定"],
  ];
  var RIGHT_TYPES = [["line", "折れ線"], ["area", "面"], ["bar", "棒"], ["stacked", "積み上げ棒"]];
  var LABEL_INPUTS = ["chart-title", "chart-subtitle", "x-title", "y-title", "y2-title", "chart-note", "chart-source"];
  var TYPE_OPTIONS = [["datetime", "日時"], ["number", "数値"], ["category", "カテゴリ"], ["text", "文字列"]];
  var MAX_Y = 8;
  var LOADING_MIN_BYTES = 1048576; // これ以上のファイルは、解析の前に「読み込み中」を表示する
  var LOADING_MIN_BYTES_BOOK = 131072; // Excel のブックは圧縮されていて展開が重いので、基準を下げる
  var HISTORY_MAX = 50; // 「元に戻す」で戻れる回数
  var RAW_HEAD_STEP = 20; // 「ファイルの先頭」の最小の表示行数と、1 回に増やす行数

  var state = {
    file: null,          // {name, size, buf, isBook, book}。book は開いた Excel のブック(VizWorkbook.open の結果)
    // headerRow / dataRow は 1 始まり(null は自動)。colNames は列番号順の、画面で付けた列名。sheet は Excel のシートの番号
    loadOpt: { format: "auto", encoding: "auto", sheet: null, header: "yes", headerRow: null, dataRow: null, colNames: [], tz: "JST", fyStart: 4 },
    table: null,
    rawShown: RAW_HEAD_STEP, // 「ファイルの先頭」に表示する行数
    defs: [],
    cols: {},
    mat: {},
    chart: null,
    lastRes: null,
    yChecked: new Set(),
    yRight: new Set(),
    annotations: [],     // グラフ上のコメント {id, x, y, axis, text, dx, dy}。x はデータの値(カテゴリ軸はラベル)
    noteSeq: 0,
    noteMode: false,
    colors: {},          // 利用者が指定した色 {colorKey: "#rrggbb"}(VizTransform.colorKey)。ファイルを読み直すと消える
    // 絞り込みの条件(すべて AND){id, col, kind: "values"|"range", values: string[]|null(すべて), min, max, query(値を探す)}
    filters: [],
    filterSeq: 0,
    prevType: "line",    // 直前のグラフの種類(ヒストグラムへの出入りを知るため)
    // ヒストグラムにする前の設定 {x, agg, aggRight, bucket, split, annotations}。ほかの種類に戻すときに戻す
    beforeHist: null,
    rangeCol: null,      // 期間の欄が対象にしている日時の列
    // 分布パネル {col}。開いていなければ null。設定は画面の欄(dist-*)にある
    dist: null,
    distChart: null,
    distRes: null,
    distCfg: null,
    // データなしのスナップショット(v1.5.0 以前の「設定だけ」){project, fileName, warnings}。次に選ばれたデータファイルに当てる
    pendingProject: null,
    // 読み込み中のデータに当てるスナップショット {project, warnings}(loadDataNow が受け取って消す)
    applying: null,
    good: false,         // 画面の設定が、いまの state.table に対応しているか(再解析で設定を引き継げるか)
    kept: null,          // 再解析の前の設定(captureKept)。解析に失敗しても、次に成功するまで持つ
    inferKey: "",        // 自動判定した列名と型。再解析で列が変わったかを見る
    autoAgg: false,      // 集計の「合計」を自動で選んだまま(利用者が選んでいない)
    // 元に戻す・やり直す。list は {key, by}(key は captureEntry の JSON、by は続けて入力している欄の id)
    history: { list: [], pos: -1, restoring: false },
    initialKey: null,    // 読み込んだ直後の設定(変えたかどうかを見る)
    savedWork: null,     // 読み込んだとき・スナップショットを保存したときの workKey(離脱の確認)
    zoomKey: null,       // いまの表示範囲を保ってよい設定(viewKey)
    askCarry: null,      // 直前のファイルの設定。同じ列のファイルなら引き継ぎを提案する
  };

  /* ---------- DOM ヘルパー ---------- */

  function $(id) { return document.getElementById(id); }

  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === "text") e.textContent = v;
        else if (k === "className") e.className = v;
        else if (k === "dataset") Object.assign(e.dataset, v);
        else if (k.indexOf("on") === 0) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v === true ? "" : v);
      }
    }
    (children || []).forEach(function (c) {
      if (c === null || c === undefined) return;
      e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return e;
  }

  var CHEVRON = '<svg class="dads-select__chevron" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17L3 8L4 7L12 15L20 7L21 8L12 17Z" fill="currentcolor"/></svg>';

  /** DADS セレクトボックス */
  function makeSelect(id, options, value, attrs) {
    var sel = el("select", Object.assign({ id: id, className: "dads-select__select", "data-size": "sm" }, attrs || {}));
    fillSelect(sel, options, value);
    var ctrl = el("span", { className: "dads-select__control" }, [sel]);
    ctrl.insertAdjacentHTML("beforeend", CHEVRON);
    return el("span", { className: "dads-select" }, [ctrl]);
  }

  function fillSelect(sel, options, value) {
    sel.textContent = "";
    options.forEach(function (o) {
      if (o.group) {
        var g = el("optgroup", { label: o.group });
        o.options.forEach(function (oo) { g.appendChild(el("option", { value: oo[0], text: oo[1] })); });
        sel.appendChild(g);
      } else {
        sel.appendChild(el("option", { value: o[0], text: o[1] }));
      }
    });
    if (value !== undefined && value !== null) sel.value = String(value);
    if (sel.selectedIndex < 0 && sel.options.length) sel.selectedIndex = 0;
  }

  /** index.html の data-select プレースホルダにセレクトを差し込む */
  function mountSelect(id, options, value, attrs) {
    var slot = document.querySelector('[data-select="' + id + '"]');
    slot.textContent = "";
    slot.appendChild(makeSelect(id, options, value, attrs));
    return $(id);
  }

  function makeCheckbox(label, attrs, size) {
    var input = el("input", Object.assign({ className: "dads-checkbox__input", type: "checkbox" }, attrs || {}));
    return el("label", { className: "dads-checkbox", "data-size": size || "sm" }, [
      el("span", { className: "dads-checkbox__checkbox" }, [input]),
      el("span", { className: "dads-checkbox__label", text: label }),
    ]);
  }

  function makeRadio(name, value, label, checked) {
    var input = el("input", { className: "dads-radio__input", type: "radio", name: name, value: value, checked: checked });
    return el("label", { className: "dads-radio", "data-size": "sm" }, [
      el("span", { className: "dads-radio__radio" }, [input]),
      el("span", { className: "dads-radio__label", text: label }),
    ]);
  }

  /* ---------- 通知バナー ---------- */

  var BANNER_ICON = {
    error: '<path d="M8.25 21 3 15.75v-7.5L8.25 3h7.5L21 8.25v7.5L15.75 21h-7.5Z" fill="currentcolor"/><path d="m12 13.4-2.85 2.85-1.4-1.4L10.6 12 7.75 9.15l1.4-1.4L12 10.6l2.85-2.85 1.4 1.4L13.4 12l2.85 2.85-1.4 1.4L12 13.4Z" fill="Canvas"/>',
    warning: '<path d="M1 21 12 2l11 19H1Z" fill="currentcolor"/><path d="M13 15h-2v-5h2v5Z" fill="Canvas"/><circle cx="12" cy="17" r="1" fill="Canvas"/>',
    success: '<circle cx="12" cy="12" r="10" fill="currentcolor"/><path d="m10.6 16.2 7-7-1.4-1.4-5.6 5.6-2.8-2.8-1.4 1.4 4.2 4.2Z" fill="Canvas"/>',
    "info-1": '<circle cx="12" cy="12" r="10" fill="currentcolor"/><path d="M11 17h2v-6h-2v6Zm1-8a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" fill="Canvas"/>',
  };
  var BANNER_LABEL = { error: "エラー", warning: "警告", success: "成功", "info-1": "お知らせ" };
  var bannerSeq = 0;

  /**
   * 通知バナーを出す。opts.actions = [{label, primary, keep, onclick}] でボタンを並べる(keep は押しても閉じない)
   * @returns {HTMLElement} バナー
   */
  function showBanner(type, heading, lines, opts) {
    var id = "banner-close-" + ++bannerSeq;
    var banner = el("div", { className: "dads-notification-banner", "data-style": "standard", "data-type": type, role: type === "error" ? "alert" : "status" });
    var h = el("h2", { className: "dads-notification-banner__heading" });
    h.insertAdjacentHTML("beforeend", '<svg class="dads-notification-banner__icon" width="24" height="24" viewBox="0 0 24 24" role="img" aria-label="' + BANNER_LABEL[type] + '">' + BANNER_ICON[type] + "</svg>");
    h.appendChild(el("span", { className: "dads-notification-banner__heading-text", text: heading }));
    banner.appendChild(h);
    var close = el("button", { className: "dads-notification-banner__close", type: "button", "aria-labelledby": id, onclick: function () { banner.remove(); } });
    close.insertAdjacentHTML("beforeend", '<svg class="dads-notification-banner__close-icon" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="m6.4 18.6-1-1 5.5-5.6-5.6-5.6 1.1-1 5.6 5.5 5.6-5.6 1 1.1L13 12l5.6 5.6-1 1L12 13l-5.6 5.6Z" fill="currentcolor"/></svg>');
    close.appendChild(el("span", { id: id, className: "dads-notification-banner__close-label", text: "閉じる" }));
    banner.appendChild(close);
    if (lines && lines.length) {
      var body = el("div", { className: "dads-notification-banner__body" });
      if (lines.length === 1) body.appendChild(el("p", { text: lines[0] }));
      else body.appendChild(el("ul", { className: "app-banner-list" }, lines.map(function (l) { return el("li", { text: l }); })));
      banner.appendChild(body);
    }
    if (opts && opts.actions) {
      banner.appendChild(el("div", { className: "dads-notification-banner__actions" }, opts.actions.map(function (a) {
        return el("button", {
          className: "dads-button", "data-type": a.primary ? "solid-fill" : "outline", "data-size": "md", type: "button",
          text: a.label, onclick: function () { if (!a.keep) banner.remove(); a.onclick(); },
        });
      })));
    }
    $("banners").appendChild(banner);
    return banner;
  }

  function clearBanners() { $("banners").textContent = ""; }

  /** 操作の結果を、押したボタンの近くに出す */
  function setStatus(text, isError, id) {
    var e = $(id || "chart-status");
    e.textContent = text;
    e.classList.toggle("app-status--error", !!isError);
  }

  /* ---------- 読み込み欄と要約の切り替え ---------- */

  /** データがあれば、ファイルを選ぶ欄を要約に替える */
  function showLoaded(on) {
    $("load-source").hidden = on;
    $("load-bar").hidden = !on;
    document.body.classList.toggle("app-loaded", on);
  }

  function setDataSettings(open) {
    $("load-result").hidden = !open;
    var b = $("btn-data-settings");
    b.setAttribute("aria-expanded", open ? "true" : "false");
    b.textContent = open ? "データの設定を閉じる" : "データの設定を開く";
    if (open && state.table) scrollRawHeadToStart();
  }

  /** 警告から直す場所へ案内するボタン(警告は残す) */
  function fixAction() {
    return { label: "データの設定で直す", keep: true, onclick: function () {
      setDataSettings(true);
      $("load-result").scrollIntoView({ block: "start" });
      $("opt-format").focus({ preventScroll: true });
    } };
  }

  /* ---------- ファイル読み込み ---------- */

  function hookFileUpload() {
    var FU = customElements.get("dads-file-upload");
    if (!FU || FU.prototype.__vizHooked) return;
    ["addFiles", "removeFile"].forEach(function (m) {
      var orig = FU.prototype[m];
      FU.prototype[m] = function () {
        var r = orig.apply(this, arguments);
        this.dispatchEvent(new CustomEvent("viz-files-change", { bubbles: true }));
        return r;
      };
    });
    FU.prototype.__vizHooked = true;
  }

  function onFilesChange(e) {
    var fu = e.currentTarget;
    var info = (fu.files || []).filter(function (f) { return f.file; })[0];
    if (!info) { state.pendingProject = null; resetAll(); return; }
    if (info.errors && info.errors.length) {
      resetAll();
      showBanner("error", "このファイルは読み込めません", info.errors);
      return;
    }
    var file = info.file;
    if (state.file && state.file.ref === file) return;
    $("chart-meta").textContent = "読み込み中…";
    if (file.size >= LOADING_MIN_BYTES) showLoading("ファイルを読み込んでいます…(" + file.name + "、" + fmtBytes(file.size) + ")");
    file.arrayBuffer().then(function (buf) {
      if (J.isProject(buf, file.name)) { openProject(file, buf); return; }
      if (state.pendingProject) { matchPending(file, buf); return; }
      openDataFile(file, buf);
    }).catch(function (err) {
      hideLoading();
      showBanner("error", "ファイルを読み込めませんでした", [String(err && err.message || err)]);
    });
  }

  /** データファイルを、読み込みの設定を既定に戻して開く */
  function openDataFile(file, buf) {
    state.askCarry = state.good ? { project: snapshot(), name: state.file.name, changed: captureKey() !== state.initialKey } : null;
    state.file = { name: file.name, size: file.size, buf: buf, ref: file, isBook: W.isWorkbook(buf, file.name), book: null };
    state.loadOpt.format = "auto";
    state.loadOpt.encoding = "auto";
    state.loadOpt.sheet = null;
    resetRowOptions();
    loadData(true);
  }

  /* ---------- 読み込み中の表示 ---------- */

  function showLoading(text) {
    $("loading-text").textContent = text;
    $("loading").hidden = false;
  }

  function hideLoading() { $("loading").hidden = true; }

  /** 表示を画面に反映させてから fn を実行する(解析は画面を止めるので、先に描かせる) */
  function afterPaint(fn) {
    var done = false;
    function run() { if (!done) { done = true; fn(); } }
    requestAnimationFrame(function () { setTimeout(run, 0); });
    setTimeout(run, 200); // タブが裏にあるなど、描画が行われないとき
  }

  /** 解析して画面に出す。大きなファイルは「読み込み中」を表示してから行う */
  function loadData(isNewFile) {
    if (!state.file || state.file.size < (state.file.isBook && !state.file.book ? LOADING_MIN_BYTES_BOOK : LOADING_MIN_BYTES)) { hideLoading(); loadDataNow(isNewFile); return; }
    var file = state.file;
    showLoading("データを解析しています…(" + file.name + "、" + fmtBytes(file.size) + ")");
    afterPaint(function () {
      if (state.file !== file) { if (!state.file) hideLoading(); return; }
      try {
        loadDataNow(isNewFile);
      } finally {
        // グラフの描画(scheduleRender(0))が済んでから消す
        setTimeout(function () { if (state.file === file || !state.file) hideLoading(); }, 0);
      }
    });
  }

  function resetAll() {
    state.file = null;
    state.table = null;
    hideLoading();
    destroyChart();
    clearBanners();
    clearNotes();
    state.colors = {};
    state.filters = [];
    closeColorPicker();
    state.good = false;
    state.kept = null;
    state.savedWork = null;
    resetHistory();
    setDataSettings(false);
    showLoaded(false);
    $("viz-section").hidden = true;
  }

  /** 開始行と列名の指定を既定(自動)に戻す */
  function resetRowOptions() {
    state.loadOpt.headerRow = null;
    state.loadOpt.dataRow = null;
    state.loadOpt.colNames = [];
  }

  function parseOpt() {
    return { tz: state.loadOpt.tz, fyStart: state.loadOpt.fyStart };
  }

  /** デコード(Excel はブックを開いてシートを読む)→ 解析 → 型推論 → 値配列化 */
  function loadDataNow(isNewFile) {
    if (isNewFile) state.kept = null;
    else if (state.good) state.kept = captureKept();
    clearBanners();
    var file = state.file;
    var proj = state.applying;
    state.applying = null;
    var carry = isNewFile && !proj ? state.askCarry : null;
    state.askCarry = null;
    var projWarnings = proj ? proj.warnings.slice() : null;
    var dec, table;
    var opt = {
      format: state.loadOpt.format,
      fileName: file.name,
      hasHeader: state.loadOpt.header !== "no",
      headerRow: state.loadOpt.headerRow,
      dataRow: state.loadOpt.dataRow,
      columnNames: state.loadOpt.colNames,
    };
    try {
      if (file.isBook) {
        if (!file.book) file.book = W.open(file.buf);
        if (proj) state.loadOpt.sheet = projectSheet(proj.project.load, file.book, projWarnings);
        if (state.loadOpt.sheet == null) state.loadOpt.sheet = file.book.first;
        opt.format = "xlsx";
        table = P.parseRows(W.readSheet(file.book, state.loadOpt.sheet), opt);
      } else {
        dec = P.decode(file.buf, state.loadOpt.encoding);
        table = P.parse(dec.text, opt);
      }
    } catch (err) {
      showBanner("error", "データを解析できませんでした", [String(err && err.message || err)].concat(
        file.isBook ? [] : ["「ファイル形式」「文字コード」の設定を変えて再度お試しください。"]));
      var closed = !!(file.isBook && !file.book); // 開けないブックには、直せる設定がない
      showLoaded(!closed);
      setDataSettings(!closed);
      if (isNewFile) state.good = false;
      renderStats(null);
      renderLoadOptions(dec ? dec.encoding : "utf-8", null);
      $("viz-section").hidden = true;
      return;
    }
    state.table = table;
    state.encoding = dec ? dec.encoding : null;
    if (!table.rows.length || !table.columns.length) {
      showBanner("error", "データ行が見つかりません", [file.isBook
        ? "シートの中身、または「シート」「列名の行の位置」「データの開始行」の設定を確認してください。"
        : "ファイルの中身、または「ファイル形式」「列名の行の位置」「データの開始行」の設定を確認してください。"]);
    }
    if (table.errorCount) {
      var lines = table.errors.slice(0, 5).map(function (e) {
        return (e.line ? e.line + " 行目: " : "") + e.message + (e.text ? "「" + e.text + "」" : "");
      });
      if (table.errorCount > 5) lines.push("ほか " + (table.errorCount - 5) + " 件");
      showBanner("warning", table.warnOnly
        ? "列数が揃わない行が " + table.errorCount + " 行あります(値は取り込みました)"
        : "解析できない行を " + table.errorCount + " 行スキップしました", lines, { actions: [fixAction()] });
    }

    // 再解析で元の列が同じなら、画面で付けた列名・型・書式とグラフの設定を引き継ぐ
    var kept = state.kept;
    var sameSource = !!kept && JSON.stringify(kept.project.source.columns) === JSON.stringify(table.sourceColumns);
    if (proj) projectColumnNames(proj.project, table);
    else if (sameSource) projectColumnNames(kept.project, table);
    state.defs = S.infer(table, parseOpt());
    state.cols = {};
    state.mat = {};
    state.defs.forEach(function (c) {
      state.cols[c.name] = c;
      state.mat[c.name] = S.materialize(table, c, parseOpt());
    });
    state.inferKey = JSON.stringify(state.defs.map(function (c) { return [table.sourceColumns[c.index], c.type]; }));
    if (sameSource) kept.edited.forEach(function (e) {
      var c = state.defs.filter(function (d) { return d.index === e.index; })[0];
      if (!c || !table.rows.length) return;
      c.type = e.type;
      c.edited = true;
      if (e.type === "datetime") {
        c.dtFormat = e.dtFormat;
        c.granularity = S.redetectGranularity(table, c, parseOpt());
      }
      rematerialize(c.name);
    });
    if (proj && table.rows.length) applyColumns(proj.project, projWarnings, proj.same);
    reportInvalid();

    renderLoadOptions(state.encoding, table);
    // 列名の行・データの開始行が下の方にあっても、その少し先まで見えるようにする(広げた表示は縮めない)
    var need = Math.max(RAW_HEAD_STEP, (table.dataRow || 0) + 5);
    state.rawShown = isNewFile ? need : Math.max(state.rawShown, need);
    renderRawHead();
    state.rawScrollPending = true;
    scrollRawHeadToStart();
    renderStats(table);
    renderColumnTable();
    renderPreview();
    showLoaded(true);

    if (!table.rows.length) {
      state.good = false;
      setDataSettings(true);
      $("viz-section").hidden = true;
      return;
    }
    if (isNewFile) setDataSettings(false);
    $("viz-section").hidden = false;
    var restore = sameSource && kept.inferKey === state.inferKey;
    initSettings(isNewFile);
    if (proj) {
      applyChart(proj.project, projWarnings);
      state.autoAgg = false;
      if (projWarnings.length) showBanner("warning", "スナップショットの一部を当てられませんでした", projWarnings);
    } else if (restore) {
      applyEntry(kept.entry);
    } else if (kept && kept.changed) {
      showBanner("info-1", "列が変わったため、グラフの設定を初期化しました", ["読み込みの設定を変える前と、列名または型が違います。"]);
    }
    state.good = true;
    state.kept = null;
    state.zoomKey = null;
    resetHistory();
    if (!restore) state.initialKey = state.savedWork = null; // 次の描画の後の設定を基準にする
    if (carry) offerCarry(carry);
    if (isNewFile && (document.activeElement === document.body || $("load-source").contains(document.activeElement))) {
      $("h-viz").focus({ preventScroll: true }); // ファイルを選ぶ欄が隠れるので、次に使う場所へ移す
    }
    scheduleRender(0);
  }

  /** 再解析の前の状態。edited は利用者が型・書式を変えた列(自動判定の結果は引き継がない) */
  function captureKept() {
    var p = snapshot();
    // 形式の変更は loadOpt.colNames を先に消すので、いまの列名から求める
    p.load.colNames = state.table.columns.map(function (n, i) { return n !== state.table.sourceColumns[i] ? n : null; });
    return {
      project: p,
      entry: captureEntry(),
      inferKey: state.inferKey,
      changed: state.initialKey !== null && captureKey() !== state.initialKey,
      edited: state.defs.filter(function (c) { return c.edited; })
        .map(function (c) { return { index: c.index, type: c.type, dtFormat: c.dtFormat }; }),
    };
  }

  /** 直前のファイルと列名が同じなら、グラフの設定の引き継ぎを提案する(期間とコメントは引き継がない) */
  function offerCarry(carry) {
    var p = carry.project;
    if (!carry.changed || JSON.stringify(p.source.columns) !== JSON.stringify(state.table.sourceColumns)) return;
    var f = state.file;
    p.chart.range = { from: null, to: null };
    p.chart.annotations = [];
    showBanner("info-1", "前のファイル「" + carry.name + "」と同じ列のデータです", [
      "前のグラフの設定(種類・軸・絞り込み・色・タイトルなど)を使えます。期間とグラフ上のコメントは引き継ぎません。",
      "タイトルや注記に書いた時期などは、使った後に確かめてください。",
    ], { actions: [{ label: "前のグラフの設定を使う", onclick: function () {
      if (state.file === f) startApply(p, [], f, false);
    } }] });
  }

  function rematerialize(name) {
    var c = state.cols[name];
    state.mat[name] = S.materialize(state.table, c, parseOpt());
  }

  function reportInvalid() {
    var lines = [];
    state.defs.forEach(function (c) {
      var m = state.mat[c.name];
      if ((c.type === "datetime" || c.type === "number") && m.invalid) {
        lines.push("「" + c.name + "」(" + S.TYPE_LABEL[c.type] + "): " + m.invalid + " 件を欠損として除外 — 例: " +
          m.invalidSamples.map(function (s) { return "「" + s + "」"; }).join(" "));
      }
    });
    var old = document.querySelector("[data-banner='invalid']");
    if (old) old.remove();
    if (lines.length) {
      showBanner("warning", "解析できない値があります", lines, { actions: [fixAction()] });
      $("banners").lastChild.setAttribute("data-banner", "invalid");
    }
  }

  /* ---------- 読み込み結果の表示 ---------- */

  function renderLoadOptions(encoding, table) {
    var book = state.file && state.file.book;
    if (book) {
      // Excel: 形式は変えられない。文字コードの代わりにシートを選ぶ
      mountSelect("opt-format", [["xlsx", P.FORMAT_LABEL.xlsx]], "xlsx", { disabled: true });
      mountSelect("opt-sheet", book.sheets.map(function (sh, i) { return [i, sh.name + (sh.hidden ? "(非表示)" : "")]; }), state.loadOpt.sheet)
        .addEventListener("change", function (e) {
          state.loadOpt.sheet = parseInt(e.target.value, 10);
          resetRowOptions();
          loadData(true); // 列が変わるので、新しいファイルと同じく設定を初期化する
        });
    } else {
      var fmtLabel = table ? "自動(" + P.FORMAT_LABEL[table.format] + ")" : "自動";
      mountSelect("opt-format", [["auto", fmtLabel], ["jsonl", "JSON Lines"], ["json", "JSON 配列"], ["csv", "CSV"], ["tsv", "TSV"]], state.loadOpt.format)
        .addEventListener("change", function (e) { state.loadOpt.format = e.target.value; resetRowOptions(); loadData(false); });
      var encLabel = { "utf-8": "UTF-8", shift_jis: "Shift_JIS", "utf-16le": "UTF-16LE", "utf-16be": "UTF-16BE" };
      mountSelect("opt-encoding", [["auto", "自動(" + (encLabel[encoding] || encoding) + ")"], ["utf-8", "UTF-8"], ["shift_jis", "Shift_JIS"], ["utf-16le", "UTF-16LE"]], state.loadOpt.encoding)
        .addEventListener("change", function (e) { state.loadOpt.encoding = e.target.value; loadData(false); });
    }
    $("opt-sheet-field").hidden = !book;
    $("opt-encoding-field").hidden = !!book;
    // 行番号で列名の行・データの開始行を決める形式(CSV / TSV / Excel)
    var isDelim = table && (table.format === "csv" || table.format === "tsv" || table.format === "xlsx");
    var hdr = mountSelect("opt-header", [["yes", "あり"], ["no", "なし"]], state.loadOpt.header, { disabled: !isDelim });
    hdr.addEventListener("change", function (e) { state.loadOpt.header = e.target.value; loadData(false); });
    // 開始行: 空欄は自動。自動で決まった行は placeholder に出す
    var hasHeader = state.loadOpt.header !== "no";
    var hr = $("opt-header-row");
    hr.disabled = !isDelim || !hasHeader;
    hr.value = hasHeader && state.loadOpt.headerRow ? state.loadOpt.headerRow : "";
    hr.placeholder = isDelim && table.headerRow ? "自動(" + table.headerRow + " 行目)" : "";
    var dr = $("opt-data-row");
    dr.disabled = !isDelim;
    dr.value = state.loadOpt.dataRow || "";
    dr.placeholder = isDelim ? "自動(" + table.dataRow + " 行目)" : "";
    mountSelect("opt-tz", [["JST", D.TZ_LABEL.JST], ["UTC", D.TZ_LABEL.UTC], ["local", D.TZ_LABEL.local]], state.loadOpt.tz, { "aria-describedby": "opt-tz-help" })
      .addEventListener("change", function (e) { state.loadOpt.tz = e.target.value; refreshDatetimeColumns(); });
    var months = [];
    for (var m = 1; m <= 12; m++) months.push([m, m + " 月"]);
    mountSelect("opt-fystart", months, state.loadOpt.fyStart)
      .addEventListener("change", function (e) {
        state.loadOpt.fyStart = parseInt(e.target.value, 10);
        refreshDatetimeColumns();
      });
  }

  function onRowOptionChange(key, e) {
    var n = parseInt(e.target.value, 10);
    state.loadOpt[key] = n >= 1 ? n : null;
    loadData(false);
  }

  /** ファイルの先頭を行番号つきで表示する(列名の行・データの開始行を確かめるため) */
  function renderRawHead() {
    var t = state.table;
    var section = $("raw-head-section");
    var body = $("raw-head-body");
    body.textContent = "";
    if (!t.rawHead) { section.hidden = true; return; }
    section.hidden = false;
    var shown = t.rawHead.slice(0, state.rawShown);
    var width = shown.reduce(function (m, r) { return Math.max(m, r.length); }, 1);
    $("raw-head-content").colSpan = width;
    var total = t.rawTotal;
    var count = shown.length >= total
      ? "全 " + total.toLocaleString("ja-JP") + " 行を表示"
      : "全 " + total.toLocaleString("ja-JP") + " 行のうち先頭 " + shown.length.toLocaleString("ja-JP") + " 行を表示";
    var more = shown.length < t.rawHead.length;
    if (!more && shown.length < total) count += "(ここで確認できるのは先頭 " + shown.length.toLocaleString("ja-JP") + " 行までです)";
    $("raw-head-count").textContent = count;
    $("raw-head-more").hidden = !more;
    function chip(text, color) {
      return el("span", { className: "dads-chip-label", "data-style": "filled-1", "data-color": color, text: text });
    }
    shown.forEach(function (r, i) {
      var line = i + 1;
      var empty = r.every(function (v) { return v == null || String(v).trim() === ""; });
      var role = null;
      if (line === t.headerRow) role = chip("列名", "blue");
      else if (line === t.dataRow) role = chip("データの開始", "green");
      else if (line < t.dataRow || empty) role = el("span", { className: "app-text-muted", text: empty ? "空行" : "読み飛ばす" });
      var cells = [];
      for (var c = 0; c < width; c++) cells.push(el("td", { text: r[c] == null ? "" : String(r[c]).slice(0, 60) }));
      body.appendChild(el("tr", { className: line < t.dataRow && line !== t.headerRow ? "app-row-skipped" : null, "data-start": line === (t.headerRow || t.dataRow) ? "" : null }, [
        el("th", { scope: "row", className: "app-rownum", text: String(line) }),
        el("td", null, [role]),
      ].concat(cells)));
    });
  }

  /**
   * 読み込みの後、列名の行(なければデータの開始行)が見える位置まで表の枠をスクロールする。
   * 折りたたまれている間は位置を決められないので、開いたときに行う。
   */
  function scrollRawHeadToStart() {
    var section = $("raw-head-section");
    if (!state.rawScrollPending || section.hidden || !section.open) return;
    state.rawScrollPending = false;
    var row = $("raw-head-body").querySelector("tr[data-start]");
    var box = section.querySelector(".app-table-scroll");
    if (!row) { box.scrollTop = 0; return; }
    // 見出し行の下に、直前の 2 行と合わせて見えるようにする
    var prev = row.previousElementSibling;
    if (prev && prev.previousElementSibling) prev = prev.previousElementSibling;
    var head = section.querySelector("thead");
    box.scrollTop = Math.max(0, (prev || row).offsetTop - head.offsetHeight);
  }

  function refreshDatetimeColumns() {
    flushRender();
    resetHistory();
    state.defs.forEach(function (c) { if (c.type === "datetime") rematerialize(c.name); });
    reportInvalid();
    renderColumnTable();
    updateDependentControls();
    scheduleRender(0);
  }

  function fmtBytes(n) {
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(1) + " MB";
  }

  /** 要約。解析できなかったとき(t が null)はファイル名だけ */
  function renderStats(t) {
    var dl = $("load-stats");
    dl.textContent = "";
    var items = [["ファイル", state.file.name + "(" + fmtBytes(state.file.size) + ")"]];
    if (t) items.push(
      ["形式", P.FORMAT_LABEL[t.format] + (t.delimiter === "\t" && t.format === "csv" ? "(タブ区切り)" : "")],
      state.file.book
        ? ["シート", state.file.book.sheets[state.loadOpt.sheet].name]
        : ["文字コード", { "utf-8": "UTF-8", shift_jis: "Shift_JIS" }[state.encoding] || state.encoding],
      ["行数", t.rows.length.toLocaleString("ja-JP")],
      ["列数", t.columns.length.toLocaleString("ja-JP")]
    );
    items.forEach(function (kv) {
      dl.appendChild(el("div", { className: "app-stats__item" }, [el("dt", { text: kv[0] }), el("dd", { text: kv[1] })]));
    });
  }

  function formatOptions(c) {
    var builtIn = D.PATTERNS.map(function (p) { return [p.id, p.label]; });
    var opts = [{ group: "書式", options: builtIn }];
    var custom = c.dtFormat && c.dtFormat.indexOf("custom:") === 0 ? c.dtFormat : null;
    opts.push({ group: "その他", options: [[custom || "custom:", custom ? "カスタム: " + custom.slice(7) : "カスタム(書式を入力)…"]] });
    return opts;
  }

  function exampleValues(c) {
    var out = [];
    var rows = state.table.rows;
    for (var i = 0; i < rows.length && out.length < 3; i++) {
      var v = rows[i][c.index];
      if (!S.isMissing(v)) out.push(String(typeof v === "object" ? JSON.stringify(v) : v).slice(0, 30));
    }
    return out.join(" / ");
  }

  function renderColumnTable() {
    var tbody = $("column-rows");
    tbody.textContent = "";
    state.defs.forEach(function (c, i) {
      var m = state.mat[c.name];
      var typeOpts = TYPE_OPTIONS.slice();
      if (c.type === "empty") typeOpts.unshift(["empty", "空"]);
      var typeSel = makeSelect("col-type-" + i, typeOpts, c.type, { "aria-label": "「" + c.name + "」の型" });
      typeSel.querySelector("select").addEventListener("change", function (e) { changeColumnType(c, e.target.value); });

      var fmtCell = el("td");
      if (c.type === "datetime") {
        var fs = makeSelect("col-fmt-" + i, formatOptions(c), c.dtFormat, { "aria-label": "「" + c.name + "」の日時の書式" });
        var isCustom = c.dtFormat && c.dtFormat.indexOf("custom:") === 0;
        var customBox = makeCustomFormatInput(c, i);
        customBox.hidden = !isCustom;
        fs.querySelector("select").addEventListener("change", function (e) {
          var v = e.target.value;
          if (v.indexOf("custom:") === 0) {
            customBox.hidden = false;
            customBox.querySelector("input").focus();
            return;
          }
          changeColumnFormat(c, v);
        });
        fmtCell.appendChild(fs);
        fmtCell.appendChild(customBox);
      } else {
        fmtCell.appendChild(el("span", { className: "app-text-muted", text: "—" }));
      }

      var granText = c.type === "datetime" && m.granularity ? D.GRAN_LABEL[m.granularity] : "—";
      var bad = m.missing + " / " + m.invalid;
      var tr = el("tr", null, [
        el("th", { scope: "row", className: "app-colname" }, [makeNameInput(c, i)]),
        el("td", null, [typeSel]),
        fmtCell,
        el("td", { text: granText }),
        el("td", { className: m.invalid ? "app-cell-warn" : null, text: bad }),
        el("td", { className: "app-example", text: exampleValues(c) }),
      ]);
      tbody.appendChild(tr);
    });
  }

  /** 列名の入力欄。確定(change)で列名を変える */
  function makeNameInput(c, i) {
    var input = el("input", {
      id: "col-name-" + i, className: "dads-input-text__input", type: "text", "data-size": "sm",
      value: c.name, placeholder: state.table.sourceColumns[i], "aria-label": (i + 1) + " 列目の列名",
    });
    input.addEventListener("change", function () { renameColumn(c, input.value); });
    input.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); input.blur(); } });
    return el("span", { className: "dads-input-text app-colname-input" }, [input]);
  }

  /**
   * 列名を変える。型の手動変更やグラフの設定を保つため、再解析せずその場で付け替える。
   * 空なら元の列名に戻し、他の列と重なる名前には _2 などを付ける。
   */
  function renameColumn(c, name) {
    var t = state.table;
    var old = c.name;
    name = String(name).trim();
    var custom = name !== "";
    var others = t.columns.slice();
    others.splice(c.index, 1);
    name = P.uniqueHeaders(others.concat([custom ? name : t.sourceColumns[c.index]])).pop();
    state.loadOpt.colNames[c.index] = custom ? name : null;
    if (name === old) { renderColumnTable(); return; }
    flushRender();
    resetHistory();

    t.columns[c.index] = name;
    c.name = name;
    state.cols[name] = c;
    delete state.cols[old];
    state.mat[name] = state.mat[old];
    delete state.mat[old];
    [state.yChecked, state.yRight].forEach(function (set) {
      if (set.delete(old)) set.add(name);
    });
    renameColorKeys(old, name);
    state.filters.forEach(function (f) { if (f.col === old) f.col = name; });
    if (state.beforeHist && state.beforeHist.x === old) state.beforeHist.x = name;
    if (state.beforeHist && state.beforeHist.split === old) state.beforeHist.split = name;
    if (state.dist && state.dist.col === old) state.dist.col = name;
    // 選択中の列は、選択肢の値を新しい列名に書き換えて選択を保つ
    ["x-col", "split-col", "size-col", "filter-add-col", "dist-col"].forEach(function (id) {
      var sel = $(id);
      if (sel && sel.value === old) sel.options[sel.selectedIndex].value = name;
    });
    reportInvalid();
    renderColumnTable();
    renderPreview();
    updateDependentControls();
    scheduleRender(0);
  }

  /** カスタム書式の入力欄(DADS インプットテキスト + 適用ボタン) */
  function makeCustomFormatInput(c, i) {
    var id = "col-custom-" + i;
    var errId = id + "-err";
    var cur = c.dtFormat && c.dtFormat.indexOf("custom:") === 0 ? c.dtFormat.slice(7) : "";
    var input = el("input", {
      id: id, className: "dads-input-text__input", type: "text", "data-size": "sm",
      value: cur, placeholder: "例: yyyy年M月d日 H時", "aria-label": "「" + c.name + "」のカスタム書式",
    });
    var err = el("span", { id: errId, className: "dads-input-text__error-text", hidden: true });
    function apply() {
      var f = input.value.trim();
      if (!f || !D.compileCustom(f)) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", errId);
        err.textContent = "＊書式を解釈できません。y M d H m s g e Q などの記号で指定してください。";
        err.hidden = false;
        input.focus();
        return;
      }
      changeColumnFormat(c, "custom:" + f);
    }
    input.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); apply(); } });
    var btn = el("button", { className: "dads-button", "data-type": "outline", "data-size": "xs", type: "button", text: "適用", onclick: apply });
    return el("div", { className: "app-custom-format" }, [el("span", { className: "dads-input-text" }, [input, err]), btn]);
  }

  function changeColumnType(c, type) {
    flushRender();
    resetHistory();
    c.edited = true;
    c.type = type;
    if (type === "datetime") {
      var det = D.detectColumn(state.table.rows.map(function (r) { return r[c.index]; }), c.name, parseOpt());
      // 列名ヒントなしでは判定しない書式(UNIX 時刻・年)も、手動指定時は候補にする
      if (!det) det = D.detectColumn(state.table.rows.map(function (r) { return r[c.index]; }), "date " + c.name, parseOpt());
      c.dtFormat = det ? det.format : c.dtFormat || "ymd";
      c.granularity = det ? det.granularity : null;
    }
    rematerialize(c.name);
    reportInvalid();
    renderColumnTable();
    updateDependentControls();
    scheduleRender(0);
  }

  function changeColumnFormat(c, fmt) {
    flushRender();
    resetHistory();
    c.edited = true;
    c.dtFormat = fmt;
    c.granularity = S.redetectGranularity(state.table, c, parseOpt());
    rematerialize(c.name);
    reportInvalid();
    renderColumnTable();
    updateDependentControls();
    scheduleRender(0);
  }

  function renderPreview() {
    var t = state.table;
    var head = $("preview-head");
    var body = $("preview-body");
    head.textContent = "";
    body.textContent = "";
    head.appendChild(el("tr", null, t.columns.map(function (c) {
      return el("th", { className: "dads-table__col-header", scope: "col", text: c });
    })));
    var frag = document.createDocumentFragment();
    t.rows.slice(0, 100).forEach(function (r) {
      frag.appendChild(el("tr", null, r.map(function (v) {
        return el("td", { text: v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v) });
      })));
    });
    body.appendChild(frag);
  }

  /* ---------- グラフ設定 ---------- */

  function colsOfType(types) {
    return state.defs.filter(function (c) { return types.indexOf(c.type) >= 0; });
  }

  function colLabel(c) {
    var m = state.mat[c.name];
    var t = S.TYPE_LABEL[c.type];
    if (c.type === "datetime" && m && m.granularity) t += "・" + D.GRAN_LABEL[m.granularity];
    return c.name + "(" + t + ")";
  }

  // グラフの種類のアイコン(24 × 24)
  var CHART_ICONS = {
    line: '<path d="m3 17 6-7 4 4 8-9"/>',
    area: '<path d="m3 15 6-6 4 4 8-8v15H3Z" fill="currentcolor" fill-opacity=".3"/>',
    bar: '<path d="M5 20v-8M12 20V5M19 20v-11" stroke-width="4"/>',
    stacked: '<path d="M7 20v-6M17 20v-9" stroke-width="5"/><path d="M7 13V8M17 10V4" stroke-width="5" stroke-opacity=".4"/>',
    scatter: '<path d="M6 17h.01M10 11h.01M14 14h.01M18 6h.01M8 6h.01" stroke-width="4" stroke-linecap="round"/>',
    histogram: '<path d="M3 20v-5h4.5V9H12V4h4.5v8H21v8Z" fill="currentcolor" fill-opacity=".3"/>',
    pie: '<circle cx="12" cy="12" r="7" stroke-width="4" stroke-opacity=".4"/><path d="M12 5a7 7 0 0 1 7 7" stroke-width="4"/>',
  };
  function chartIcon(type) {
    return '<svg class="app-chart-icon" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentcolor" stroke-width="2">' + CHART_ICONS[type] + "</svg>";
  }

  function initSettings(isNewFile) {
    // グラフ種類
    var ct = $("chart-types");
    if (!ct.childElementCount) {
      CHART_TYPES.forEach(function (t, i) {
        var r = makeRadio("chartType", t[0], t[1], i === 0);
        r.querySelector(".dads-radio__label").insertAdjacentHTML("afterbegin", chartIcon(t[0]));
        ct.appendChild(r);
      });
      ct.addEventListener("change", onChartTypeChange);
    }
    if (isNewFile) {
      document.querySelector('input[name="chartType"][value="line"]').checked = true;
      state.prevType = "line";
      state.beforeHist = null;
      state.rangeCol = null;
      if ($("size-col")) $("size-col").value = "";
      closeDist();
    }
    if (!$("hist-rule")) {
      mountSelect("hist-rule", BIN_RULES, "auto");
      mountSelect("dist-rule", BIN_RULES, "auto");
      mountSelect("dist-col", [], null);
    }
    mountSelect("chart-type-right", RIGHT_TYPES, isNewFile || !$("chart-type-right") ? "line" : $("chart-type-right").value, { "aria-describedby": "right-type-help" })
      .addEventListener("change", onSettingsChange);

    var prevX = $("x-col") ? $("x-col").value : null;
    var xCandidates = state.defs.filter(function (c) { return c.type !== "empty"; });
    var defaultX = colsOfType(["datetime"])[0] || colsOfType(["category"])[0] || colsOfType(["number"])[0] || xCandidates[0];
    var xVal = !isNewFile && prevX && state.cols[prevX] ? prevX : defaultX && defaultX.name;
    mountSelect("x-col", xOptions(), xVal, { "aria-describedby": "x-col-help" })
      .addEventListener("change", function () { clearNotes(); onXChange(); });

    if (isNewFile) {
      state.yChecked = new Set();
      state.yRight = new Set();
      colsOfType(["number"]).filter(function (c) { return c.name !== xVal; }).slice(0, 3)
        .forEach(function (c) { state.yChecked.add(c.name); });
    }

    var aggOpts = Object.keys(T.AGG_LABEL).map(function (k) { return [k, T.AGG_LABEL[k]]; });
    mountSelect("agg", aggOpts, isNewFile ? "none" : $("agg") && $("agg").value || "none", { "aria-describedby": "agg-help" })
      .addEventListener("change", function () { state.autoAgg = false; onSettingsChange(); });
    mountSelect("agg-right", aggOpts, isNewFile ? "none" : $("agg-right") && $("agg-right").value || "none", { "aria-describedby": "right-type-help agg-help" })
      .addEventListener("change", onSettingsChange);

    mountSelect("legend-pos", [["top", "上"], ["bottom", "下"], ["right", "右"], ["none", "表示しない"]], "top")
      .addEventListener("change", onSettingsChange);
    mountSelect("display-tz", [["JST", D.TZ_LABEL.JST], ["UTC", D.TZ_LABEL.UTC], ["local", D.TZ_LABEL.local]], $("display-tz") ? $("display-tz").value : "JST")
      .addEventListener("change", function () { syncRangeInputs(); onSettingsChange(); });
    mountSelect("calendar", [["gregorian", "西暦"], ["japanese", "和暦"]], "gregorian")
      .addEventListener("change", onSettingsChange);

    if (isNewFile) {
      clearNotes();
      state.colors = {};
      state.filters = [];
      LABEL_INPUTS.forEach(function (id) { $(id).value = ""; });
      document.querySelector('input[name="chartType"][value="line"]').checked = true;
    }
    onXChange(true);
  }

  /** 列の型変更などで選択肢が変わるコントロールを作り直す */
  function updateDependentControls() {
    var xSel = $("x-col");
    if (!xSel) return;
    var cur = xSel.value;
    fillSelect(xSel, xOptions(), cur);
    if (state.dist) fillDistCols(state.dist.col);
    onXChange(false, true);
  }

  function currentChartType() {
    return (document.querySelector('input[name="chartType"]:checked') || {}).value || "line";
  }
  function isHist() { return currentChartType() === "histogram"; }

  /** X 軸の選択肢(ヒストグラムでは数値の列だけ) */
  function xOptions() {
    var cands = isHist() ? colsOfType(["number"]) : state.defs.filter(function (c) { return c.type !== "empty"; });
    return cands.map(function (c) { return [c.name, colLabel(c)]; });
  }

  /** 期間の欄が対象にする日時の列。X が日時ならそれ、ヒストグラムでは切り替える前の X(日時なら) */
  function periodCol() {
    var x = state.cols[$("x-col").value];
    if (x && x.type === "datetime") return x.name;
    var b = state.beforeHist && state.cols[state.beforeHist.x];
    if (isHist() && b && b.type === "datetime") return b.name;
    return null;
  }

  function onChartTypeChange() {
    var t = currentChartType();
    if (t === "histogram" && state.prevType !== "histogram") enterHistogram();
    else if (t !== "histogram" && state.prevType === "histogram") leaveHistogram();
    state.prevType = t;
    onSettingsChange();
  }

  /**
   * ヒストグラムに切り替える。X が数値でなければ、分布を見る列として
   * target、チェック中の先頭の Y 列、最初の数値列の順に選ぶ。切り替える前の設定は覚えておく
   */
  function enterHistogram(target) {
    var xSel = $("x-col");
    var cur = state.cols[xSel.value];
    state.beforeHist = {
      x: xSel.value, agg: $("agg").value, aggRight: $("agg-right").value,
      bucket: $("bucket").value, split: $("split-col").value, annotations: state.annotations,
    };
    state.annotations = [];
    var nums = colsOfType(["number"]);
    var col = target && state.cols[target] && state.cols[target].type === "number" ? target
      : cur && cur.type === "number" ? cur.name
      : (nums.filter(function (c) { return state.yChecked.has(c.name); })[0] || nums[0] || {}).name;
    fillSelect(xSel, xOptions(), col);
    onXChange(false, true);
  }

  /** ヒストグラムからほかの種類に戻す。X・集計・時間の単位・系列の分割・コメントを切り替える前に戻す */
  function leaveHistogram() {
    var b = state.beforeHist;
    state.beforeHist = null;
    var xSel = $("x-col");
    var back = b && state.cols[b.x] ? b.x : xSel.value;
    fillSelect(xSel, xOptions(), back);
    if (b) {
      $("agg").value = b.agg;
      $("agg-right").value = b.aggRight;
    }
    state.annotations = b && xSel.value === b.x ? b.annotations : [];
    onXChange(false, true);
    if (b) {
      if (!$("bucket-field").hidden) {
        $("bucket").value = b.bucket;
        if ($("bucket").selectedIndex < 0) $("bucket").value = "raw";
      }
      $("split-col").value = b.split;
      if ($("split-col").selectedIndex < 0) $("split-col").value = "";
    }
    renderNoteList();
  }

  function onXChange(initial, keepOptions) {
    var x = state.cols[$("x-col").value];
    var xm = x ? state.mat[x.name] : null;

    // 日付表記の既定: 和暦の書式なら和暦
    if (x && x.type === "datetime" && !keepOptions) {
      $("calendar").value = /^wareki|custom:.*g/.test(x.dtFormat || "") ? "japanese" : "gregorian";
    }

    // 既定のグラフ種類: 粗い粒度で点が少なければ棒、カテゴリなら棒
    if (x && !keepOptions && !initial && !isHist()) {
      var type = "line";
      if (x.type === "category" || x.type === "text") type = "bar";
      else if (x.type === "datetime" && D.granRank(xm.granularity) >= D.granRank("month")) type = "bar";
      document.querySelector('input[name="chartType"][value="' + type + '"]').checked = true;
    } else if (x && initial && !isHist()) {
      if (x.type === "category" || x.type === "text" ||
        (x.type === "datetime" && D.granRank(xm.granularity) >= D.granRank("month") && state.table.rows.length <= 60)) {
        document.querySelector('input[name="chartType"][value="bar"]').checked = true;
      }
    }

    renderYList();

    // 同じ X の値が複数行にある(地域別の月次表など)なら既定の集計を「合計」に
    if (x && !keepOptions && !isHist() && (x.type === "datetime" || x.type === "number")) {
      state.autoAgg = hasDuplicates(xm.values);
      $("agg").value = $("agg-right").value = state.autoAgg ? "sum" : "none";
    }

    // 系列分割
    var splitCands = colsOfType(["category", "text"]).filter(function (c) { return !x || c.name !== x.name; });
    var prevSplit = $("split-col") ? $("split-col").value : "";
    mountSelect("split-col", [["", "分割しない"]].concat(splitCands.map(function (c) {
      return [c.name, c.name + "(" + (state.mat[c.name].stats.distinct || 0) + " 種類)"];
    })), prevSplit, { "aria-describedby": "split-help" }).addEventListener("change", onSettingsChange);

    // 散布図の点の大きさ
    mountSelect("size-col", [["", "変えない"]].concat(colsOfType(["number"]).map(function (c) { return [c.name, c.name]; })),
      $("size-col") ? $("size-col").value : "", { "aria-describedby": "size-help" }).addEventListener("change", onSettingsChange);

    // 時間の単位
    var bf = $("bucket-field");
    if (x && x.type === "datetime") {
      bf.hidden = false;
      var g = xm.granularity || "day";
      var opts = [["raw", "元データのまま(" + D.GRAN_LABEL[g] + ")"]].concat(
        D.allowedBuckets(g).filter(function (b) { return b !== g; })
          .map(function (b) { return [b, D.GRAN_LABEL[b] + "ごと"]; }));
      var prevB = $("bucket") ? $("bucket").value : "raw";
      mountSelect("bucket", opts, keepOptions ? prevB : "raw").addEventListener("change", onBucketChange);
    } else {
      bf.hidden = true;
      if (!$("bucket")) mountSelect("bucket", [["raw", "元データのまま"]], "raw");
      $("bucket").value = "raw";
    }

    // 期間フィルタ
    var pc = periodCol();
    $("range-fields").hidden = !pc;
    if (!keepOptions && pc !== state.rangeCol) { $("range-from").value = ""; $("range-to").value = ""; }
    state.rangeCol = pc;
    syncRangeInputs();

    // 条件での絞り込み(列がなくなった・型が合わなくなった条件は消す)
    pruneFilters();
    renderFilterList();

    if (!initial) onSettingsChange();
  }

  /** 同じ値が複数あるか。groups を渡すと、グループと値の組で比べる */
  function hasDuplicates(values, groups) {
    var seen = new Set();
    for (var i = 0; i < values.length; i++) {
      var v = values[i];
      if (v === null) continue;
      if (groups) v = groups[i] + "\u0000" + v;
      if (seen.has(v)) return true;
      seen.add(v);
    }
    return false;
  }

  function onBucketChange() {
    // 時間の単位を選んだのに集計が「なし」なら平均にする
    ["agg", "agg-right"].forEach(function (id) {
      if ($("bucket").value !== "raw" && $(id).value === "none") $(id).value = "avg";
    });
    onSettingsChange();
  }

  function renderYList() {
    var x = $("x-col").value;
    var box = $("y-list");
    box.textContent = "";
    var nums = colsOfType(["number"]).filter(function (c) { return c.name !== x; });
    if (!nums.length) {
      box.appendChild(el("p", { className: "app-text-muted", text: "数値の列がありません。「集計」で「件数」を選ぶと行数をグラフにできます。" }));
      return;
    }
    nums.forEach(function (c, i) {
      var checked = state.yChecked.has(c.name);
      var main = makeCheckbox(c.name, { checked: checked, "data-y": c.name, id: "y-" + i });
      var right = makeCheckbox("右軸", { checked: state.yRight.has(c.name), "data-y-right": c.name, disabled: !checked, "aria-label": "「" + c.name + "」を右軸に表示" }, "sm");
      right.classList.add("app-y-right");
      var key = T.colorKey("y", c.name);
      var sw = makeSwatchButton(key, state.colors[key] || V.color(numericColorIndex(c.name)), c.name, V.color(numericColorIndex(c.name)));
      box.appendChild(el("div", { className: "app-y-row" }, [sw, main, right]));
    });
    enforceYLimit();
    closeColorPickerIfDetached();
    box.onchange = function (e) {
      var t = e.target;
      if (t.dataset.y) {
        if (t.checked) state.yChecked.add(t.dataset.y); else state.yChecked.delete(t.dataset.y);
        var r = box.querySelector('[data-y-right="' + cssEscape(t.dataset.y) + '"]');
        if (r) r.disabled = !t.checked;
        enforceYLimit();
      } else if (t.dataset.yRight) {
        if (t.checked) state.yRight.add(t.dataset.yRight); else state.yRight.delete(t.dataset.yRight);
      }
      onSettingsChange();
    };
  }

  function cssEscape(s) {
    return window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, "\\$&");
  }

  function enforceYLimit() {
    var boxes = $("y-list").querySelectorAll("input[data-y]");
    var n = Array.prototype.filter.call(boxes, function (b) { return b.checked; }).length;
    boxes.forEach(function (b) { if (!b.checked) b.disabled = n >= MAX_Y; });
  }

  /** 色は数値列の並び順で固定(選択を変えても色が変わらない) */
  function numericColorIndex(name) {
    var nums = colsOfType(["number"]);
    for (var i = 0; i < nums.length; i++) if (nums[i].name === name) return i % V.PALETTE.length;
    return 0;
  }

  /* ---------- 条件での絞り込み ---------- */

  var FILTER_SHOW_MAX = 300; // カテゴリの値の一覧に出す上限
  var FILTER_KIND = { category: "values", number: "range" };

  /** 条件にできる列(カテゴリ・数値) */
  function filterCandidates() {
    return colsOfType(["category", "number"]);
  }

  /** カテゴリ列の値の一覧(出現頻度順、空の値は最後に「(空)」) */
  function filterCategories(col) {
    var m = state.mat[col];
    var cats = (m.categories || []).slice();
    if (m.missing) cats.push({ value: T.EMPTY_LABEL, count: m.missing });
    return cats;
  }

  /** 列がなくなった・型が合わなくなった条件を消す */
  function pruneFilters() {
    state.filters = state.filters.filter(function (f) {
      var c = state.cols[f.col];
      return c && FILTER_KIND[c.type] === f.kind;
    });
  }

  function isFilterActive(f) {
    if (f.kind === "values") return f.values !== null;
    return f.min !== null || f.max !== null;
  }

  function addFilter(col) {
    var c = state.cols[col];
    if (!c || !FILTER_KIND[c.type]) return;
    var f = { id: ++state.filterSeq, col: col, kind: FILTER_KIND[c.type], values: null, min: null, max: null, query: "" };
    state.filters.push(f);
    renderFilterList();
    var first = document.querySelector('[data-filter-id="' + f.id + '"] input');
    if (first) first.focus();
  }

  function removeFilter(id) {
    var wasActive = state.filters.some(function (f) { return f.id === id && isFilterActive(f); });
    state.filters = state.filters.filter(function (f) { return f.id !== id; });
    renderFilterList();
    $("filter-add-col").focus();
    if (wasActive) onSettingsChange();
  }

  /** 条件の一覧と「条件を追加」のセレクトを作り直す */
  function renderFilterList() {
    var list = $("filter-list");
    list.textContent = "";
    state.filters.forEach(function (f) { list.appendChild(makeFilterItem(f)); });
    list.hidden = !state.filters.length;

    var used = new Set(state.filters.map(function (f) { return f.col; }));
    var cands = filterCandidates().filter(function (c) { return !used.has(c.name); });
    var opts = cands.map(function (c) { return [c.name, c.name + "(" + S.TYPE_LABEL[c.type] + ")"]; });
    var prev = $("filter-add-col") ? $("filter-add-col").value : "";
    mountSelect("filter-add-col", opts.length ? opts : [["", "条件にできる列がありません"]], prev, { "aria-describedby": "filter-add-help" });
    $("filter-add-col").disabled = !opts.length;
    $("filter-add").disabled = !opts.length;
    updateFilterBadge();
  }

  function makeFilterItem(f) {
    var c = state.cols[f.col];
    var head = el("div", { className: "app-filter-item__head" }, [
      el("h4", { className: "app-filter-item__title" }, [f.col, el("span", { className: "app-text-muted", text: "(" + S.TYPE_LABEL[c.type] + ")" })]),
      el("button", {
        className: "dads-button", "data-type": "text", "data-size": "xs", type: "button", text: "削除",
        "aria-label": "「" + f.col + "」の条件を削除", onclick: function () { removeFilter(f.id); },
      }),
    ]);
    var body = f.kind === "values" ? makeValuesFilter(f) : makeRangeFilter(f);
    return el("li", { className: "app-filter-item", dataset: { filterId: String(f.id) } }, [head, body]);
  }

  /** カテゴリ: 表示する値を選ぶ */
  function makeValuesFilter(f) {
    var base = "filter-" + f.id;
    var cats = filterCategories(f.col);
    var box = el("div", { className: "app-check-scroll", role: "group", "aria-label": "「" + f.col + "」で表示する値" });
    var more = el("p", { className: "app-text-muted app-filter-more", hidden: true });

    function checkedSet() { return new Set(f.values === null ? cats.map(function (x) { return x.value; }) : f.values); }
    function matches() {
      var q = f.query.trim().toLowerCase();
      return q ? cats.filter(function (x) { return x.value.toLowerCase().indexOf(q) >= 0; }) : cats;
    }
    function renderBoxes() {
      var on = checkedSet();
      var hit = matches();
      box.textContent = "";
      hit.slice(0, FILTER_SHOW_MAX).forEach(function (x, i) {
        box.appendChild(makeCheckbox(x.value + "(" + x.count.toLocaleString("ja-JP") + ")", {
          checked: on.has(x.value), "data-fv": x.value, id: base + "-v" + i,
        }));
      });
      if (!hit.length) box.appendChild(el("p", { className: "app-text-muted", text: "当てはまる値はありません。" }));
      more.hidden = hit.length <= FILTER_SHOW_MAX;
      more.textContent = "当てはまる値が " + hit.length.toLocaleString("ja-JP") + " 件あるため、上位 " + FILTER_SHOW_MAX + " 件のみ表示しています。「値を探す」で絞ってください。";
    }
    /** 選んだ値を f.values に書き戻す。すべて選んでいれば null(絞り込まない) */
    function setValues(on) {
      f.values = on.size === cats.length ? null : cats.map(function (x) { return x.value; }).filter(function (v) { return on.has(v); });
      onSettingsChange();
    }
    /** 「値を探す」で当てはまる値(表示しきれない分も含む)をまとめて選ぶ・外す */
    function setAll(checked) {
      var on = checkedSet();
      matches().forEach(function (x) { if (checked) on.add(x.value); else on.delete(x.value); });
      setValues(on);
      renderBoxes();
    }
    box.addEventListener("change", function (e) {
      var t = e.target;
      if (!t.dataset || t.dataset.fv === undefined) return;
      var on = checkedSet();
      if (t.checked) on.add(t.dataset.fv); else on.delete(t.dataset.fv);
      setValues(on);
    });

    var search = el("input", {
      id: base + "-q", className: "dads-input-text__input app-input-full", type: "search", "data-size": "sm",
      value: f.query, placeholder: "値を探す", "aria-label": "「" + f.col + "」の値を探す",
    });
    search.addEventListener("input", function () { f.query = search.value; renderBoxes(); });
    renderBoxes();
    return el("div", { className: "app-stack app-stack--tight" }, [
      el("span", { className: "dads-input-text" }, [search]),
      el("div", { className: "app-inline-buttons" }, [
        el("button", { className: "dads-button", "data-type": "text", "data-size": "xs", type: "button", text: "すべて選択", onclick: function () { setAll(true); } }),
        el("button", { className: "dads-button", "data-type": "text", "data-size": "xs", type: "button", text: "すべて解除", onclick: function () { setAll(false); } }),
      ]),
      box,
      more,
    ]);
  }

  /** 数値: 最小(以上)・最大(以下) */
  function makeRangeFilter(f) {
    var st = state.mat[f.col].stats;
    function field(key, label, ph) {
      var id = "filter-" + f.id + "-" + key;
      var errId = id + "-err";
      var input = el("input", {
        id: id, className: "dads-input-text__input app-input-full", type: "text", inputmode: "decimal", "data-size": "sm",
        value: f[key] === null ? "" : String(f[key]), placeholder: ph === null ? "" : String(ph), autocomplete: "off",
      });
      var err = el("span", { id: errId, className: "dads-input-text__error-text", hidden: true, text: "＊数値を入力してください。" });
      input.addEventListener("input", function () {
        var s = input.value.trim();
        var v = s === "" ? null : S.toNumber(s);
        var bad = s !== "" && (v === null || isNaN(v));
        if (bad) {
          input.setAttribute("aria-invalid", "true");
          input.setAttribute("aria-describedby", errId);
        } else {
          input.removeAttribute("aria-invalid");
          input.removeAttribute("aria-describedby");
        }
        err.hidden = !bad;
        var next = bad ? null : v;
        if (next === f[key]) return;
        f[key] = next;
        updateFilterBadge();
        scheduleRender(400);
      });
      return el("div", { className: "dads-form-control-label", "data-size": "sm" }, [
        el("label", { className: "dads-form-control-label__label", for: id, text: label }),
        el("div", { className: "dads-form-control-label__field" }, [el("span", { className: "dads-input-text" }, [input, err])]),
      ]);
    }
    return el("div", { className: "app-filter-range" }, [
      field("min", "最小(以上)", st.min),
      field("max", "最大(以下)", st.max),
    ]);
  }

  function updateFilterBadge() {
    var active = 0;
    if (!$("range-fields").hidden && ($("range-from").value || $("range-to").value)) active++;
    active += state.filters.filter(isFilterActive).length;
    var b = $("filter-badge");
    b.textContent = "";
    if (active) b.appendChild(el("span", { className: "dads-chip-label", "data-style": "filled-1", "data-color": "blue", text: active + " 件適用中" }));
  }

  function syncRangeInputs() {
    var x = state.cols[periodCol()];
    if (!x) return;
    var st = state.mat[x.name].stats;
    var tz = $("display-tz").value;
    if (st.min !== null) {
      $("range-from").placeholder = D.toInputValue(st.min, tz);
      $("range-to").placeholder = D.toInputValue(st.max, tz);
      $("range-from").min = $("range-to").min = D.toInputValue(st.min, tz);
      $("range-from").max = $("range-to").max = D.toInputValue(st.max, tz);
    }
  }

  function readConfig() {
    var x = $("x-col").value;
    var tz = $("display-tz").value;
    var display = { tz: tz, calendar: $("calendar").value, fyStart: state.loadOpt.fyStart };
    var from = $("range-from").value ? D.fromInputValue($("range-from").value, tz) : null;
    var to = $("range-to").value ? D.fromInputValue($("range-to").value, tz) + 59999 : null;
    var ys = [];
    colsOfType(["number"]).forEach(function (c) {
      if (c.name !== x && state.yChecked.has(c.name)) {
        ys.push({ name: c.name, right: state.yRight.has(c.name), color: numericColorIndex(c.name) });
      }
    });
    var chartType = currentChartType();
    var agg = $("agg").value;
    var hist = chartType === "histogram";
    var usesRight = !hist && chartType !== "pie" && ys.some(function (y) { return y.right; });
    var rangeCol = periodCol();
    if (!rangeCol) from = to = null;
    var mixable = chartType !== "scatter";
    return {
      chartType: chartType,
      chartTypeRight: usesRight && mixable ? $("chart-type-right").value : null,
      usesRight: usesRight,
      aggRight: usesRight ? $("agg-right").value : null,
      x: x,
      ys: ys,
      split: $("split-col").value || null,
      size: chartType === "scatter" ? $("size-col").value || null : null,
      agg: agg,
      bucket: $("bucket").value,
      from: from,
      to: to,
      rangeCol: rangeCol,
      histogram: hist ? Object.assign(binOpts("hist"), {
        start: numOrNull($("hist-start").value),
        cumulative: $("hist-cum").checked,
        mean: $("hist-mean").checked,
        median: $("hist-median").checked,
        color: numericColorIndex(x),
      }) : null,
      filters: state.filters.filter(isFilterActive).map(function (f) {
        return { col: f.col, kind: f.kind, values: f.values && f.values.slice(), min: f.min, max: f.max };
      }),
      display: display,
      dataTz: state.loadOpt.tz,
      labels: {
        title: $("chart-title").value,
        subtitle: $("chart-subtitle").value,
        xTitle: $("x-title").value,
        yTitle: $("y-title").value,
        y2Title: $("y2-title").value,
        note: $("chart-note").value,
        source: $("chart-source").value,
      },
      annotations: state.annotations.map(function (n) { return Object.assign({}, n); }),
      colors: Object.assign({}, state.colors),
      beginAtZero: $("begin-zero").checked,
      showPoints: $("show-points").checked,
      analysis: {
        quadrant: $("show-quadrant").checked,
        correlation: $("show-corr").checked,
        regression: $("show-trend").checked,
      },
      legend: $("legend-pos").value,
      gapFactor: parseFloat($("gap-factor").value) || 0,
    };
  }

  function numOrNull(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : null;
  }

  /* ---------- ヒストグラムの階級の欄(メインは hist-*、分布パネルは dist-*) ---------- */

  function binOpts(p) {
    var rule = $(p + "-rule").value;
    var v = parseFloat($(p + "-value").value);
    var yMode = (document.querySelector('input[name="' + p + 'Y"]:checked') || {}).value || "count";
    return {
      rule: rule,
      count: rule === "count" && v >= 1 ? v : null,
      width: rule === "width" && v > 0 ? v : null,
      yMode: yMode,
    };
  }

  /** 階級数・階級幅の欄: 指定するときだけ入力でき、自動の間は計算した値を placeholder に出す */
  function syncBinValue(p, res) {
    var rule = $(p + "-rule").value;
    var input = $(p + "-value");
    var manual = rule === "count" || rule === "width";
    input.disabled = !manual;
    if (!manual) input.value = "";
    $(p + "-value-label").textContent = rule === "count" ? "階級数(目安)" : "階級幅";
    input.step = rule === "count" ? "1" : "any";
    input.min = rule === "count" ? "1" : "0";
    var h = res && res.histogram;
    if (h) input.placeholder = rule === "count" ? String(h.bins.length) : String(h.width);
  }

  /** 決め方を変えたら、いまの階級数・階級幅を入れておく(そこから調整できるように) */
  function onRuleChange(p, res) {
    var rule = $(p + "-rule").value;
    var input = $(p + "-value");
    input.value = "";
    var h = res && res.histogram;
    if (h && rule === "count") input.value = h.bins.length;
    else if (h && rule === "width") input.value = h.width;
    syncBinValue(p, res);
  }

  function histMeta(h) {
    var r = h.rule === "count" || h.rule === "width" ? H.RULE_LABEL[h.rule]
      : (h.rule === "auto" ? "自動: " : "") + H.RULE_LABEL[h.ruleUsed];
    return "・階級幅 " + V.fmtNum(h.width) + "・" + h.bins.length + " 階級(" + r + ")";
  }

  /* ---------- 描画 ---------- */

  var renderTimer = null;
  function scheduleRender(delay) {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(renderChart, delay === undefined ? 120 : delay);
  }

  /** 待っている描画があれば、いま済ませる(履歴に変更を残してから次の操作をするため) */
  function flushRender() {
    if (renderTimer !== null) { clearTimeout(renderTimer); renderChart(); }
    clearTimeout(recordTimer);
    recordHistory();
  }

  /** 描画し、設定を履歴に残す */
  function renderChart() {
    clearTimeout(renderTimer);
    renderTimer = null;
    if (!state.table || $("viz-section").hidden) return;
    setStatus("");
    drawChart();
    syncZoomButton();
    updateLabelsBadge();
    recordHistory();
  }

  function onSettingsChange() {
    updateFilterBadge();
    scheduleRender();
  }

  function destroyChart() {
    if (state.chart) { state.chart.destroy(); state.chart = null; }
  }

  function showEmpty(msg) {
    destroyChart();
    state.lastRes = null;
    var e = $("chart-empty");
    e.hidden = false;
    e.textContent = msg;
    $("chart").hidden = true;
    $("chart-meta").textContent = "";
    $("chart-notes").textContent = "";
    $("summary-rows").textContent = "";
    setToolbarEnabled(false);
    setNoteMode(false);
    renderNoteList();
    renderColorList([]);
    renderAnalysis(null, null);
  }

  function setToolbarEnabled(on) {
    ["btn-save", "btn-png", "btn-svg", "btn-csv", "btn-copy", "btn-note-mode"].forEach(function (id) { $(id).disabled = !on; });
    if (!on) closeSaveMenu();
    $("btn-save-project").disabled = !state.table;
  }

  function drawChart() {
    var cfg = readConfig();
    syncDependentFields(cfg);
    renderDist(cfg);
    var res;
    try {
      res = T.build({ cols: state.cols, mat: state.mat, rowCount: state.table.rows.length }, cfg);
    } catch (err) {
      console.error(err);
      showEmpty("グラフを作成できませんでした: " + (err && err.message || err));
      return;
    }
    if (res.error) { showEmpty(res.error); return; }
    if (!res.rowsUsed || !res.pointCount) { showEmpty("表示できるデータがありません。絞り込み条件や列の型を確認してください。"); return; }

    $("chart-empty").hidden = true;
    $("chart").hidden = false;
    // 横軸が変わらない描き直し(色・タイトルなど)では、拡大した範囲を保つ
    var view = viewKey(cfg);
    var range = state.zoomKey === view && isZoomed() ? { min: state.chart.scales.x.min, max: state.chart.scales.x.max } : null;
    destroyChart();
    cfg.onViewChange = syncZoomButton;
    var out;
    try {
      out = V.render($("chart"), res, cfg);
    } catch (err) {
      console.error(err);
      showEmpty("グラフを描画できませんでした: " + (err && err.message || err));
      return;
    }
    state.chart = out.chart;
    state.zoomKey = view;
    if (range) state.chart.zoomScale("x", range, "none");
    state.lastRes = res;
    state.lastCfg = cfg;
    setToolbarEnabled(true);
    $("btn-note-mode").disabled = cfg.chartType === "pie";
    setNoteMode(state.noteMode && cfg.chartType !== "pie");
    renderNoteList();
    renderColorList(out.items || []);

    // メタ情報・注意書き
    var meta = "対象 " + res.rowsUsed.toLocaleString("ja-JP") + " / " + res.rowsTotal.toLocaleString("ja-JP") + " 行";
    if (res.xGran) meta += "・" + D.GRAN_LABEL[res.xGran] + "単位";
    meta += aggText(res);
    if (res.histogram) {
      meta += histMeta(res.histogram);
      syncBinValue("hist", res);
    }
    if (res.pointCount > 4000 && (cfg.chartType === "line" || cfg.chartType === "area")) meta += "・点が多いため間引いて描画";
    $("chart-meta").textContent = meta;

    var notes = res.notes.concat(out.notes);
    if (res.rowsFiltered) notes.push("絞り込みの条件に当てはまらない " + res.rowsFiltered.toLocaleString("ja-JP") + " 行は除外しています。");
    if (res.excludedX) notes.push("X 軸の値が空または解析できない " + res.excludedX.toLocaleString("ja-JP") + " 行は除外しています。");
    var ul = $("chart-notes");
    ul.textContent = "";
    notes.forEach(function (n) { ul.appendChild(el("li", null, n === T.NOTE_AUTO_SUM ? [n, avgButton()] : [n])); });
    renderHints(ul, cfg, res);

    renderSummary(res);
    renderAnalysis(out.analysis, res);
    $("chart").setAttribute("aria-label", describe(res, cfg, out.analysis));
    $("x-title").placeholder = out.axisTitles.x || "";
    $("y-title").placeholder = out.axisTitles.y || "";
    $("y2-title").placeholder = out.axisTitles.y2 || "";
  }

  /* ---------- 自動の判断の説明と、1 回で直すボタン(グラフの画像には入れない) ---------- */

  function hintButton(label, fn) {
    return el("button", { className: "dads-button app-hint-button", "data-type": "text", "data-size": "xs", type: "button", text: label, onclick: function () {
      fn();
      onSettingsChange();
      $("chart-notes").tabIndex = -1; // ボタンは描き直しで消えるので、フォーカスを近くに残す
      $("chart-notes").focus({ preventScroll: true });
    } });
  }

  function avgButton() {
    return hintButton("平均にする", function () {
      state.autoAgg = false;
      ["agg", "agg-right"].forEach(function (id) { if ($(id).value === "sum" || $(id).value === "none") $(id).value = "avg"; });
    });
  }

  function renderHints(ul, cfg, res) {
    if (state.autoAgg && cfg.agg === "sum" && ["histogram", "scatter", "pie"].indexOf(cfg.chartType) < 0) {
      var groups = cfg.split && state.mat[cfg.split] ? state.mat[cfg.split].values : null;
      if (cfg.bucket !== "raw" || hasDuplicates(state.mat[cfg.x].values, groups)) {
        ul.appendChild(el("li", null, ["「" + cfg.x + "」が同じ行が複数あるため、合計しています。", avgButton()]));
      }
    }
    if (["line", "area", "bar"].indexOf(cfg.chartType) < 0 || cfg.usesRight) return;
    var small = T.smallScaleYs(res.series);
    if (!small.length) return;
    ul.appendChild(el("li", null, [quoteList(small) + "は、ほかの列より値がとても小さく、変化を読み取りにくくなっています。", hintButton("右軸にする", function () {
      small.forEach(function (n) { state.yRight.add(n); });
      renderYList();
    })]));
  }

  /* ---------- 表示範囲(ズーム) ---------- */

  function isZoomed() {
    var c = state.chart;
    return !!(c && c.scales.x && c.isZoomedOrPanned && c.isZoomedOrPanned());
  }

  function syncZoomButton() { $("btn-reset-zoom").hidden = !isZoomed(); }

  /** 横軸の範囲に関わる設定。同じなら、描き直しても表示範囲を保てる */
  function viewKey(cfg) {
    var h = cfg.histogram;
    return JSON.stringify([cfg.chartType, cfg.x, cfg.bucket, cfg.from, cfg.to, cfg.rangeCol, cfg.filters, cfg.display.tz,
      h && [h.rule, h.count, h.width, h.start]]);
  }

  /* ---------- 元に戻す・やり直す ---------- */

  /** いまのグラフの設定。スナップショットに入らない、ヒストグラムにする前のコメントなども含める */
  function captureEntry() {
    return { chart: snapshot().chart, hidden: state.beforeHist ? state.beforeHist.annotations || [] : [], autoAgg: state.autoAgg };
  }
  function captureKey() { return JSON.stringify(captureEntry()); }

  function applyEntry(e) {
    applyChart({ chart: e.chart }, []);
    if (state.beforeHist) state.beforeHist.annotations = e.hidden;
    state.autoAgg = e.autoAgg;
  }

  function resetHistory() {
    state.history = { list: [], pos: -1, restoring: false };
    syncHistoryButtons();
  }

  function syncHistoryButtons() {
    var h = state.history;
    $("btn-undo").disabled = h.pos <= 0;
    $("btn-redo").disabled = h.pos >= h.list.length - 1;
  }

  /** 設定が変わっていれば履歴に積む。同じ欄への続けての入力は 1 回分にまとめる(by は省略時、入力中の欄) */
  function recordHistory(by) {
    if (!state.good) return;
    var h = state.history;
    var key = captureKey();
    if (state.initialKey === null) state.initialKey = key;
    if (state.savedWork === null) state.savedWork = workKey();
    var top = h.list[h.pos];
    if (h.restoring) { // 戻した結果をそのまま今の位置に置く
      h.restoring = false;
      h.list[h.pos] = { key: key, by: null };
    } else if (!top || top.key !== key) {
      var a = document.activeElement;
      by = by || (isTextField(a) ? a.id : null);
      h.list.length = h.pos + 1;
      if (top && by && top.by === by) h.pos--;
      h.list[++h.pos] = { key: key, by: by || null };
      h.list.length = h.pos + 1;
      if (h.list.length > HISTORY_MAX + 1) { h.list.shift(); h.pos--; }
    }
    syncHistoryButtons();
  }

  var recordTimer = null;
  function recordSoon() {
    clearTimeout(recordTimer);
    recordTimer = setTimeout(recordHistory, 300);
  }

  function isTextField(e) {
    return !!e && (e.tagName === "TEXTAREA" || e.tagName === "INPUT" && ["checkbox", "radio", "button", "color", "file"].indexOf(e.type) < 0);
  }

  function moveHistory(step) {
    if (!state.good) return;
    flushRender();
    var h = state.history;
    if (h.pos + step < 0 || h.pos + step >= h.list.length) return;
    closeColorPicker();
    h.pos += step;
    h.restoring = true;
    applyEntry(JSON.parse(h.list[h.pos].key));
    renderChart();
    setStatus(step < 0 ? "元に戻しました" : "やり直しました");
  }

  /** 作り直すのに手間のかかる設定(タイトルなどの文字・コメント・絞り込み・色)。離脱の確認に使う */
  function workKey() {
    var c = snapshot().chart;
    return JSON.stringify([c.labels, c.annotations, c.filters.filter(isFilterActive), c.range, c.colors, state.beforeHist && state.beforeHist.annotations]);
  }

  function hookHistory() {
    $("btn-undo").addEventListener("click", function () { moveHistory(-1); });
    $("btn-redo").addEventListener("click", function () { moveHistory(1); });
    document.addEventListener("keydown", function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing || isTextField(e.target) || $("save-dialog").open) return;
      var k = e.key.toLowerCase();
      if (k !== "z" && k !== "y" || !state.good) return;
      e.preventDefault();
      moveHistory(k === "y" || e.shiftKey ? 1 : -1);
    });
    // 欄を離れたら、次の入力は別の 1 回にする
    document.addEventListener("focusout", function (e) {
      if (!isTextField(e.target) || !state.good) return;
      var by = e.target.id;
      setTimeout(function () {
        flushRender();
        state.history.list.forEach(function (x) { if (x.by === by) x.by = null; });
      }, 0);
    });
    window.addEventListener("beforeunload", function (e) {
      if (!state.good || state.savedWork === null || workKey() === state.savedWork) return;
      e.preventDefault();
      e.returnValue = ""; // 古いブラウザ向け
    });
  }

  function updateLabelsBadge() {
    var b = $("labels-badge");
    b.textContent = "";
    if (LABEL_INPUTS.some(function (id) { return $(id).value.trim(); })) {
      b.appendChild(el("span", { className: "dads-chip-label", "data-style": "filled-1", "data-color": "blue", text: "入力あり" }));
    }
  }

  /** 右軸の種類・軸名の入力欄を、いまの設定で意味があるときだけ表示する */
  function syncDependentFields(cfg) {
    var pie = cfg.chartType === "pie";
    var hist = cfg.chartType === "histogram";
    $("right-type-field").hidden = !cfg.chartTypeRight;
    $("size-field").hidden = cfg.chartType !== "scatter";
    $("agg-label").textContent = cfg.chartTypeRight ? "集計(左軸)" : "集計";
    $("axis-title-fields").hidden = pie;
    $("y2-title-field").hidden = pie || (hist ? !cfg.histogram.cumulative : !cfg.usesRight);
    // ヒストグラムは X の列 1 つの度数分布。Y 列・集計は使わない
    $("hist-fields").hidden = !hist;
    $("y-field").hidden = hist;
    $("agg-fields").hidden = hist;
    $("agg-help").hidden = hist;
    $("x-col-label").textContent = hist ? "分布を見る列(横軸)" : "X 軸(横軸)";
    $("x-col-help").textContent = hist ? "数値の列を選びます。横軸に階級、縦軸に度数を描きます" : "日時の列を選ぶと時系列グラフになります";
    $("split-help").textContent = hist ? "カテゴリ列の値ごとに分布を分けて重ねます" : "カテゴリ列の値ごとに線・棒を分けます";
    ["begin-zero", "show-points", "gap-factor"].forEach(function (id) { $(id).disabled = hist; });
    syncAnalysisFields(cfg);
  }

  // 分析のチェックボックスと、その説明文の id・表示名
  var ANALYSIS_FIELDS = [
    ["quadrant", "show-quadrant", "quadrant-help", "四象限マトリクス"],
    ["correlation", "show-corr", "corr-help", "相関係数"],
    ["regression", "show-trend", "trend-help", "回帰直線"],
  ];

  /**
   * 描けない分析は押せなくし、説明文を理由に差し替える(チェックは残し、種類を戻せば効く)。
   * チェックが入ったまま描けないものは、分析の欄の先頭に書く
   */
  function syncAnalysisFields(cfg) {
    var x = state.cols[cfg.x];
    var av = A.availability({ chartType: cfg.chartType, chartTypeRight: cfg.chartTypeRight, xType: x ? x.type : null });
    var off = [];
    ANALYSIS_FIELDS.forEach(function (f) {
      var a = av[f[0]], box = $(f[1]), help = $(f[2]);
      if (help.dataset.text == null) help.dataset.text = help.textContent;
      box.disabled = !a.ok;
      help.textContent = a.ok ? help.dataset.text : "このグラフでは使えません: " + a.reason;
      help.classList.toggle("app-check-help--off", !a.ok);
      if (!a.ok && box.checked) off.push("「" + f[3] + "」は表示されません(" + a.reason + ")");
    });
    var w = $("analysis-warning");
    w.textContent = off.length ? "チェック中の" + off.join("。") + "。" : "";
    w.hidden = !off.length;
  }

  /** 集計の表示(左右で違えば軸ごとに書く)。集計なしの軸は書かない */
  function aggText(res) {
    var l = res.agg, r = res.aggRight;
    if (l && r && l !== r) {
      return ["左軸", "右軸"].map(function (side, i) {
        var a = i ? r : l;
        return "・" + side + " " + (a === "none" ? "集計なし" : T.AGG_LABEL[a]);
      }).join("");
    }
    var a = l || r;
    return a && a !== "none" ? "・" + T.AGG_LABEL[a] : "";
  }

  function describe(res, cfg, an) {
    function label(list, v) { return list.filter(function (t) { return t[0] === v; })[0][1]; }
    var title = cfg.labels.title.trim();
    if (res.histogram) return (title ? title + "。" : "") + describeHist(res);
    var s = (title ? title + "。" : "") + label(CHART_TYPES, cfg.chartType) + "グラフ";
    if (cfg.chartTypeRight) s += "(右軸は" + label(RIGHT_TYPES, cfg.chartTypeRight) + ")";
    s += aggText(res).replace(/・/g, "、").replace(/^、/, "。集計: ");
    s += "。横軸: " + res.xName + "。";
    if (res.size) s += "点の大きさ: " + res.size.name + "。";
    s += res.series.map(function (x) {
      return x.label + "(最小 " + V.fmtNum(x.summary.min) + "、最大 " + V.fmtNum(x.summary.max) + "、平均 " + V.fmtNum(x.summary.avg) + ")";
    }).join("、");
    if (an) {
      var parts = [];
      res.series.forEach(function (x, i) {
        var r = an.series[i];
        if (r.r !== null) parts.push(x.label + "の相関係数 " + r.r.toFixed(3));
        if (r.fit) parts.push(x.label + "の回帰直線の傾き " + fmtSmall(r.fit.slope * an.slopeUnit.factor) + (an.slopeUnit.label ? "(" + an.slopeUnit.label + ")" : ""));
      });
      if (an.quadrant) parts.push("X の平均 " + V.fmtNum(an.quadrant.mx) + "、Y の平均 " + V.fmtNum(an.quadrant.my) + " で四象限に分割");
      if (parts.length) s += "。" + parts.join("、");
    }
    return s + "。数値は下の要約表にもあります。";
  }

  /** 傾きなど小さくなりうる値。3 桁に丸めると 0 になる値は指数で表す */
  function fmtSmall(v) {
    return v !== 0 && Math.abs(v) < 0.001 ? v.toExponential(2) : V.fmtNum(v);
  }

  /** 分析の結果の表(相関係数・回帰直線・四象限の点数)。分析が OFF なら隠す */
  function renderAnalysis(an, res) {
    var shown = !!(an && an.any);
    $("analysis-section").hidden = !shown;
    $("analysis-rows").textContent = "";
    $("quadrant-rows").textContent = "";
    if (!shown) return;
    var hasR = an.series.some(function (r) { return r.r !== null; });
    var hasFit = an.series.some(function (r) { return r.fit; });
    $("analysis-table-wrap").hidden = !hasR && !hasFit;
    $("analysis-col-r").hidden = !hasR;
    ["analysis-col-slope", "analysis-col-intercept", "analysis-col-r2"].forEach(function (id) { $(id).hidden = !hasFit; });
    $("analysis-col-slope").textContent = "傾き" + (an.slopeUnit.label ? "(" + an.slopeUnit.label + ")" : "");
    // 時間軸の切片(1970 年の値)には意味がないので、最初の点の位置での値を出す
    var isTime = res.xKind === "time";
    $("analysis-col-intercept").textContent = isTime ? "始点での値" : "切片";
    function num(v, digits) {
      return v === null || v === undefined ? "—" : digits ? v.toFixed(digits) : fmtSmall(v);
    }
    res.series.forEach(function (s, i) {
      var r = an.series[i], f = r.fit;
      var sw = el("span", { className: "app-swatch", "aria-hidden": "true" });
      sw.style.background = V.seriesColor(s);
      var cells = [
        el("th", { scope: "row" }, [sw, " " + s.label + (s.axis === "y2" ? "(右軸)" : "")]),
        el("td", { className: "app-num", text: s.summary.count.toLocaleString("ja-JP") }),
      ];
      var rc = el("td", { className: "app-num", text: num(r.r, 3) });
      rc.hidden = !hasR;
      cells.push(rc);
      [f ? f.slope * an.slopeUnit.factor : null, f ? (isTime ? f.slope * f.x0 + f.intercept : f.intercept) : null, f ? f.r2 : null].forEach(function (v, k) {
        var td = el("td", { className: "app-num", text: num(v, k === 2 ? 3 : 0) });
        td.hidden = !hasFit;
        cells.push(td);
      });
      $("analysis-rows").appendChild(el("tr", null, cells));
    });
    var q = an.quadrant;
    $("quadrant-wrap").hidden = !q;
    if (q) {
      $("quadrant-rows").appendChild(el("tr", null, [V.fmtNum(q.mx), V.fmtNum(q.my)].concat(q.counts.map(function (c) {
        return c.toLocaleString("ja-JP") + " 点";
      })).map(function (t) { return el("td", { className: "app-num", text: t }); })));
      $("quadrant-online").hidden = !q.onLine;
      $("quadrant-online").textContent = "平均線の上にある " + q.onLine.toLocaleString("ja-JP") + " 点は、どの象限にも数えていません。";
    }
    var help = [];
    if (hasFit && res.labels) help.push("回帰直線は、X 軸の項目を左から 0, 1, 2 … と番号にして計算しています。");
    if (hasFit && res.xKind === "time") help.push("傾きは X が 1 日進むごとの Y の増減です。");
    if (hasR) help.push("相関係数 r は -1 から 1 の値で、1 に近いほど右上がり、-1 に近いほど右下がりの直線的な関係が強いことを示します。");
    $("analysis-help").textContent = help.join("");
    $("analysis-help").hidden = !help.length;
  }

  function headRow(thead, cols) {
    thead.textContent = "";
    thead.appendChild(el("tr", null, cols.map(function (c, i) {
      return el("th", { className: "dads-table__col-header" + (i ? " app-num" : ""), scope: "col", text: c });
    })));
  }

  function swatch(color) {
    var sw = el("span", { className: "app-swatch", "aria-hidden": "true" });
    if (color) sw.style.background = color; else sw.hidden = true;
    return sw;
  }

  function renderSummary(res) {
    var tbody = $("summary-rows");
    tbody.textContent = "";
    var hist = !!res.histogram;
    $("summary-heading").textContent = hist ? "要約統計量" : "系列ごとの要約";
    $("summary-help").hidden = !hist;
    $("summary-help").textContent = hist ? STATS_HELP : "";
    if (hist) { fillStatsTable($("summary-head"), tbody, res); return; }
    headRow($("summary-head"), ["系列", "点数", "最小", "最大", "平均", "最新", "分布"]);
    var pie = state.lastCfg.chartType === "pie";
    res.series.forEach(function (s) {
      var c = state.cols[s.yName];
      var btn = c && c.type === "number" ? el("button", {
        className: "dads-button", "data-type": "text", "data-size": "xs", type: "button", text: "分布を見る",
        "aria-label": "「" + s.yName + "」の分布を見る", onclick: function () { openDist(s.yName); },
      }) : null;
      tbody.appendChild(el("tr", null, [
        el("th", { scope: "row" }, [swatch(pie ? null : V.seriesColor(s)), " " + s.label + (s.axis === "y2" ? "(右軸)" : "")]),
        el("td", { className: "app-num", text: s.summary.count.toLocaleString("ja-JP") }),
        el("td", { className: "app-num", text: V.fmtNum(s.summary.min) }),
        el("td", { className: "app-num", text: V.fmtNum(s.summary.max) }),
        el("td", { className: "app-num", text: V.fmtNum(s.summary.avg) }),
        el("td", { className: "app-num", text: V.fmtNum(s.summary.last) }),
        el("td", { className: "app-num app-summary-dist" }, [btn]),
      ]));
    });
  }

  var STATS_HELP = "標準偏差は n−1 で割った値(標本標準偏差)、四分位数は線形補間で求めています。";

  /** ヒストグラムの要約統計量の表(グループごと。分けていれば「全体」の行も) */
  function fillStatsTable(thead, tbody, res) {
    var h = res.histogram;
    headRow(thead, ["系列", "件数", "平均", "標準偏差", "最小", "第 1 四分位", "中央値", "第 3 四分位", "最大", "歪度"]);
    tbody.textContent = "";
    function row(label, color, st) {
      tbody.appendChild(el("tr", null, [el("th", { scope: "row" }, [swatch(color), " " + label])].concat(
        [st.n.toLocaleString("ja-JP")].concat([st.mean, st.sd, st.min, st.q1, st.median, st.q3, st.max, st.skew].map(V.fmtNum))
          .map(function (t) { return el("td", { className: "app-num", text: t }); }))));
    }
    h.groups.forEach(function (g, i) { row(g.label, V.seriesColor(res.series[i]), g.stats); });
    if (h.groups.length > 1) row("全体", null, h.total);
  }

  function describeHist(res) {
    var h = res.histogram;
    return "ヒストグラム。対象: " + res.xName + "。階級幅 " + V.fmtNum(h.width) + "、" + h.bins.length + " 階級。" +
      h.groups.map(function (g) {
        var st = g.stats;
        return g.label + "(件数 " + st.n.toLocaleString("ja-JP") + "、平均 " + V.fmtNum(st.mean) + "、中央値 " + V.fmtNum(st.median) +
          "、標準偏差 " + V.fmtNum(st.sd) + ")";
      }).join("、");
  }

  /* ---------- 分布パネル(メインのグラフとは別に描くヒストグラム) ---------- */

  function fillDistCols(col) {
    fillSelect($("dist-col"), colsOfType(["number"]).map(function (c) { return [c.name, c.name]; }), col);
  }

  function openDist(col) {
    var first = !state.dist;
    state.dist = { col: col };
    fillDistCols(col);
    if (first) $("dist-overlay").checked = !!$("split-col").value;
    $("dist-panel").hidden = false;
    renderDist();
    $("dist-panel").scrollIntoView({ block: "nearest" });
    $("dist-col").focus({ preventScroll: true });
  }

  function closeDist() {
    state.dist = null;
    if (state.distChart) { state.distChart.destroy(); state.distChart = null; }
    state.distRes = state.distCfg = null;
    $("dist-panel").hidden = true;
  }

  /** 分布パネルの設定。行の絞り込み・期間・系列の分割・色はメインのグラフに合わせる */
  function distConfig(main) {
    var col = state.dist.col;
    return {
      chartType: "histogram",
      x: col,
      split: $("dist-overlay").checked ? main.split : null,
      filters: main.filters,
      from: main.from,
      to: main.to,
      rangeCol: main.rangeCol,
      display: main.display,
      colors: main.colors,
      histogram: Object.assign(binOpts("dist"), {
        mean: $("dist-mean").checked, median: $("dist-median").checked, cumulative: false, color: numericColorIndex(col),
      }),
      labels: {},
      annotations: [],
      legend: "top",
    };
  }

  function renderDist(main) {
    if (!state.dist || !state.table) return;
    var col = state.cols[state.dist.col];
    if (!col || col.type !== "number") { closeDist(); return; }
    setStatus("", false, "dist-status");
    var cfg = distConfig(main || readConfig());
    if (state.distChart) { state.distChart.destroy(); state.distChart = null; }
    state.distRes = null;
    $("dist-notes").textContent = "";
    $("dist-stats").textContent = "";
    var res;
    try {
      res = T.build({ cols: state.cols, mat: state.mat, rowCount: state.table.rows.length }, cfg);
    } catch (err) {
      console.error(err);
      res = { error: "分布を作成できませんでした: " + (err && err.message || err) };
    }
    var ok = !res.error && res.rowsUsed;
    ["dist-to-main", "dist-png", "dist-csv"].forEach(function (id) { $(id).disabled = !ok; });
    $("dist-empty").hidden = !!ok;
    $("dist-chart").hidden = !ok;
    if (!ok) {
      $("dist-empty").textContent = res.error || "表示できるデータがありません。絞り込みの条件を確認してください。";
      $("dist-meta").textContent = "";
      $("dist-stats-head").textContent = "";
      return;
    }
    var out = V.render($("dist-chart"), res, cfg);
    state.distChart = out.chart;
    state.distRes = res;
    state.distCfg = cfg;
    syncBinValue("dist", res);
    $("dist-meta").textContent = "対象 " + res.rowsUsed.toLocaleString("ja-JP") + " 行" + histMeta(res.histogram);
    var notes = res.notes.slice();
    if (res.rowsFiltered) notes.push("絞り込みの条件に当てはまらない " + res.rowsFiltered.toLocaleString("ja-JP") + " 行は除外しています。");
    if (res.excludedX) notes.push("「" + res.xName + "」が空または数値でない " + res.excludedX.toLocaleString("ja-JP") + " 行は除外しています。");
    notes.forEach(function (n) { $("dist-notes").appendChild(el("li", { text: n })); });
    fillStatsTable($("dist-stats-head"), $("dist-stats"), res);
    $("dist-chart").setAttribute("aria-label", describeHist(res));
  }

  /** 分布パネルの設定で、メインのグラフをヒストグラムにする */
  function distToMain() {
    if (!state.dist) return;
    var col = state.dist.col;
    var overlay = $("dist-overlay").checked;
    var wasHist = isHist();
    document.querySelector('input[name="chartType"][value="histogram"]').checked = true;
    $("hist-rule").value = $("dist-rule").value;
    $("hist-value").value = $("dist-value").value;
    var y = (document.querySelector('input[name="distY"]:checked') || {}).value || "count";
    document.querySelector('input[name="histY"][value="' + y + '"]').checked = true;
    $("hist-mean").checked = $("dist-mean").checked;
    $("hist-median").checked = $("dist-median").checked;
    if (!wasHist) {
      enterHistogram(col);
      state.prevType = "histogram";
    } else if ($("x-col").value !== col) {
      $("x-col").value = col;
      clearNotes();
      onXChange(false, true);
    }
    if (!overlay) $("split-col").value = "";
    closeDist();
    onSettingsChange();
    $("chart").scrollIntoView({ block: "nearest" });
  }

  /* ---------- 表示項目の色 ---------- */

  /** 表示項目の色の一覧(描いた系列・円グラフのスライスごとに色見本のボタン) */
  function renderColorList(items) {
    var list = $("color-list");
    list.textContent = "";
    $("color-section").hidden = !items.length;
    items.forEach(function (it) {
      list.appendChild(el("li", { className: "app-color-item" }, [
        makeSwatchButton(it.key, it.color, it.label, it.auto),
        el("span", { className: "app-color-label", text: it.label }),
        state.colors[it.key] ? el("span", { className: "app-text-muted app-color-state", text: "(指定)" }) : null,
      ]));
    });
    closeColorPickerIfDetached();
  }

  /** 押すと色を選ぶポップオーバーを開く色見本 */
  function makeSwatchButton(key, hex, label, auto) {
    var b = el("button", {
      type: "button", className: "app-swatch app-swatch-button", dataset: { colorKey: key },
      "aria-haspopup": "dialog", "aria-expanded": "false",
      "aria-label": "「" + label + "」の色を変更(いまの色: " + colorName(hex) + ")",
      title: "色を変更",
    });
    b.style.background = hex;
    b.addEventListener("click", function (e) {
      e.stopPropagation();
      if (colorPop && colorPop.anchor === b) { closeColorPicker(); return; }
      openColorPicker(b, key, hex, label, auto);
    });
    return b;
  }

  function colorName(hex) {
    var i = V.PALETTE.indexOf(String(hex).toLowerCase());
    return i >= 0 ? V.PALETTE_NAMES[i] : String(hex);
  }

  var colorPop = null; // {node, anchor}

  function closeColorPicker(focusBack) {
    if (!colorPop) return;
    var p = colorPop;
    colorPop = null;
    p.node.remove();
    p.anchor.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onColorPopOutside, true);
    document.removeEventListener("keydown", onColorPopKey, true);
    document.removeEventListener("scroll", onColorPopScroll, true);
    window.removeEventListener("resize", onColorPopScroll);
    if (focusBack && document.body.contains(p.anchor)) p.anchor.focus();
  }

  function onColorPopOutside(e) {
    if (colorPop && !colorPop.node.contains(e.target) && e.target !== colorPop.anchor) closeColorPicker();
  }

  /**
   * スクロール(設定欄の中のスクロールも含む)・ウィンドウの大きさの変更で閉じる。
   * ポップオーバーは body に置いた絶対配置なので、設定欄だけがスクロールすると位置がずれ、
   * 下に来たラベルの入力欄などをクリックしたつもりで「自動に戻す」や別の色を押してしまうため
   */
  function onColorPopScroll(e) {
    if (colorPop && !(e && e.target && e.target.nodeType === 1 && colorPop.node.contains(e.target))) closeColorPicker();
  }

  /** 再描画で開いたときの色見本がなくなったら閉じる */
  function closeColorPickerIfDetached() {
    if (colorPop && !document.body.contains(colorPop.anchor)) closeColorPicker();
  }

  function onColorPopKey(e) {
    if (e.key === "Escape" && colorPop) { e.preventDefault(); e.stopPropagation(); closeColorPicker(true); }
  }

  function setItemColor(key, hex) {
    if (hex) state.colors[key] = hex.toLowerCase(); else delete state.colors[key];
    // Y 列一覧の色見本も合わせる
    // キーに含む \u0000 は CSS.escape で U+FFFD になり、属性セレクタで探せないので dataset で比べる
    var yb = Array.prototype.filter.call($("y-list").querySelectorAll("[data-color-key]"), function (b) {
      return b.dataset.colorKey === key;
    })[0];
    if (yb) {
      var name = key.slice(2);
      yb.style.background = state.colors[key] || V.color(numericColorIndex(name));
    }
    scheduleRender(0);
  }

  /** 色を選ぶポップオーバー: パレット 8 色・任意の色・自動に戻す */
  function openColorPicker(anchor, key, hex, label, auto) {
    closeColorPicker();
    var cur = String(state.colors[key] || "").toLowerCase();
    var grid = el("div", { className: "app-color-grid", role: "group", "aria-label": "パレットの色" });
    V.PALETTE.forEach(function (c, i) {
      var b = el("button", {
        type: "button", className: "app-color-choice", "aria-pressed": cur === c ? "true" : "false",
        "aria-label": V.PALETTE_NAMES[i], title: V.PALETTE_NAMES[i],
        onclick: function () { setItemColor(key, c); closeColorPicker(true); },
      });
      b.style.background = c;
      grid.appendChild(b);
    });
    var custom = el("input", { type: "color", className: "app-color-input", id: "color-pop-input", value: cur || hex || auto || "#3460fb" });
    custom.addEventListener("change", function () { setItemColor(key, custom.value); closeColorPicker(true); });
    var reset = el("button", {
      className: "dads-button", "data-type": "text", "data-size": "xs", type: "button", text: "自動に戻す",
      disabled: !state.colors[key],
      onclick: function () { setItemColor(key, null); closeColorPicker(true); },
    });
    var node = el("div", { className: "app-color-pop", role: "dialog", "aria-label": "「" + label + "」の色" }, [
      el("p", { className: "app-color-pop-title", text: label }),
      grid,
      el("div", { className: "app-color-pop-row" }, [
        el("label", { className: "app-color-custom", for: "color-pop-input" }, [custom, "その他の色"]),
        reset,
      ]),
    ]);
    document.body.appendChild(node);
    var r = anchor.getBoundingClientRect();
    var w = node.offsetWidth;
    var left = Math.min(Math.max(8, r.left + window.scrollX), window.scrollX + document.documentElement.clientWidth - w - 8);
    node.style.left = left + "px";
    // スクロールすると閉じるので、下に収まらなければ色見本の上に開く
    var h = node.offsetHeight;
    var below = r.bottom + 6 + h <= document.documentElement.clientHeight || r.top - 6 - h < 0;
    node.style.top = (below ? r.bottom + 6 : r.top - 6 - h) + window.scrollY + "px";
    anchor.setAttribute("aria-expanded", "true");
    colorPop = { node: node, anchor: anchor };
    document.addEventListener("pointerdown", onColorPopOutside, true);
    document.addEventListener("keydown", onColorPopKey, true);
    document.addEventListener("scroll", onColorPopScroll, true);
    window.addEventListener("resize", onColorPopScroll);
    var first = grid.querySelector('[aria-pressed="true"]') || grid.firstChild;
    first.focus({ preventScroll: true }); // フォーカスでスクロールすると、すぐに閉じてしまう
  }

  /** 列名を変えたとき、色のキーに含まれる列名を付け替える */
  function renameColorKeys(old, name) {
    var next = {};
    Object.keys(state.colors).forEach(function (k) {
      var p = k.split("\u0000");
      if ((p[0] === "y" || p[0] === "g" || p[0] === "p") && p[1] === old) p[1] = name;
      else if (p[0] === "s" && p[2] === old) p[2] = name;
      next[p.join("\u0000")] = state.colors[k];
    });
    state.colors = next;
  }

  /* ---------- グラフ上のコメント ---------- */

  function clearNotes() {
    state.annotations = [];
    renderNoteList();
    refreshNotes();
  }

  function findNote(id) {
    return state.annotations.filter(function (n) { return n.id === id; })[0] || null;
  }

  /** 集計をやり直さずに、コメントだけ描き直す(SVG 保存用の設定も合わせる) */
  function refreshNotes() {
    var copy = state.annotations.map(function (n) { return Object.assign({}, n); });
    if (state.lastCfg) state.lastCfg.annotations = copy;
    var c = state.chart;
    if (!c || !c.config.options.plugins.vizNotes) return;
    var hasRight = !!c.scales.y2;
    c.config.options.plugins.vizNotes.items = copy.map(function (n) {
      return Object.assign(n, { axis: n.axis === "y2" && hasRight ? "y2" : "y" });
    });
    c.update("none");
  }

  /** コメントの追加モード。モード中はドラッグでのパンを止める */
  function setNoteMode(on) {
    state.noteMode = !!on;
    var btn = $("btn-note-mode");
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("data-type", on ? "solid-fill" : "outline");
    btn.textContent = on ? "コメントの追加を終える" : "コメントを追加";
    $("chart").parentNode.classList.toggle("app-note-mode", !!on);
    $("chart-help").hidden = !!on;
    $("note-mode-help").hidden = !on;
    var c = state.chart;
    var zoom = c && c.config.options.plugins.zoom;
    if (zoom && zoom.pan && zoom.pan.enabled === !!on) {
      zoom.pan.enabled = !on;
      c.update("none");
    }
  }

  function notePosLabel(n) {
    var res = state.lastRes, cfg = state.lastCfg;
    var xs = n.x;
    if (res && res.xKind === "time" && typeof n.x === "number") xs = D.format(n.x, res.xGran || "second", cfg.display);
    else if (typeof n.x === "number") xs = V.fmtNum(n.x);
    return "X: " + xs + " / Y: " + V.fmtNum(n.y) + (n.axis === "y2" ? "(右軸)" : "");
  }

  function renderNoteList() {
    var list = $("note-list");
    list.textContent = "";
    $("note-section").hidden = !state.annotations.length;
    state.annotations.forEach(function (n, i) {
      var inputId = "note-text-" + n.id;
      var ta = el("textarea", {
        id: inputId, className: "dads-input-text__input app-input-full app-textarea", rows: "2",
        "aria-label": "コメント " + (i + 1) + " の文字", placeholder: "コメントの文字を入力",
        oninput: function () { n.text = ta.value; refreshNotes(); recordSoon(); },
      });
      ta.value = n.text;
      list.appendChild(el("li", { className: "app-note-item", dataset: { noteId: String(n.id) } }, [
        el("p", { className: "app-note-pos", text: (i + 1) + ". " + notePosLabel(n) }),
        el("span", { className: "dads-input-text" }, [ta]),
        el("button", {
          className: "dads-button", "data-type": "text", "data-size": "xs", type: "button", text: "削除",
          "aria-label": "コメント " + (i + 1) + " を削除",
          onclick: function () {
            state.annotations = state.annotations.filter(function (m) { return m !== n; });
            renderNoteList();
            refreshNotes();
            recordHistory();
          },
        }),
      ]));
    });
  }

  function addNoteAt(px, py) {
    var v = V.valueAt(state.chart, px, py);
    if (!v || v.x === undefined || v.x === null || isNaN(v.y)) return;
    var n = { id: ++state.noteSeq, x: v.x, y: v.y, axis: v.axis, text: "", dx: 60, dy: -56 };
    state.annotations.push(n);
    renderNoteList();
    refreshNotes();
    recordHistory("note-text-" + n.id); // 続けて書く文字と合わせて 1 回分にする
    var ta = $("note-text-" + n.id);
    if (ta) ta.focus();
  }

  /** キャンバス上の位置(Chart.js の座標) */
  function canvasPos(e) {
    var canvas = $("chart");
    var r = canvas.getBoundingClientRect();
    var c = state.chart;
    var sx = c && r.width ? c.width / r.width : 1;
    var sy = c && r.height ? c.height / r.height : 1;
    return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy };
  }

  function hookNoteEvents() {
    var canvas = $("chart");
    var drag = null;   // 吹き出しをドラッグ中 {note, sx, sy, dx0, dy0}
    var press = null;  // クリック判定用の押した位置
    var raf = 0;

    canvas.addEventListener("pointerdown", function (e) {
      if (!state.noteMode || !state.chart || e.button !== 0) return;
      var p = canvasPos(e);
      var n = findNote(V.noteAt(state.chart, p.x, p.y));
      if (n) {
        drag = { note: n, sx: p.x, sy: p.y, dx0: n.dx, dy0: n.dy };
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 捕捉できなくてもドラッグは続ける */ }
        e.preventDefault();
      } else {
        press = p;
      }
    });
    canvas.addEventListener("pointermove", function (e) {
      if (!state.noteMode || !state.chart) return;
      var p = canvasPos(e);
      if (!drag) {
        canvas.style.cursor = V.noteAt(state.chart, p.x, p.y) !== null ? "move" : "";
        return;
      }
      drag.note.dx = Math.round(drag.dx0 + p.x - drag.sx);
      drag.note.dy = Math.round(drag.dy0 + p.y - drag.sy);
      if (!raf) raf = requestAnimationFrame(function () { raf = 0; refreshNotes(); });
    });
    function end(e) {
      if (drag) {
        drag = null;
        recordHistory();
        if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
        return;
      }
      if (press && e.type === "pointerup" && state.noteMode && state.chart) {
        var p = canvasPos(e);
        if (Math.abs(p.x - press.x) < 5 && Math.abs(p.y - press.y) < 5) addNoteAt(p.x, p.y);
      }
      press = null;
    }
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);

    $("btn-note-mode").addEventListener("click", function () { setNoteMode(!state.noteMode); });
    $("note-clear").addEventListener("click", function () { clearNotes(); recordHistory(); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.noteMode) { canvas.style.cursor = ""; setNoteMode(false); }
    });
  }

  /* ---------- 出力 ---------- */

  function baseName() {
    return (state.file ? state.file.name.replace(/\.[^.]+$/, "") : "chart") || "chart";
  }

  function download(href, name, statusId) {
    var a = el("a", { href: href, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setStatus("ダウンロードを開始しました: " + name, false, statusId);
  }

  /** グラフの画像をクリップボードに入れる(https・file など、ブラウザが許す配置だけ) */
  function canCopyImage() {
    return !!(window.isSecureContext && navigator.clipboard && navigator.clipboard.write && window.ClipboardItem);
  }

  function copyImage() {
    if (!state.chart) return;
    var canvas = state.chart.canvas;
    // Safari は押した処理の中で write を呼ばないと拒むので、画像は Promise のまま渡す
    var png = new Promise(function (ok, ng) {
      canvas.toBlob(function (b) { if (b) ok(b); else ng(new Error("画像を作成できませんでした")); }, "image/png");
    });
    Promise.resolve().then(function () {
      return navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    }).then(function () {
      setStatus("画像をコピーしました");
    }, function (err) {
      console.error(err);
      setStatus("画像をコピーできませんでした。グラフを右クリックしてコピーするか、「PNG保存」を使ってください。", true);
    });
  }

  function openSaveMenu() {
    $("save-menu").hidden = false;
    $("btn-save").setAttribute("aria-expanded", "true");
  }

  function closeSaveMenu(focusBack) {
    if ($("save-menu").hidden) return;
    $("save-menu").hidden = true;
    $("btn-save").setAttribute("aria-expanded", "false");
    if (focusBack) $("btn-save").focus();
  }

  function hookSaveMenu() {
    var area = $("save-area");
    $("copy-item").hidden = !canCopyImage();
    $("copy-hint").hidden = canCopyImage();
    $("btn-save").addEventListener("click", function () { if ($("save-menu").hidden) openSaveMenu(); else closeSaveMenu(); });
    [["btn-png", savePNG], ["btn-svg", saveSVG], ["btn-csv", saveCSV], ["btn-copy", copyImage]].forEach(function (b) {
      $(b[0]).addEventListener("click", function () { closeSaveMenu(true); b[1](); });
    });
    document.addEventListener("pointerdown", function (e) { if (!area.contains(e.target)) closeSaveMenu(); });
    area.addEventListener("focusout", function (e) { if (e.relatedTarget && !area.contains(e.relatedTarget)) closeSaveMenu(); });
    area.addEventListener("keydown", function (e) { if (e.key === "Escape") { e.stopPropagation(); closeSaveMenu(true); } });
  }

  function savePNG() {
    if (!state.chart) return;
    download(state.chart.toBase64Image("image/png", 1), baseName() + "_chart.png");
  }

  function saveSVG() {
    if (!state.chart || !state.lastRes) return;
    var c = state.chart;
    var xRange = null;
    if (c.isZoomedOrPanned && c.isZoomedOrPanned() && c.scales.x) xRange = { min: c.scales.x.min, max: c.scales.x.max };
    var svg;
    try {
      svg = V.exportSVG(state.lastRes, state.lastCfg, { width: c.width, height: c.height, xRange: xRange });
    } catch (err) {
      console.error(err);
      setStatus("SVG を作成できませんでした: " + (err && err.message || err), true);
      return;
    }
    var blob = new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n' + svg], { type: "image/svg+xml;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    download(url, baseName() + "_chart.svg");
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function downloadCSV(table, name, statusId) {
    var blob = new Blob(["\uFEFF" + T.toCSV(table)], { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    download(url, name, statusId);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function saveCSV() {
    if (!state.lastRes) return;
    downloadCSV(T.toTable(state.lastRes, state.lastCfg.display), baseName() + "_chart_data.csv");
  }

  function distFileName(suffix) {
    return baseName() + "_" + String(state.dist.col).replace(/[\\/:*?"<>|\s]+/g, "_") + suffix;
  }

  function saveDistPNG() {
    if (!state.distChart) return;
    download(state.distChart.toBase64Image("image/png", 1), distFileName("_distribution.png"), "dist-status");
  }

  function saveDistCSV() {
    if (!state.distRes) return;
    downloadCSV(T.toTable(state.distRes, state.distCfg.display), distFileName("_frequency.csv"), "dist-status");
  }

  /* ---------- スナップショット(.miru.json) ---------- */

  // 「タイトル・ラベル」の欄と、スナップショットのキー
  var LABEL_KEYS = { "chart-title": "title", "chart-subtitle": "subtitle", "x-title": "xTitle", "y-title": "yTitle", "y2-title": "y2Title", "chart-note": "note", "chart-source": "source" };

  function rangeValue(id) {
    var v = $(id).value;
    return v ? D.fromInputValue(v, $("display-tz").value) : null;
  }

  /** いまの画面の設定を、スナップショットの形(データ・ハッシュを除く)にする */
  function snapshot() {
    var t = state.table;
    var book = state.file.book;
    var L = state.loadOpt;
    var labels = {};
    LABEL_INPUTS.forEach(function (id) { labels[LABEL_KEYS[id]] = $(id).value; });
    var b = state.beforeHist;
    return {
      savedAt: new Date().toISOString(),
      app: "miru",
      source: { name: state.file.name, size: state.file.size, sha256: null, columns: t.sourceColumns.slice() },
      data: null,
      load: {
        format: L.format, encoding: L.encoding,
        sheetName: book ? book.sheets[L.sheet].name : null, sheet: book ? L.sheet : null,
        header: L.header, headerRow: L.headerRow, dataRow: L.dataRow,
        colNames: L.colNames.map(function (n) { return n || null; }), tz: L.tz, fyStart: L.fyStart,
      },
      columns: state.defs.map(function (c) {
        return { index: c.index, source: t.sourceColumns[c.index], name: c.name, type: c.type, dtFormat: c.type === "datetime" ? c.dtFormat || null : null };
      }),
      chart: {
        chartType: currentChartType(),
        chartTypeRight: $("chart-type-right").value,
        x: $("x-col").value,
        ys: colsOfType(["number"]).filter(function (c) { return state.yChecked.has(c.name); })
          .map(function (c) { return { name: c.name, right: state.yRight.has(c.name) }; }),
        agg: $("agg").value,
        aggRight: $("agg-right").value,
        bucket: $("bucket").value,
        split: $("split-col").value || null,
        size: $("size-col").value || null,
        range: periodCol() ? { from: rangeValue("range-from"), to: rangeValue("range-to") } : { from: null, to: null },
        filters: state.filters.map(function (f) {
          return { col: f.col, kind: f.kind, values: f.values && f.values.slice(), min: f.min, max: f.max };
        }),
        histogram: {
          rule: $("hist-rule").value,
          value: numOrNull($("hist-value").value),
          yMode: (document.querySelector('input[name="histY"]:checked') || {}).value || "count",
          start: numOrNull($("hist-start").value),
          cumulative: $("hist-cum").checked,
          mean: $("hist-mean").checked,
          median: $("hist-median").checked,
        },
        display: { tz: $("display-tz").value, calendar: $("calendar").value },
        labels: labels,
        legend: $("legend-pos").value,
        beginAtZero: $("begin-zero").checked,
        showPoints: $("show-points").checked,
        gapFactor: parseFloat($("gap-factor").value) || 0,
        analysis: { quadrant: $("show-quadrant").checked, correlation: $("show-corr").checked, regression: $("show-trend").checked },
        colors: Object.assign({}, state.colors),
        annotations: state.annotations.map(function (n) { return { x: n.x, y: n.y, axis: n.axis, text: n.text, dx: n.dx, dy: n.dy }; }),
        beforeHist: b ? { x: b.x, agg: b.agg, aggRight: b.aggRight, bucket: b.bucket, split: b.split } : null,
      },
    };
  }

  function openSaveDialog() {
    if (!state.file || !state.table) return;
    $("save-size").textContent = "元のデータ「" + state.file.name + "」(" + fmtBytes(state.file.size) + ")を圧縮して入れます。";
    $("save-dialog").returnValue = ""; // Esc で閉じると前回の値が残り、保存したことになるため
    $("save-dialog").showModal();
  }

  /** スナップショットを書き出す。データファイルを圧縮して必ず同梱する */
  function saveProject() {
    if (!state.file || !state.table) return;
    flushRender();
    var p = snapshot();
    var file = state.file;
    var work = workKey();
    var big = file.size >= LOADING_MIN_BYTES;
    if (big) showLoading("スナップショットを作成しています…(" + file.name + "、" + fmtBytes(file.size) + ")");
    Promise.all([J.sha256(file.buf), J.encodeData(file.buf)]).then(function (r) {
      p.source.sha256 = r[0];
      p.data = r[1];
      var blob = new Blob([J.serialize(p)], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      download(url, baseName() + J.EXT);
      if (state.file === file) state.savedWork = work;
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }).catch(function (err) {
      console.error(err);
      setStatus("スナップショットを作成できませんでした: " + (err && err.message || err), true);
    }).then(function () { if (big) hideLoading(); });
  }

  /** スナップショットを開く。データがあればそれを、なければ次に選ばれるデータファイルを待つ */
  function openProject(file, buf) {
    var r;
    try {
      r = J.parse(new TextDecoder("utf-8").decode(buf));
    } catch (err) {
      hideLoading();
      resetAll();
      showBanner("error", "スナップショットを読み込めません", [String(err && err.message || err)]);
      return;
    }
    var p = r.project;
    if (!p.data) {
      hideLoading();
      waitForData(p, file.name, r.warnings);
      return;
    }
    state.pendingProject = null;
    showLoading("スナップショットのデータを展開しています…(" + file.name + "、" + fmtBytes(file.size) + ")");
    J.decodeData(p.data).then(function (dbuf) {
      return J.sha256(dbuf).then(function (h) {
        var warnings = r.warnings.slice();
        if (p.source.sha256 && h && h !== p.source.sha256) warnings.push("同梱のデータが、保存時に記録したハッシュと一致しません。");
        startApply(p, warnings, { name: p.source.name || file.name, size: dbuf.byteLength, buf: dbuf, ref: file }, !(p.source.sha256 && h && h !== p.source.sha256));
      });
    }).catch(function (err) {
      console.error(err);
      hideLoading();
      resetAll();
      showBanner("error", "スナップショットのデータを読み込めません", [String(err && err.message || err)]);
    });
  }

  /**
   * スナップショットの設定で、データを読み込む(列・グラフの設定は loadDataNow の中で当てる)。
   * same は保存時と同じデータだと分かっていること(違うデータでは、合わない型・書式を当てない)
   */
  function startApply(p, warnings, f, same) {
    state.pendingProject = null;
    state.file = { name: f.name, size: f.size, buf: f.buf, ref: f.ref, isBook: W.isWorkbook(f.buf, f.name), book: null };
    var L = p.load;
    state.loadOpt.format = state.file.isBook ? "auto" : L.format;
    state.loadOpt.encoding = L.encoding;
    state.loadOpt.sheet = null;
    state.loadOpt.header = L.header;
    state.loadOpt.headerRow = L.headerRow;
    state.loadOpt.dataRow = L.dataRow;
    state.loadOpt.colNames = []; // 列名は位置ではなく元の列名で当てる(projectColumnNames)
    state.loadOpt.tz = L.tz;
    state.loadOpt.fyStart = L.fyStart;
    state.applying = { project: p, warnings: warnings, same: !!same };
    loadData(true);
  }

  /** スナップショットで付けた列名を、元の列名で探して当てる(列の並びが違うデータでも取り違えない) */
  function projectColumnNames(p, table) {
    var saved = p.source.columns;
    var names = table.sourceColumns.map(function (src, i) {
      var j = saved[i] === src ? i : saved.indexOf(src);
      return j >= 0 ? p.load.colNames[j] || null : null;
    });
    state.loadOpt.colNames = names;
    table.columns = P.uniqueHeaders(table.sourceColumns.map(function (c, i) { return names[i] || c; }));
  }

  /** スナップショットのシート(名前で探し、なければ番号) */
  function projectSheet(L, book, warnings) {
    if (L.sheetName == null && L.sheet == null) return null;
    var i = book.sheets.map(function (sh) { return sh.name; }).indexOf(L.sheetName);
    if (i >= 0) return i;
    if (L.sheet != null && L.sheet < book.sheets.length) {
      if (L.sheetName != null) warnings.push("シート「" + L.sheetName + "」がないため、" + (L.sheet + 1) + " 番目のシート「" + book.sheets[L.sheet].name + "」を読みました。");
      return L.sheet;
    }
    warnings.push("シート「" + L.sheetName + "」がないため、最初に表示されるシートを読みました。");
    return null;
  }

  /** データなしのスナップショット(いまは保存できないが、以前のファイルは開ける): データファイルを選んでもらう */
  function waitForData(p, fileName, warnings) {
    state.pendingProject = { project: p, fileName: fileName, warnings: warnings };
    var s = p.source;
    var actions = [{ label: "データファイルを選ぶ", primary: true, onclick: pickDataFile }];
    if (state.file && state.table) {
      var cur = state.file;
      actions.push({ label: "いま読み込んでいる「" + cur.name + "」に当てる", onclick: function () {
        matchPending({ name: cur.name, size: cur.size }, cur.buf);
      } });
    }
    actions.push({ label: "取り消す", onclick: function () { state.pendingProject = null; } });
    showBanner("info-1", "スナップショット「" + fileName + "」を読み込みました。データファイルを選んでください", [
      "このスナップショットにはデータが含まれていません。保存時のデータファイルは「" + (s.name || "(不明)") + "」" +
        (s.size != null ? "(" + fmtBytes(s.size) + ")" : "") + "です。",
    ], { actions: actions });
  }

  function pickDataFile() {
    $("file-upload").querySelector("[data-js-input]").click();
  }

  /** データなしのスナップショットを、選ばれたデータファイルに当てる。保存時と違えば確かめる */
  function matchPending(file, buf) {
    var pend = state.pendingProject;
    var p = pend.project;
    J.sha256(buf).then(function (h) {
      var cmp = J.compareSource(p.source, { name: file.name, size: buf.byteLength, sha256: h });
      var f = { name: file.name, size: buf.byteLength, buf: buf, ref: file.ref || file };
      if (cmp.ok) { startApply(p, pend.warnings.slice(), f, true); return; }
      hideLoading();
      resetAll();
      showBanner("warning", "選んだデータファイルは、スナップショット「" + pend.fileName + "」の保存時のデータと違います", cmp.diffs.concat([
        "当てると、同じグラフにならないことがあります。ない列を使う設定は外します。",
      ]), { actions: [
        { label: "それでも当てる", primary: true, onclick: function () { startApply(p, pend.warnings.concat(cmp.diffs), f, false); } },
        { label: "設定を使わずに開く", onclick: function () { state.pendingProject = null; openDataFile(f.ref, buf); } },
        { label: "別のファイルを選ぶ", onclick: function () { waitForData(p, pend.fileName, pend.warnings); pickDataFile(); } },
      ] });
    });
  }

  function formatLabel(fmt) {
    if (fmt.indexOf("custom:") === 0) return fmt.slice(7);
    var pt = D.PATTERNS.filter(function (x) { return x.id === fmt; })[0];
    return pt ? pt.label : fmt;
  }

  function validFormat(fmt) {
    if (!fmt) return false;
    if (fmt.indexOf("custom:") === 0) return !!D.compileCustom(fmt.slice(7));
    return D.PATTERNS.some(function (pt) { return pt.id === fmt; });
  }

  /**
   * スナップショットの列の型・書式を当てる(列名は projectColumnNames で付いている)。
   * 同じデータと分からないときは、解析できない値が増える型・書式は当てずに自動判定のままにする
   */
  function applyColumns(p, warnings, same) {
    var t = state.table;
    var missing = p.source.columns.filter(function (n) { return t.sourceColumns.indexOf(n) < 0; });
    if (missing.length && !warnings.some(function (w) { return /保存時にあった列/.test(w); })) {
      warnings.push("保存時にあった列がありません: " + missing.map(function (n) { return "「" + n + "」"; }).join(""));
    }
    p.columns.forEach(function (sc) {
      var c = state.defs.filter(function (d) { return d.index === sc.index && t.sourceColumns[d.index] === sc.source; })[0] ||
        state.defs.filter(function (d) { return t.sourceColumns[d.index] === sc.source; })[0];
      if (!c || sc.type === "empty") return;
      var fmt = sc.type === "datetime" ? sc.dtFormat : null;
      if (c.type === sc.type && (!fmt || c.dtFormat === fmt)) return;
      if (fmt && !validFormat(fmt)) {
        warnings.push("「" + c.name + "」の日時の書式「" + fmt.replace(/^custom:/, "") + "」を解釈できないため、自動判定のままにしました。");
        if (c.type === "datetime") return;
        fmt = null;
      }
      var prev = { type: c.type, dtFormat: c.dtFormat, granularity: c.granularity, mat: state.mat[c.name] };
      c.type = sc.type;
      if (sc.type === "datetime") {
        if (!fmt) {
          var det = D.detectColumn(t.rows.map(function (r) { return r[c.index]; }), "date " + c.name, parseOpt());
          fmt = det ? det.format : c.dtFormat || "ymd";
        }
        c.dtFormat = fmt;
        c.granularity = S.redetectGranularity(t, c, parseOpt());
      }
      c.edited = true;
      rematerialize(c.name);
      if (!same && (state.mat[c.name].invalid || 0) > (prev.mat.invalid || 0)) {
        c.edited = false;
        c.type = prev.type;
        c.dtFormat = prev.dtFormat;
        c.granularity = prev.granularity;
        state.mat[c.name] = prev.mat;
        warnings.push("「" + c.name + "」の型・書式(" + S.TYPE_LABEL[sc.type] + (fmt ? "・" + formatLabel(fmt) : "") +
          ")は、このデータでは解析できない値が増えるため、自動判定のままにしました。");
      }
    });
  }

  function hasOption(sel, v) {
    return Array.prototype.some.call(sel.options, function (o) { return o.value === v; });
  }

  function quoteList(names) {
    return names.map(function (n) { return "「" + n + "」"; }).join("");
  }

  /** スナップショットのグラフの設定を、初期化済みの画面に当てる。当てられなかったものは warnings に足す */
  function applyChart(p, warnings) {
    var c = p.chart;

    // 表示のタイムゾーン・暦は、期間の欄の値の読み書きに使うので先に当てる
    $("display-tz").value = c.display.tz;
    $("calendar").value = c.display.calendar;

    // グラフの種類(ヒストグラムの間は X の選択肢が数値列だけになる)
    var type = c.chartType;
    if (type === "histogram" && !colsOfType(["number"]).length) {
      warnings.push("数値の列がないため、ヒストグラムにできません。");
      type = "line";
    }
    document.querySelector('input[name="chartType"][value="' + type + '"]').checked = true;
    state.prevType = type;
    var b = c.beforeHist;
    state.beforeHist = type === "histogram" && b ? { x: b.x, agg: b.agg, aggRight: b.aggRight, bucket: b.bucket, split: b.split, annotations: [] } : null;
    $("chart-type-right").value = c.chartTypeRight;

    // X・Y
    var xSel = $("x-col");
    var xs = xOptions().map(function (o) { return o[0]; });
    var x = c.x && xs.indexOf(c.x) >= 0 ? c.x : xs.indexOf(xSel.value) >= 0 ? xSel.value : xs[0];
    if (c.x && x !== c.x) warnings.push("X 軸の列「" + c.x + "」がない(または使えない)ため、「" + x + "」にしました。");
    fillSelect(xSel, xOptions(), x);
    state.yChecked = new Set();
    state.yRight = new Set();
    var nums = colsOfType(["number"]).map(function (col) { return col.name; });
    var noY = [];
    c.ys.forEach(function (y) {
      if (nums.indexOf(y.name) < 0) { noY.push(y.name); return; }
      if (state.yChecked.size >= MAX_Y) return;
      state.yChecked.add(y.name);
      if (y.right) state.yRight.add(y.name);
    });
    if (noY.length) warnings.push("Y 軸の列 " + quoteList(noY) + "がない(または数値でない)ため、外しました。");

    // 絞り込み・色・コメント(列がない・型が合わない条件は pruneFilters が消す)
    state.filters = c.filters.map(function (f) {
      return { id: ++state.filterSeq, col: f.col, kind: f.kind, values: f.values && f.values.slice(), min: f.min, max: f.max, query: "" };
    });
    var before = state.filters.map(function (f) { return f.col; });
    pruneFilters();
    var kept = state.filters.map(function (f) { return f.col; });
    var droppedF = before.filter(function (n) { return kept.indexOf(n) < 0; });
    if (droppedF.length) warnings.push("絞り込みの条件 " + quoteList(droppedF) + "は、列がない(または型が違う)ため外しました。");
    state.colors = Object.assign({}, c.colors);
    state.annotations = c.annotations.map(function (n) { return Object.assign({ id: ++state.noteSeq }, n); });

    // X に合わせて Y の一覧・系列の分割・時間の単位・期間の欄を作り直す(keepOptions: 種類・集計・暦は変えない)
    onXChange(false, true);

    $("agg").value = c.agg;
    $("agg-right").value = c.aggRight;
    if (!$("bucket-field").hidden) {
      if (hasOption($("bucket"), c.bucket)) $("bucket").value = c.bucket;
      else if (c.bucket !== "raw") warnings.push("時間の単位「" + (D.GRAN_LABEL[c.bucket] || c.bucket) + "ごと」は、この列では使えないため「元データのまま」にしました。");
    }
    var split = c.split || "";
    if (hasOption($("split-col"), split)) $("split-col").value = split;
    else warnings.push("系列の分割の列「" + split + "」がない(またはカテゴリでない)ため、分割しないことにしました。");
    var size = c.size || "";
    if (hasOption($("size-col"), size)) $("size-col").value = size;
    else {
      $("size-col").value = "";
      warnings.push("点の大きさの列「" + size + "」がない(または数値でない)ため、大きさを変えないことにしました。");
    }

    var tz = $("display-tz").value;
    var pc = periodCol();
    $("range-from").value = c.range.from != null && pc ? D.toInputValue(c.range.from, tz) : "";
    $("range-to").value = c.range.to != null && pc ? D.toInputValue(c.range.to, tz) : "";

    var h = c.histogram;
    $("hist-rule").value = h.rule;
    syncBinValue("hist", null);
    if (h.rule === "count" || h.rule === "width") $("hist-value").value = h.value != null ? h.value : "";
    document.querySelector('input[name="histY"][value="' + h.yMode + '"]').checked = true;
    $("hist-start").value = h.start != null ? h.start : "";
    $("hist-cum").checked = h.cumulative;
    $("hist-mean").checked = h.mean;
    $("hist-median").checked = h.median;

    LABEL_INPUTS.forEach(function (id) { $(id).value = c.labels[LABEL_KEYS[id]] || ""; });
    $("legend-pos").value = c.legend;
    $("begin-zero").checked = c.beginAtZero;
    $("show-points").checked = c.showPoints;
    $("gap-factor").value = c.gapFactor;
    $("show-quadrant").checked = c.analysis.quadrant;
    $("show-corr").checked = c.analysis.correlation;
    $("show-trend").checked = c.analysis.regression;

    renderFilterList();
    renderNoteList();
    updateFilterBadge();
  }

  /* ---------- 初期化 ---------- */

  /** データの要約(ファイルのドロップも受ける)と、ドロップ欄の外に落としたときの対策 */
  function hookLoadBar() {
    $("btn-data-settings").addEventListener("click", function () { setDataSettings($("load-result").hidden); });
    $("btn-other-file").addEventListener("click", pickDataFile);
    $("btn-other-project").addEventListener("click", function () { $("project-input").click(); });

    function hasFiles(e) { return !!e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, "Files") >= 0; }
    var bar = $("load-bar");
    bar.addEventListener("dragover", function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      bar.classList.add("app-load-bar--over");
    });
    bar.addEventListener("dragleave", function (e) { if (!bar.contains(e.relatedTarget)) bar.classList.remove("app-load-bar--over"); });
    bar.addEventListener("drop", function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      bar.classList.remove("app-load-bar--over");
      $("file-upload").addFiles(Array.from(e.dataTransfer.files));
    });
    // 欄の外に落とすと、ブラウザがそのファイルを開いて作業が消えるので止める
    ["dragover", "drop"].forEach(function (type) {
      document.addEventListener(type, function (e) {
        if (e.defaultPrevented || !hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "none";
      });
    });
  }

  function init() {
    hookFileUpload();
    $("file-upload").addEventListener("viz-files-change", onFilesChange);
    $("btn-reset-zoom").addEventListener("click", function () {
      if (state.chart && state.chart.resetZoom) state.chart.resetZoom("none");
      syncZoomButton();
      $("btn-save").focus({ preventScroll: true }); // 押したボタンは隠れる
    });
    hookSaveMenu();
    hookHistory();
    hookLoadBar();
    hookNoteEvents();
    $("btn-save-project").addEventListener("click", openSaveDialog);
    $("save-dialog").addEventListener("close", function () {
      if ($("save-dialog").returnValue === "save") saveProject();
    });
    $("btn-open-project").addEventListener("click", function () { $("project-input").click(); });
    $("project-input").addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = "";
      // ファイル選択欄に入れる(そこでスナップショットとして判別する)
      if (f) $("file-upload").addFiles([f]);
    });
    $("range-clear").addEventListener("click", function () { $("range-from").value = ""; $("range-to").value = ""; onSettingsChange(); });
    $("filter-add").addEventListener("click", function () { addFilter($("filter-add-col").value); });
    $("hist-fields").addEventListener("change", function (e) {
      if (e.target.id === "hist-rule") onRuleChange("hist", state.lastRes);
      onSettingsChange();
    });
    $("dist-panel").addEventListener("change", function (e) {
      if (!state.dist) return;
      if (e.target.id === "dist-col") state.dist.col = e.target.value;
      if (e.target.id === "dist-rule") onRuleChange("dist", state.distRes);
      renderDist();
    });
    $("dist-close").addEventListener("click", closeDist);
    $("dist-to-main").addEventListener("click", distToMain);
    $("dist-png").addEventListener("click", saveDistPNG);
    $("dist-csv").addEventListener("click", saveDistCSV);
    ["range-from", "range-to", "begin-zero", "show-points", "gap-factor", "show-quadrant", "show-corr", "show-trend"].forEach(function (id) {
      $(id).addEventListener("change", onSettingsChange);
    });
    LABEL_INPUTS.forEach(function (id) {
      $(id).addEventListener("input", function () { scheduleRender(300); });
    });
    $("opt-header-row").addEventListener("change", function (e) { onRowOptionChange("headerRow", e); });
    $("opt-data-row").addEventListener("change", function (e) { onRowOptionChange("dataRow", e); });
    $("raw-head-section").addEventListener("toggle", scrollRawHeadToStart);
    $("raw-head-more").addEventListener("click", function () {
      state.rawShown += RAW_HEAD_STEP;
      renderRawHead();
    });
    $("settings").addEventListener("submit", function (e) { e.preventDefault(); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
