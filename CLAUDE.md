# CLAUDE.md

Miru は閉域網で使うデータ可視化ツール。CSV / TSV / Excel(.xlsx / .xlsm) / JSON / JSONL をブラウザ内で読み込み、Chart.js でグラフを描く。
静的な HTML / CSS / JavaScript だけで動き、ビルドはない。`index.html` を `file://` で開いても動く。

## 守ること

- **外部と通信しない**: CDN・Web フォント・外部 API は使わない。ライブラリは `vendor/` に同梱し、`vendor/LICENSES.md` に版・取得元・改変点を書く。vendor のファイルはなるべく改変しない(必要な補いはアプリ側のコードで行う)。
- **ビルドなし・ES Modules なし**: 各ファイルは IIFE で、`window.VizDate` / `VizWorkbook` / `VizParser` / `VizSchema` / `VizHistogram` / `VizTransform` / `VizAnalysis` / `VizProject` / `VizChart` に公開する。`index.html` の `<script>` の並び順が依存関係の順。
- **DOM に依存させない**: `js/datetime.js`・`workbook.js`・`parser.js`・`schema.js`・`histogram.js`・`transform.js`・`analysis.js`・`project.js` は Node でテストするため、DOM を使わない(`module.exports` にも公開している)。
- **画面は デジタル庁デザインシステム(DADS)の HTML スニペットを使う**(`vendor/dads/`)。色は DADS のトークンや、`chart-view.js` の PALETTE を使う。
- **文言は日本語**。括弧は半角 `( )` に揃えている。

## 構成とデータの流れ

```
workbook.js   Excel のブックを開く(SheetJS)・シートを解析前の行の配列にする
parser.js     文字コード判定・各形式の解析 → {columns, rows}。行の配列からは parseRows
schema.js     列の型の推定(日時/数値/カテゴリ/文字列)・値の配列化
datetime.js   日時・和暦・年度の解析と表示、期間の切り捨て
histogram.js  ヒストグラムの階級の決め方(makeBins)・度数(countBins)・要約統計量(stats)
transform.js  絞り込み・集計・系列分割・度数分布 → 描画用の結果(series, xKind など)
analysis.js   四象限(平均)・相関係数・回帰直線の計算(transform の結果を入力にする)、描けるかの判定(availability)
project.js    スナップショット(.miru.json)の判別・検査と既定値の補完・データの同梱(gzip+base64)・保存時のデータとの照合
chart-view.js Chart.js の設定の組み立て(buildConfig)、画面描画、SVG 出力
date-adapter.js  Chart.js の時間軸アダプタ(表示タイムゾーンを固定)
app.js        画面の状態・イベント。readConfig() で画面の設定を集めて transform → chart-view に渡す
```

## コマンド

```sh
node --test tests/*.test.js
node tools/build-learn.js              # 教材のデータ・スナップショットを作り、learn/*.html の保存リンクに埋め込む
node tools/build-learn-images.js 07-   # 教材の図を Edge で作る(引数は図の名前の一部。省略時は全部)
```

画面の確認は Edge / Chrome のヘッドレスモードで行える。`index.html` を元に、`<base href="file:///…/miru/">` を付けてサンプルを読み込むスクリプトを足した検証用ページを作業用ディレクトリに作り、`msedge --headless=new --allow-file-access-from-files --virtual-time-budget=8000 --screenshot=… --window-size=1280,1000 <URL>` で撮る(`--dump-dom` で結果の文字列も取れる)。ファイルは `document.getElementById("file-upload").addFiles([new File([text], "x.csv")])` で読み込ませられる。`index.html` の CSP に `base-uri 'none'` があるので、`<base>` は CSP の `<meta>` より前(`<head>` の直後)に入れる。

## 注意点

- **読み込み欄と要約**: 読み込みが済むと `showLoaded(true)` で `#load-source`(選択欄)を隠し、`#load-bar`(要約)に替える。`#load-result`(データの設定)は `setDataSettings` で開閉する。新しいファイルでは閉じ、解析エラーとデータ 0 行では開く。再解析では開閉を変えない。
- **再解析での引き継ぎ**: 読み込み設定を変える再解析(`loadDataNow(false)`)では、`captureKept` の控えを使う。元の列名が同じなら列名と、利用者が変えた型・書式(`c.edited`)を戻し、自動判定の型(`state.inferKey`)も同じならグラフの設定も `applyEntry` で戻す。違えば初期化して知らせる。
- **元に戻す・やり直す**: `state.history` に、`captureEntry()`(`snapshot().chart` と、スナップショットに入らない `beforeHist` のコメント・`autoAgg`)の JSON を積む。積むのは `renderChart` の最後と、コメントの追加・移動・削除・入力。戻すのは `applyEntry` → `applyChart`。画面の設定を増やして `snapshot` / `applyChart` に足し忘れると、元に戻すでも抜ける。データの設定・列名・型を変える処理では、先に `flushRender()` と `resetHistory()` を呼ぶ。離脱の確認は `workKey()`(文字・コメント・絞り込み・期間・色)を `state.savedWork` と比べる。
- **ズームの保持**: 描き直しのたびに Chart.js を作り直すので、`viewKey`(横軸の範囲に関わる設定)が同じなら `zoomScale` で範囲を戻す。横軸に影響する設定を増やしたら `viewKey` にも足す。
- **SVG 保存**: `chart-view.js` の `exportSVG` は、canvas2svg のモックのコンテキストに画面と同じ設定で Chart.js を描かせている。canvas2svg に足りないところを `shimSvgContext` で補っている(`setLineDash` などの API、`clip()` でパスが空になる不具合、折れ線の `Path2D` を描画中だけ記録用のクラスに差し替える処理)。Chart.js や canvas2svg を更新したら、SVG の出力(折れ線・目盛・欠測区間の切れ目)を確かめる。
- **左右の軸の種類・集計**: 右軸の種類は `cfg.chartTypeRight`。混合グラフ(データセットごとの `type`)で描いている。棒の軸は常に 0 から始める。集計は軸ごとで、左は `cfg.agg`、右は `cfg.aggRight`(省略時は左と同じ)。`transform.js` は系列ごとに `agg` を持ち、「件数」の軸は件数 1 系列にしてその軸の Y 列を捨てる(左右とも件数なら左に 1 つ)。時間・数値軸で集計なしと集計ありが混ざると `sharedX = false`。
- **タイトル・注記・出典**: グラフの中に描くので PNG / SVG にも入る。注記・出典はプラグイン `vizFooter`(レイアウトボックス)で描いている。
- **グラフ上のコメント**: `state.annotations`(`{id, x, y, axis, text, dx, dy}`)を `cfg.annotations` で渡し、プラグイン `vizNotes` が描く。x・y はデータの値(カテゴリ軸の x はラベル文字列)、`dx`・`dy` は吹き出しまでのピクセル。文字の入力やドラッグでは集計をやり直さず、`refreshNotes()` でプラグインの設定と `state.lastCfg`(SVG 保存用)だけを差し替える。
- **分析(四象限・相関係数・回帰直線)**: `cfg.analysis`(`{quadrant, correlation, regression}`)を `buildConfig` が `VizAnalysis.analyze` に渡し、プラグイン `vizAnalysis` が描く。データセットは足さない(凡例・ツールチップ・表示項目の色・コメントのスナップ・CSV 出力に影響させないため)。計算は描画中のデータ(`res.series[].data`)で、カテゴリ・期間軸の X は項目の番号。四象限・相関係数は散布図だけ、回帰直線は文字列カテゴリの X と積み上げ棒では描かない。破線は `shimSvgContext` が SVG の `stroke-dasharray` にしている。
- **散布図の点の大きさ**: `cfg.size`(数値列の名前。`readConfig` は散布図のときだけ渡す)で、`transform.js` が点を `{x, y, size}` にし、`res.size`(`{name, max, invalid}`)を返す。行ごとに点を描かない X(カテゴリ・期間軸)では null にして注記する。半径は `chart-view.js` の `sizeRadius`(面積が値に比例)で、見本はプラグイン `vizSizeLegend`(レイアウトボックス)が描く。空・負の値の点も分析の計算に入るので除かない。点は X の昇順のまま渡す(Chart.js がズーム時に二分探索するため、大きい順に並べ替えない)。
- **分析の可否**: 描けるかどうかの規則は `VizAnalysis.availability({chartType, chartTypeRight, xType})` に集めている(`analyze` もこれを使う)。画面では `syncAnalysisFields` が、描けない分析のチェックボックスを押せなくし、説明文(`*-help`)を理由に差し替え、チェック中なのに描けないものを `#analysis-warning` に書く。規則を変えたら両方に効く。
- **スナップショット(.miru.json)**: 形式は `project.js`(先頭のキーを `"format": "miru-project"` にして、データの JSON と先頭のバイトで見分ける。ファイル選択欄に入ったファイルも `onFilesChange` で判別する)。保存は `snapshot()`(`readConfig` が捨てる画面の値も含む)、データは元のファイルのバイト列を必ず同梱する(データなしの保存は誤用を避けるため廃止。以前のファイルを開く処理は残している)。読込は `startApply` → `loadDataNow` が `state.applying` を受け取り、列名(`projectColumnNames`、元の列名で対応付ける)→ 型・書式(`applyColumns`)→ `initSettings(true)` の後に `applyChart` の順で当てる。保存時と同じデータと分からない(`same` でない)ときは、解析できない値が増える型・書式は当てない。当てられなかった設定は警告にまとめる。データなしのスナップショットは `state.pendingProject` に持ち、次に選ばれたデータを `VizProject.compareSource` で照合する。画面の設定を増やしたら、`snapshot` / `applyChart` / `project.js` の `normalize` にも足す。
- **ヒストグラム**: `chartType: "histogram"` では `transform.build` が `buildHistogram` に分岐し、X の数値列 1 つを数える(Y 列・集計は使わない)。階級は「以上・未満」で全グループ共通、`res.histogram`(bins・groups の度数と統計量など)を返す。系列は `role`: `"freq"`(左軸の棒)と `"cumulative"`(右軸の累積相対度数)。`chart-view.js` は `histogramConfig` で、線形の X 軸に階級幅ぴったりの棒を重ねて(`grouped: false`)描き、平均・中央値の縦線は `vizAnalysis` の `vlines`。`toTable` は度数分布表を返す。整数のデータを幅 1 で数えるときは `discrete`(階級の中心が整数)。期間(`cfg.from` / `to`)は `cfg.rangeCol` の日時の列に当てる(ヒストグラムでは切り替える前の X)。
- **ヒストグラムへの出入り・分布パネル**: グラフの種類をヒストグラムにすると `enterHistogram` が X・集計・時間の単位・系列の分割・コメントを `state.beforeHist` に覚え、ほかの種類に戻すと `leaveHistogram` が戻す。ヒストグラムの間は X の選択肢が数値列だけ(`xOptions`)。要約の表の「分布を見る」は分布パネル(`state.dist`、2 つ目の Chart.js `state.distChart`)を開き、メインの絞り込み・期間・分割を写した設定(`distConfig`)で同じ `T.build` / `V.render` を使う。メインを描き直すたびにパネルも描き直す。
- **絞り込みの条件**: `state.filters`(`{id, col, kind: "values"|"range", values, min, max}`、すべて AND)を `cfg.filters` で渡し、`VizTransform.compileFilters` が判定する。values が null なら「すべて」(絞り込まない)。列名の変更では `col` を付け替え、列の型の変更などで列がなくなった・型が合わなくなった条件は `pruneFilters()` で消す。ファイルを読み直すと消える。X 軸の期間(`cfg.from` / `cfg.to`)は別の欄。
- **表示項目の色**: 自動の色は `colorIndex`(PALETTE の番号)。利用者の指定は `state.colors`(`{colorKey: "#rrggbb"}`)を `cfg.colors` で渡し、`transform.js` が系列に `colorKey` / `color` を付ける。キーは `VizTransform.colorKey`(Y 列 `y`・分割値 `g`・分割 × 複数 Y `s`・円グラフ `p`)。描く色は `seriesColor(s)`(指定 → 自動の順)で、`buildConfig` は描いた項目の一覧 `items` を返し、画面の「表示項目の色」はそれから作る。列名の変更ではキーの列名も付け替える。色を選ぶポップオーバーは body に置いた絶対配置なので、スクロール(設定欄の中も含む)で閉じる(閉じないと位置がずれ、ラベルの入力欄を押したつもりで「自動に戻す」を押してしまう)。
- **Excel の読み込み**: `W.isWorkbook`(ZIP・OLE の署名か拡張子 .xlsx / .xlsm)なら、`W.open` で開いたブックを `state.file.book` に持ち(シートを替えても開き直さない)、`W.readSheet` の行の配列を `P.parseRows` に渡す。そこから先(列名の行・開始行・`rawHead`)は CSV と同じ `gridToTable`。シートは `state.loadOpt.sheet`(番号。既定は最初に表示されるシート)で、替えると新しいファイルと同じく設定を初期化する。セルの値は表示形式を付ける前の値。日付の表示形式のセルはタイムゾーンを持たない文字列(書式の細かさに合わせて `YYYY` / `YYYY-MM` / `YYYY-MM-DD` / `YYYY-MM-DD HH:mm:ss`、時刻だけは `HH:mm:ss`)にして、ほかの形式と同じ日時の推定に乗せる。経過時間(`[h]:mm`)は数値のまま。SheetJS はどんなバイト列も表として読んでしまうので、ZIP 以外は渡さない(OLE は .xls・パスワード付きとして断る)。
- **CSV / TSV の行番号**: 列名の行・データの開始行(`headerRow` / `dataRow`)は、空行も数えた 1 始まりのレコード番号。空行は開始行で切り出した後に除く。列名の変更(`renameColumn`)は再解析せず、`state.cols` / `state.mat` などのキーをその場で付け替える。
- サンプルは `sample/monthly_wareki.csv`と `sample/preamble_units.csv`(前置き・単位行つき)。実システムのログなど公開できないデータはコミットしない。

## 教材(learn/)

「Miru で学ぶ統計の基礎」。職場の実務者の独習用で、範囲は記述統計だけ(確率・推定・検定は扱わない)。`learn/` は配布 zip に入り、`tools/` は入らない。

- **ページは手で編集する**(`learn/*.html`。JavaScript は使わない)。`learn/data/`・`learn/snapshots/`・`learn/images/` は `tools/` のスクリプトの出力なので、手で直さない。データを変えたら `build-learn.js` → `build-learn-images.js` → テストの順に実行する。
- **本文の数値**には `data-check="ファイル/列?条件 計算"` を付け、`tests/learn.test.js` が Miru の計算と照合する(書式はテストの先頭のコメント)。
- **Miru の計算の定義や画面の文言を変えたら、教材も直す**: 標準偏差は n−1、四分位数は線形補間、階級は以上・未満、回帰直線の X の扱い、手順に書いたボタン・欄の名前。文言のずれはテストでは見つからない。
- **保存リンク**は `<a data-snapshot="ファイル名" download="ファイル名" href="">`(CSV は `data-csv`)と書き、`href` は `build-learn.js` が `data:` URI で埋める。`file://` ではファイルへの直接のリンクだと保存されずに JSON が表示されるため。スナップショットは目次と章の両方にリンクを置く。
- **用語索引**(目次ページ)は、各章の `id="t-…"` へのリンク。用語を足すときは id と索引の両方に書く。
- データは架空のもの。「申請窓口」の題材に合う例を使う。問題は自作し、特定の検定の名称は使わない。
- 利用者向けの文に、ローカル・Web サーバーなどの実行環境の書き分けを入れない。

## リリース

`v*` のタグを push すると `.github/workflows/release.yml` がテストを実行し、`git archive` で作った zip を添付した Release を作る。zip に入れない開発用ファイルは `.gitattributes` の `export-ignore` で指定する。README の画面画像は `docs/images/` にある(サンプルデータで撮る)。
