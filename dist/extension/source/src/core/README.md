# 共通処理

ブラウザーやChrome APIに依存しない、画像の分類・選択・順序、ZIPとPDFの組み立てを置きます。画面操作、ページの読み取り、画像の通信・画素への展開は `src/extension/` が担当します。

## 保存形式と画像の選択

[split-export-formats.ts](split-export-formats.ts) が画像/動画の独立形式、静止画像判定、連番とPDF出典名を定義します。全選択項目を保存対象とし、形式は毎回recommendで開始します。[export-formats.ts](export-formats.ts) は実使用の形式分類と原本拡張子、[media-selection.ts](media-selection.ts) は取得候補の統合を担当します。

[image-collection.ts](image-collection.ts) は解析結果の画像、選択、初期順と確定した変更後の順序を一箇所で管理し、表示を絞った状態での並べ替えでも非表示画像の位置を保ちます。ドラッグ中のDOM計測は画面側が担当し、座標から挿入位置と一時順序を求める純粋な計算は [image-reorder.ts](image-reorder.ts) が担当します。確定した順序だけを画像集合へ渡します。

[images.ts](images.ts) はURLの正規化と画像分類を担当します。同じ画像パスでもクエリの項目名や固定値が異なる系列は分け、数値だけが変わるページ番号は同じ系列にまとめます。初期選択ではアップロード済み画像を最優先し、それ以外は本文と判定したグループを先に選びます。同じ判定のグループ間では従来の種類と枚数による順位を使います。

## PDFと出典ページ

[pdf-types.ts](pdf-types.ts) は画像ページと出典ページの入力形式、[jpeg.ts](jpeg.ts) は再圧縮せず使えるJPEGの判定を担当します。走査データでは通常のバイト列を次のマーカーまでまとめて読みます。エスケープされたバイトは画像データに含め、再開マーカーだけの空の走査は拒否します。構造の確認後も、直接埋め込むJPEGはブラウザーで画素を展開して確認します。

[pdf.ts](pdf.ts) は既存の公開関数と型を保つ窓口で、PDF全体のページ順を組み立てます。画像ページの検証と配置は [pdf-image-page.ts](pdf-image-page.ts)、出典ページの文字配置・字形・文字検索用対応表は [pdf-source-page.ts](pdf-source-page.ts)、PDF部品の組み立てとオブジェクト位置表の作成は [pdf-objects.ts](pdf-objects.ts) が担当します。PDF 1.3/1.5の画像ページでは、幅または高さが14,400を超える場合に画像の画素寸法を保ち、MediaBoxと配置行列を同じ倍率で縮小します。Blob出力では画像のバイト列をBlobの部品として渡し、オブジェクト位置表をその長さから計算します。`createPdfFromJpegs()`は従来どおりPDF全体を1つのUint8Arrayとして返します。通信側はPDFの組み立てを経由せず、JPEGの判定を直接利用します。

[source-page-layout.ts](source-page-layout.ts) は出典ページの折り返し、文字幅、行位置を計算し、プレビューとPDFで共用します。

[source-text.ts](source-text.ts) は不正なUTF-16を置換する規則と、`Intl.Segmenter`で一文字のまとまりを分ける処理を所有します。結合濁点・異体字セレクタ・ZWJ絵文字・旗を分断せず、出典プレビューとPDFで幅・改行・字形の単位を揃えます。Latin-1外の文字を含むまとまりはCanvasで一括描画し、PDFのコピー用対応表には元のUnicode文字列を保持します。保存する文字列を合成形へ変換しません。

右から左へ読む文字を含む出典の行は、ブラウザーが行全体を組んだ画像を`lineImages`として受け取ります。最初の強い文字からプレビューと同じ段落方向を選び、ブラウザーがRTL部分、Latin文字、数字の混在と文脈による字形を処理します。行を一つのPDF字形（Type 3）として描画し、その範囲全体を選択単位にします。カラー画像を描くため字形は`d0`を使います。行画像は共有レイアウトの行との一致、RGB Flate画像、高さ128px・幅4096px以下を検証します。日本語などRTLを含まない行の書記素単位の描画と改行は維持します。

コピーはChrome内蔵ビューアーを基準とします。[pdf-source-copy.ts](pdf-source-copy.ts)はPDFiumが選択文字列へ行う方向変換を補い、RTL・英字・数字・括弧・結合文字・絵文字の混在でも元の論理順を返します。PDFiumのCMap読み取りはUTF-16単位なので、コピー用の符号列も同じ単位で処理します。これは表示用の文字列やブラウザーの文字組みには適用しません。Chrome固有の補正を含むため、他の閲覧ソフトでのコピー結果は異なる場合があります。Chromeによる連続空白の整理など、既存のPDF読み取り側の正規化は変更しません。[pdf-copy-bidi-data.ts](pdf-copy-bidi-data.ts)は固定したPDFiumソースから方向分類・鏡像文字の表だけを縮約し、BSDの著作権・ライセンス表示と出典を保持します。PDFium本体や新しい実行パッケージは導入しません。`tests/rtl-source.browser.mjs`は実際のChrome PDFプラグインから選択文字列を取得し、上流側の変化も回帰として検出します。

## Xの投稿メディア

[x-media.ts](x-media.ts) は、ページから読み取った限定的なデータとDOMのメディア候補を投稿IDごとに照合します。`quoted_status_result.result`、`legacy.retweeted_status_result.result`、`TweetWithVisibilityResults.tweet` を展開し、`extended_entities.media` を優先します。一覧では引用・再投稿を含み、指定投稿の解析では別投稿を除きます。最高ビットレートのMP4とプレビューを分け、メディアID・同一URL・明示的な画質候補の関係だけで統合します。投稿写真の保存URLは `xOriginalPhotoUrl()` で `pbs.twimg.com/media/` の既知形式だけを `name=orig` へ統一します。旧式の拡張子・サイズ表記も同じ写真として照合します。プロフィール画像、動画のポスター、他サイトのURLはこの変換の対象外です。プレビューと保存はこの保存URLから取得し、配信元に原寸がない場合の縮小版への暗黙の代用は行いません。

画面の動画プレビューに対応する動画がない場合や、既知のメディア構造から保存URLを解決できない場合は、不足投稿を返します。探索上限は完全な解析と区別します。DOMに存在せず、投稿データにもない未読み込みメディアの存在は判定できません。

## メディアの種類・寸法・完全性検査

[media-types.ts](media-types.ts) は取得したデータのMIME、先頭バイトによる形式判定、画像・GIF・動画の対応、拡張子を一元管理します。

[image-dimensions.ts](image-dimensions.ts) は画像を画素へ展開せず、形式ごとのヘッダーから寸法を読み取ります。AVIFでは寸法を持つ属性と画像から属性への参照を分けて読み、主画像に対応する寸法を選びます。

[original-media-structure.ts](original-media-structure.ts) はGIFのブロック終端・画像フレームとMP4の既知コンテナの境界・必須トップレベル構造を確認します。識別子だけのデータや途中切断を保存前に拒否し、デコードや元バイトの書き換えは行いません。

[webp-animation.ts](webp-animation.ts) は静止画像とANMF内の画像で同じヘッダー検査を行います。[VP8L仕様](https://developers.google.com/speed/webp/docs/webp_lossless_bitstream_specification#2_riff_header)の5バイトのヘッダー・識別子・版、および[VP8仕様](https://datatracker.ietf.org/doc/html/rfc6386#section-9.1)の10バイトのキーフレームヘッダー・表示フラグ・同期符号・非ゼロ寸法を確認します。圧縮画素の完全な復号は行わず、正常な原本は元のバイト列で保存します。

[iso-boxes.ts](iso-boxes.ts) はISO形式のコンテナの長さ・拡張長・親の終端を読み、AVIFの寸法取得、ファイル形式の識別、MP4の完全性検査で共用します。[gif-blocks.ts](gif-blocks.ts) はGIFの色テーブルとデータブロックの境界を読み、寸法取得と完全性検査へ提供します。境界の読み方を共有し、途中までの入力から寸法を取得できる条件や、完全なファイルとして受け入れる条件は各利用側が決めます。

[original-isobmff-image.ts](original-isobmff-image.ts) はAVIF・HEIF系原本のボックス境界、画像項目の必須管理情報と格納範囲を検査します。画像本体はファイル内のmdatまたはmeta内のidatにあることを確認し、外部ファイル参照を保存成功にしません。動画を持つ原本では既存のMP4ボックス境界検査も使います。[AVIF仕様の最小ボックス構成](https://aomediacodec.github.io/av1-avif/latest-approved.html#minimum-set-of-boxes)を参照し、復号対応や再圧縮は要求しません。圧縮された画素の正しさすべてを保証する検査ではありません。

## ZIPの容量管理と組み立て

[image-archive.ts](image-archive.ts) は現行mixed経路の容量超過エラーを定義します。[stored-zip.ts](stored-zip.ts) の件数・管理情報込み容量上限をmixed準備と最終ZIP生成で共有し、再試行の保持済みBlobも容量へ含めます。

[stored-zip.ts](stored-zip.ts) は画像Blobをそのまま部品として保持し、CRC確認、キャンセル、ZIP32形式の上限確認を行いながら、圧縮せずにZIPを組み立てます。`storedZipDataLimit()` はファイル名と全ヘッダー・中央ディレクトリ・終端情報を予約して、約4 GiBのZIP32容量以内に収まる画像データの上限を返します。ZIP作成側も画像を読み取る前に合計サイズと件数を確認します。画像データ全体を別の配列へ複製しないため、ZIP作成中の追加メモリを抑えます。

CRC計算の方法は呼び出し元から渡せます。共通処理はWorkerや画面に依存せず、サイドパネル側が専用Workerで計算し、終了または中止でWorkerを解放します。画像Blobの部品は再圧縮せずそのまま使います。

[crc32.ts](crc32.ts) はPNGのチャンク検査とZIPの検査値に同じIEEE CRC-32計算を提供します。8 KiBの参照表で8バイトずつ計算し、端数と任意のストリーム境界も扱います。入力の複製・再圧縮は行わず、検査値、破損の判定、ZIPのバイト列は従来と一致します。

## 並行処理と中断

[preparation-workers.ts](preparation-workers.ts) は並行処理の開始と未消費結果の数を制限します。枠は取得完了時ではなく利用側が結果を消費した時点で返し、中断・失敗時は待機を解除します。通信・変換・表示や形式ごとの処理順は利用側が所有し、共通処理へ持ち込みません。

## 独立した保存形式

[split-export-formats.ts](split-export-formats.ts) は独立形式の検証と設定比較、元の選択順に対応する連番を定義します。静止PDFを集約するときは最初の静止画像の番号を使い、個別GIF・動画を含むZIPの順序を元の選択順に合わせます。

## YouTubeの動画取得

[youtube.ts](youtube.ts) は視聴・短縮・Shorts・埋め込みURLから単一の動画IDを取り出します。映像はH.264のMP4候補を解像度・FPS・ビットレートで並べ、音声はAACの既定トラック、なければ言語指定のない候補を選びます。容量による画質の引き下げは行いません。収集結果の `youtube` は動画ID・画質・元データ容量だけを持ち、配信URLや認証用データは持ちません。

[youtube-wire.ts](youtube-wire.ts) は長さ・整数・探索数を制限してprotobufとUMPの枠を読み取ります。未知のprotobufフィールドは通常再生の要求を作り直す際に維持します。[youtube-sabr.ts](youtube-sabr.ts) は取得処理1回の配信設定・認証・サーバー状態と、映像・音声の分割データを所有します。指定動画・形式の一致、各分割のバイト数、順序、再送内容、映像と音声の終端を照合し、不完全な出力を返しません。配信先の変更は検証済みのHTTPS `*.googlevideo.com/videoplayback` に限定します。 映像と音声の両方を要求するSABRの指定値は0です。通常再生から得たcookie・送信済み/未送信contextを初回要求から引き継ぎ、未知のcontext項目もサーバーの明示的な更新まで保持します。サーバーによるKEEP・上書き・停止・破棄を反映します。完成した出力は映像と音声それぞれの終了時刻を返し、正常な長さの違いを欠落として扱いません。

通信形式は [GoogleVideoの公開protobuf定義](https://github.com/LuanRT/googlevideo/tree/main/protos/video_streaming)（MIT）を参照して独自に実装しています。GoogleVideoやyt-dlpの実行コードは同梱していません。プロトコル変更や未対応の制御応答では不完全なデータを保存せず失敗として返し、認証更新要求はブラウザー境界で1回だけ更新します。

## 自作MP3エンコーダー

`mp3-encoder.ts`は小分けのPCMを受け取り、320kbpsのMPEG-1 Layer IIIファイルを作ります。ブラウザーと外部エンコーダーに依存しません。`mp3-filterbank.ts`は32帯域の分析フィルター、長ブロックのMDCT、逆エイリアス処理、`mp3-bitstream.ts`は量子化とHuffman符号化、サイド情報とビット単位の書き込みを担当します。各フレーム内で容量を満たし、別フレームのデータを参照しません。チャンネルを混ぜず、最大1フレーム分のPCMを保持します。

[ISO/IEC 11172-3:1993の規格](https://previewnorm.com/iec/ISO%20IEC%2011172-3-1993%20PDF.pdf)のビット列構造と数式に沿って実装しています。`mp3-tables.ts`は規定の分析窓（Annex C、Table C.1）とHuffman表16（Annex B、Table B.7）の数値定数です。分析窓は[Annex Cの公開資料](https://www.normsplash.com/Samples/BSI/188112399/BS-EN-ISO-IEC-11172-3-1995-en-2.pdf)、符号表は規格と[LAMEの参照表](https://github.com/lameproject/lame/blob/master/libmp3lame/tables.c)で照合しています。変換ライブラリの処理コードは取り込んでいません。

32・44.1・48kHz、1/2チャンネルに対応し、未対応の入力と不正な数値、出力上限超過は拒否します。長ブロックのみで、聴覚モデル・短ブロック切替・ギャップレス情報はありません。圧縮による音質変化と、先頭/末尾の最大約70msの余白があるため、波形を完全に保存する用途には向きません。実Chromeで符号化結果を復号し、周波数、音量、左右分離、複合音との誤差、末尾の保持を検証します。

`mp3-cover.ts`は[ID3v2.3の画像埋め込み規格](https://id3.org/id3v2.3.0)に沿い、曲名を表すTIT2の後ろに表紙を表すAPICフレームを生成します。Apple Musicで表示できた確認用ファイルと同じく、画像バイトをそのまま記録します。曲名はASCIIならLatin-1、それ以外はBOM付きUTF-16LEで日本語や絵文字を保持します。画像はJPEGまたはPNG、4 MiBまでです。音声フレームの再圧縮は行いません。

PNG原本の構造検査は[PNG仕様のアニメーション定義](https://www.w3.org/TR/png-3/#4Concepts.APNG)に従い、acTLの宣言フレーム数、fcTL/fdATの連番と順序、各フレームのデータと画像内範囲も確認します。先頭静止画をアニメーションに含める構成と含めない構成、単一フレームを扱い、欠落は再試行対象の失敗にします。原本バイトの変更、復号、保存先や外部送信の追加はありません。

ISO画像原本の検査はboxを逐次走査し、必要な種類の位置だけを保持します。mdatの範囲照合でも全box配列を作りません。拡張機能では既に読み取ったbufferを検査Workerへ所有権ごと渡し、完了・失敗・中止・20秒期限でWorkerを終了します。画面側のイベント処理を妨げずに中止でき、外部通信・永続保存は追加しません。

ISO画像に動画トラックがある場合は[original-image-tracks.ts](original-image-tracks.ts)でstsz/stz2のサイズ、stscのチャンク対応、stco/co64の位置、sttsのサンプル数を照合します。各チャンクの全サンプルがmdatに収まることを確認し、主画像が残っていても後続フレームの欠落を成功にしません。サンプルやチャンクを配列化せず検査し、画像のコーデック対応や再圧縮には依存しません。

`image/apng`は保存形式の判定時に`image/png`へ正規化します。原本のバイト列とPNGの拡張子を保ち、通常のPNGと同じ全フレーム・CRC検査を通します。

明示PNG保存では、シグネチャと復号可能性を確認した原本PNGを再圧縮せず再利用し、配信ヘッダーの有無や誤りによらず出力のMIMEを`image/png`へ揃えます。

AVIFのmdat範囲は`iso-media-ranges.ts`で一度索引化し、項目のextentと動画チャンクで共有して二分探索します。固定回数のtop-level走査後は全boxを読み直しません。保持するのは非空mdatの開始・終端だけで、Float64Arrayへ1区間16バイトで格納します。全box・extent・サンプルのオブジェクト配列は作らず、Worker中断と期限も維持します。
