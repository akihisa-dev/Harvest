# 開発への参加

1. 変更の目的と利用者への影響を書き、独立した目的ごとに作業とcommitを分けます。作業はmainで行い、新しいブランチは作成しません。別作業との重複回避を理由にブランチへ分離することも禁止します。
2. 変更・必要な文書・生成物を揃え、通常は`pnpm verify`で基本確認し、動作・画面の変更には関連するChromeテストだけを追加します。広範囲の変更と公開前は`pnpm verify:full`を実行します。成功した同一HEAD・同一条件の検証結果は再利用し、両方を続けて実行しません。
3. 通常の実装・修正・Issue対応ではversionを更新しません。明示されたバージョン更新時に、未反映のコミットを古い順に読み、各区分を順次加算して専用コミットにまとめます。全履歴の再計算を依頼された場合は初回コミットから現在までを対象とし、途中の版への移行で範囲を区切ったり番号をリセットしたりしません。区分の判断と同期規則は[AGENTS.mdのバージョン管理](AGENTS.md#バージョン管理)を参照してください。`pnpm version:next -- patch minor patch`などで次の候補を表示できます（ファイルは自動変更しません）。
4. バージョン更新時は`package.json`、`manifest.template.json`、生成済み`dist/extension/manifest.json`の同じversionを専用コミットに含めます。ソース変更で生成物が変わる場合は`dist/extension/`を`pnpm build`で更新し、同じcommitに含めます。`dist/extension/`以外の`dist/`生成物はcommitしません。
5. stageするpathを明示し、`git add .`と`git add -A`は使いません。秘密情報、無関係な変更を含めません。
6. レビューの指摘を解決してから取り込みます。

版番号の形式は、Harvestの規則としてドットで区切る3つの整数に限定します。さらに[Chromeのmanifest version条件](https://developer.chrome.com/docs/extensions/reference/manifest/version)に従い、各数値は0〜65535、先頭の余分な0と全桁0は不可とします。`-beta.1`・`+build.1`等の接尾辞も受け付けません。版検査、manifest検査、ステージ済み検査、ビルド、ZIP作成、採番は`scripts/lib/extension-version.mjs`で同じ条件を確認します。採番は加算ごとに検査し、上限を超えた場合は番号を自動で繰り上げず停止します。

## 開発環境と依存関係

対応OSはWindowsとmacOSです。Linuxでの動作保証や実機検証は完了条件に含めません。共通処理の移植性を保つため、一時フォルダーは引き続きOSの一時領域を使用します。

pnpmは`package.json`の`packageManager`と`pnpm-lock.yaml`で12.5.1に固定します。通常設定は`pnpm-workspace.yaml`に置き、`.npmrc`はregistry/authentication設定が必要な場合だけ使います。pnpmの版を変えるときは、`package.json`、lockfile、`scripts/check-runtime.mjs`を同じ変更で揃えます。依存導入では`pnpm install --frozen-lockfile`を使います。

## コミットとタグ

通常のcommit件名は`<type>[!]: <日本語の説明>`とし、番号・採番区分・将来の更新予定を記載しません。バージョン更新専用コミットは`chore: <更新後のversion> <日本語の説明>`とし、本文に加算前の版、反映範囲の開始・終了コミットID、各区分を記録します。更新済みの範囲と専用コミット自身を次回に再加算しません。typeは`feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`revert`から選びます。複数ファイル、version更新、運用変更を含むcommitの本文には`scope:`、`目的:`、`内容:`、`確認:`、`影響:`を記載します。

通常のcommitではGit tagを作りません。tagまたはreleaseは明示依頼がある場合だけ行い、実施前に`pnpm verify:release`を通します。tagはpackage versionと一致する未使用の`v<version>`を対象commitへ注釈付きで作成します。commit後はcommit IDと残存差分を確認します。

## Gitフック

Git hookは`pre-commit`でstage済み差分の空白エラーと3つのversion一致と、番号更新時の同一commit登録を確認し、`pre-push`で`pnpm verify`を実行し、続けて`pnpm check:generated`で再生成した配布物のコミット漏れを拒否します。設定時のGitルート照合ではOSに応じて区切り文字と末尾区切りを正規化し、別リポジトリへの誤設定を拒否します。新しいcloneでhookを有効にするには`pnpm setup:hooks`を実行してください。`pnpm verify`などの通常確認も、hook未設定または別の場所を指している場合は`pnpm setup:hooks`の実行方法を案内して停止します。GitHub Actionsは使いません。release前は`pnpm verify:release`を実行します。

## ビルド処理の構成

`pnpm verify`の型検査はビルド中のTypeScriptコンパイルが担当し、型エラーがあれば後続の検証へ進まず停止します。同じソースを直後に再検査せず、配布物を生成せずに型だけ確認する場合は`pnpm typecheck`を使います。core/Workerの別の型環境や依存方向は、引き続き`pnpm check:architecture`で検査します。

Node/pnpmの版確認は`scripts/lib/runtime.mjs`で共用します。`check-runtime.mjs`は開発用としてGitフック設定も必須にします。`package:extension`は版確認だけを行い、Git管理外へ取り出した配布ソースからもZIPを再作成できます。開発リポジトリの`verify`・push前検証のフック確認は変わりません。同梱ソースの回帰テストでは実際にZIPを作り、展開後の全ファイルも照合します。テストの一時ディレクトリでは導入済みの固定依存を参照します。単独実行時も、このテストのZIP作成コマンドだけは通常の `pnpm verify` 内と同様に自動再インストールを行わず、呼び出し元の依存管理情報が変わらないことを確認します。

Windowsでは既存の配布ZIPを置き換える前に、一時ZIPを開き直して配布対象のファイル一覧と各ファイルの展開内容のSHA-256を元ファイルと照合します。破損や不足がある場合は以前のZIPを保持して停止します。Windows以外でもPowerShell Coreがあれば `HARVEST_TEST_WINDOWS_ZIP=1 node --test tests/archive-transaction.test.mjs` でこの経路を検査できます。

`src/extension/`は実行場所と責務ごとのサブディレクトリを持ち、配布物の`app/`にも同じ階層を保ちます。パネルとバックグラウンドの入口は従来どおり`app/index.js`と`background.js`です。同梱ライブラリは`app/vendor/`へ配置し、Mediabunnyの参照は構文解析で取り出し、参照元からの相対パスへビルド時に変換します。配布コードに解決前の `harvest-vendor-` で始まる参照が残ると検査で該当ファイルを示します。`check:build`はimportだけでなく`new URL(..., import.meta.url)`によるWorker等の参照先も確認します。

`pnpm check:architecture`は依存方向・実行時循環・ページ注入関数の実行時import・coreとWorkerの型環境を検査します。通常の`verify`に含まれるため、新しいモジュールも同じ境界を守る必要があります。動的importの参照先も文字列リテラルで指定し、変数経由で依存検査をすり抜けないようにします。詳細は[src/extension/README.md](src/extension/README.md)を参照してください。Nodeで生成済みJavaScriptを検証する際の形式推測をなくすため、packageのモジュール形式は`type: module`で明示しています。

[scripts/build.mjs](scripts/build.mjs) はコマンドの入口です。[build/pipeline.mjs](scripts/build/pipeline.mjs) がコンパイルから配布までの順序を、[build/runtime.mjs](scripts/build/runtime.mjs) が実行コード・ページ注入用スクリプト・同梱ライブラリの配置を担当します。これらのモジュールを読み込むだけではビルドを開始しません。

コンパイル結果はビルドごとの一時領域内で配置します。`core/` はディレクトリごと移動し、`extension/` のJavaScriptはすべて構文解析してMediabunnyの参照を解決します。変換不要ならファイルを移動し、JXLの参照は配置後に変換します。準備が完了するまで既存の配布物には触れません。

[build/artifact-plan.mjs](scripts/build/artifact-plan.mjs) は画面・画像と対応ソースの配置先を定義し、生成と `check:build` が同じ定義を参照します。対応ソースには `src/` のTypeScriptと指定したREADME、`third_party/` の通知と来歴を収録します。文書や第三者資料の追加時はこの一覧も更新してください。ローカルのログや一時ファイルは元の場所に残し、配布物に含めません。`scripts/` と `tests/` の下に追加する補助モジュールも階層を保って収録し、検査では正本との内容一致を確認します。`SOURCE.md`は対応ソース側にも同名で収録し、配布ソースからの再ビルドでも入力が欠けないようにします。ソースと生成コードの依存検査は [lib/module-references.mjs](scripts/lib/module-references.mjs) の構文解析を共用し、WorkerへのURL参照と実行時importを区別します。

`tests/pre-push.test.mjs` と `tests/store-assets.test.mjs` は開発リポジトリのフックと掲載画像を使うため、開発側の `pnpm test` で実行し、配布ソースからは除外します。ライセンスと対応ソースの照合は `tests/distribution-source.test.mjs` として配布ソースにも残します。取り出したソースの検証手順は [SOURCE.md](SOURCE.md) に記載しています。

アプリアイコンは`assets/brand/harvest-geometric-logo.svg`を正本とし、`pnpm icons:generate`で濃いグレーの角丸背景と白いロゴを組み合わせます。Chromeと既存の開発用Playwrightを使い、`assets/icons/`の16/32/48/128pxと`assets/brand/harvest-logo-master.png`の1024px画像を生成します。輪郭のギザつきを抑えるため、各出力寸法の4倍でベクターを描画し、縦横を半分にする縮小を2回行います。形・配置・色と出力寸法は維持します。更新後は通常のビルドで配布物へ反映します。紹介画像のアイコンも更新する場合は、macOSで`swift store/generate-screenshots.swift --promo-only`を実行します。

[build/output-transaction.mjs](scripts/build/output-transaction.mjs) は一意の一時フォルダー、既存配布物の退避、完成した配布物への置換と失敗時の復元を管理します。準備が失敗した場合は既存配布物を保持し、置換が失敗した場合は元へ戻します。復元も失敗した場合は退避先を残してエラーに表示します。失敗時の復元は一時フォルダーを使った自動テストで確認します。

## 同梱ライブラリ

JXL出力には`@jsquash/jxl` 1.3.0（Apache-2.0）を使用します。単一スレッド用エンコーダー、WebAssembly、初期化ヘルパーだけを拡張機能へ含め、ワーカー内で初期化します。この経路では`wasm-feature-detect`を使用しないため、同パッケージはnpmの間接依存にだけ残し、配布しません。実行時に外部からコードを取得しません。JXLの追加分は非圧縮で約1.4 MBです。`tests/jxl-pixels.browser.mjs`は実拡張のWorkerを通って保存されたJXLを既存依存の復号器で読み、不透明・半透明PNGの寸法と全RGBAを比較します。復号器はテスト専用で、製品の実行コードには追加しません。`HARVEST_TEST_EXTENSION_DIR`で隔離コピーを指定でき、Workerの画素消失を注入した場合の検出も確認できます。内部のlibjxl・Brotli・Highway・skcmsと生成ランタイムの表示は`third_party/jxl/THIRD-PARTY-NOTICES.txt`を正本とし、配布物と対応ソースへ含めます。`provenance.json`のSHA-256がエンコーダーと一致しない場合はビルドを止め、更新時にライセンスの由来も再確認します。

WebMからMP4への変換には`mediabunny` 1.61.0（MPL-2.0）を完全固定で使用します。ブラウザー標準のWebCodecsで映像・音声を変換し、コンテナー解析とMP4組み立てを同ライブラリが担当します。開発用の`esbuild` 0.28.2（MIT）で必要な公開APIから到達するコードだけをまとめ、約428 KiBのブラウザー用コードとライセンスを同梱します。esbuildは配布する実行コードに含めず、プラットフォーム別の固定バイナリを利用するためインストールスクリプトも許可しません。ネットワーク上の入力を受け付ける開発サーバー用途では使用しません。型定義用の推移依存も配布実行コードには含めません。Mediabunnyのグローバル型とTypeScriptのDOM型の競合を避けるため、`vendor-modules.d.ts`に使用するAPIだけの境界を置き、型検査全体は省略しません。

`scripts/mediabunny-build.mjs`は固定版の読みやすい変換モジュールにある映像変換iteratorだけを補正します。1.61.0はWebMの表示時間が不明なフレームを長さ0で返し、Conversionがそのフレームを除外するためです。`src/core/video-sample-timing.ts`は既知の長さと表示時刻を維持し、長さ0だけを次のフレームの表示時刻、末尾ではコンテナーの終端から補います。FPSを仮定せず、音声の変換経路は変更しません。終端が確認できない場合は欠落した動画を成功扱いせず、変換失敗として返します。先読みは1フレームに限り、完了・中止・失敗で解放します。

上流モジュールの補正対象が一意に見つからない場合はビルドを停止します。依存を更新する際はこの補正の必要性と位置を再確認してください。MediabunnyのMPL-2.0ライセンスは維持し、改変済みの編集用ソースを`source/vendor/mediabunny/conversion.ts`へ同梱します。未改変部分の固定ソース入手先と再生成手順は`SOURCE.md`に明記し、補正の定義と独立したヘルパーも配布ソースへ含めます。`tests/webm-tail.browser.mjs`でDefaultDurationの有無、VFR、Opus音声を含む小さいfixtureを実拡張機能のMP4・recommend保存で確認します。動画生成と出力検査は`tests/support/media-fixture-page.mjs`の別ページで未改変の上流bundleを使い、製品用コードへテスト専用APIを残しません。

YouTubeの映像・音声結合にも同じMediabunnyを使用します。AVC/AACのパケットを再圧縮せずにMP4へ書き込みます。新規依存・外部実行コード・別アプリは追加せず、`youtube-mux.ts` の同梱ライブラリ参照だけを既存のビルドで解決します。配信処理と一時ページの所有権は [src/extension/README.md](src/extension/README.md#youtube専用の取得経路) に記載しています。`tests/youtube*.test.mjs` は実際の認証データを使わずに取得と結合を検証します。

## MP3の音声保存

音声のMP3圧縮は`src/core/mp3-encoder.ts`と関連モジュールによる自作実装です。MP3エンコード用の依存は追加していません。既存Mediabunnyは動画内の主音声の読み取りとPCMへの展開だけに使用し、`workers/audio-codec.ts`の参照をビルド時に同梱ライブラリへ解決します。制限と規格の出典は`src/core/README.md`、メモリとWorkerの寿命は`src/extension/README.md`に記載しています。`tests/audio-downloads.browser.mjs`で実際のMP3保存、`tests/mp3-encoder.browser.mjs`でChromeによる復号と波形比較を確認します。

## 権限と利用者情報

Chrome権限や対象サイトを広げる場合は必要な操作を説明してください。利用者情報を扱う場合は取得内容、保存先、保持期間、削除方法を文書化します。依存追加前に必要性、保守状況、脆弱性、ライセンスを確認し、版を固定してlockfileを更新します。

## push前のローカル検証

ビルド入力に未コミットの変更があると、送信対象と異なる内容で検証するおそれがあります。フックはビルド入力を検証前後に照合し、未コミットの `dist/extension/` も再生成の前に検出して停止します。入力と生成物を確認して必要な変更をコミットしてください。ビルドと関係のないルートの文書などの作業はそのまま続けられます。

変更はpush前に開発者の環境で必要な検証を完了し、失敗を解消してから共有します。`pre-push`フックでは`pnpm verify`によるビルド・型・共通処理などの基本確認と、`pnpm check:generated`による配布物のコミット漏れ確認を行います。全画面テストは毎回のpushには含めません。変更した動作に対応するChromeテストだけを事前に実行し、番号や文書だけの更新では画面テストを繰り返しません。例えば動画の取得・保存変更なら関連する保存テスト、レイアウト変更なら`node --test tests/ui-layout.browser.mjs`を選びます。広範囲の変更では`pnpm verify:full`、タグ・リリース前には`pnpm verify:release`を実行します。生成物の差分があれば自動登録せず、対象を示して停止します。

GitHub Actionsを導入していないのは意図的な開発方針です。検証失敗をpush後に通知して修正するのではなく、push前に解消し、GitHub側で同じ検証を重複実行する運用は現時点では採用しません。GitHub Actionsが必要になる運用上の理由が生じた場合は、その時点で再検討します。

`pnpm verify:ci`は`pnpm verify:full`に加えて、生成物がcommit済みの内容と一致することを確認するコマンドです。名称はGitHub Actionsの利用を意味せず、commit後にローカルで実行できます。

## 画面の自動確認

`pnpm verify:full` は通常の検証に続けて、`pnpm test:ui` で実際のChrome上の表示と操作を確認します。Chromeが必要です。レイアウトの画面幅と言語の総当たりは行わず、広い画面・狭い画面・高さ不足・英語表示の4ケースで異なる制約を確認します。画面テストのファイルは最大4本まで同時に実行します。動画・音声の符号化や複数Chromeの起動が集中して解析期限を超えないようにするためで、個々のテストが確認する正常・失敗条件は維持します。ブラウザーを起動できない場合は検証失敗として扱い、画面の確認を省略して成功とはしません。利用中のChromeのプロファイルや開いているタブには接続せず、一時的なテスト専用環境を使用します。

画面検証には開発用のPlaywright 1.62.1（Apache-2.0）を完全な版で固定して使用します。導入目的は、CSSの文字列チェックでは検出できない重なり・見切れ・スクロール位置の誤りを実際の表示寸法と操作で検出することです。配布する拡張機能の実行コードには含めません。

拡張機能のHTML・CSS・JavaScriptを読み込み、Chromeから取得するページ情報だけをテスト用の値に置き換えます。外部サイトの読み込みや実際の利用者データは使用しません。

Streamの保存確認は例外として、`tests/support/stream-site.mjs`の仮想HTTPSサイトでChromeのページ読み取り・fetch・downloadsを置き換えずに行います。Cookieによる仮想ログイン、blob再生、Stream／SharePoint一覧型のページ、権限拒否、認証切れを再現し、65 MiBの全体保存・SHA-256一致・保存動画の末尾までの再生を確認します。`tests/support/stream-tls.mjs`は公開されたテスト専用の鍵・証明書で、実サービスの認証情報ではありません。テストChromeだけに証明書の公開鍵指紋と仮想ホストのloopback宛て解決、当該サーバーのポートだけを公開サイトとみなす設定を渡します。普段のChromeやOSの証明書設定、製品のネットワーク制限は変更せず、外部ネットワークにも接続しません。

65 MiBの保存は、StreamとSharePoint一覧へのURL入力、HEAD 405後の範囲GETが206を返す場合と範囲指定を無視して200を返す場合の4ケースで確認します。現在の一覧タブ・埋め込み・iframe・HEAD 501は小さい有効MP4を使い、全ケースで認証、保存完了、全内容の一致、末尾再生と通信回数の確認を維持します。

画面テストのブラウザー、一時プロファイル、ローカルサーバーは [tests/support/browser.mjs](tests/support/browser.mjs) の関数へテストのコンテキスト `t` を渡して作成します。[resources.mjs](tests/support/resources.mjs) が取得の逆順で解放するため、準備途中の失敗でも後片付けが実行され、解放の一つが失敗しても残りを処理します。テストごとの画面操作と期待値は各テストに置きます。

同じ起動条件で独立した画面を繰り返し検査するファイルでは、`pagesForFile()` をファイルの先頭で一度だけ呼び、Chromeの起動と終了をまとめます。返された関数は呼び出しごとに新しいブラウザーコンテキストを作り、Cookieや保存領域を分離します。各テストの終了時にコンテキストを閉じ、Chromeが途中で切断された場合は失敗を報告し、次の呼び出しで起動し直します。実拡張機能や個別の起動条件を使うテストは専用のChromeを起動します。

配布物をHTTPで読み込むテストは [extension-files.mjs](tests/support/extension-files.mjs) で配布フォルダー内のファイルを配信します。`pnpm test` と `pnpm test:ui` はビルド済みの内容を検証するため、ソースを変更した後は先に `pnpm build` を実行します。`pnpm verify:full` はこの順序を含めて実行します。

[短いパネルの保存テスト](tests/short-panel-export.browser.mjs)では、日英それぞれ7寸法で保存準備・中止・失敗・再試行・ZIP保存を1回ずつ実行します。操作時の配色は最小寸法の暗色から寸法ごとに交互に変え、準備前・準備中・中止後・再試行待ち・保存後の配置は各寸法で明暗ともに確認します。

画面の変更では、空の結果、大量の画像グループ、長い状態文、日本語・英語と複数の画面寸法を確認します。320/400px幅と300/400px高さの組合せ、360×800px、700/768×300pxでも、明暗・PDF/recommend・出典設定を切り替え、上下の領域の大きさ、操作ボタンの表示範囲、グループ領域だけのスクロールと最後のボタンへの到達を守ります。失敗した場合は一時フォルダーに画像を保存します。失敗を消すために期待値を緩めず、表示の不具合を修正してください。

状態文が長い場合は上部の表示を最大2行（低い画面では1行）に収め、ボタンが押し出されないようにします。メッセージの全文はDOMと読み上げ向けの通知に保持し、マウスポインターを重ねても確認できます。

保存ZIPは`tests/support/stored-zip-reader.mjs`で中央ディレクトリから全項目を読み、各ファイルの先頭情報・実際の内容とCRC・サイズ・圧縮方式・UTF-8名・格納位置を照合します。CRCの計算は製品の実装を使わず、Node標準zlibのgzip末尾の値を使うため、対応下限のNode 22.0でも検査できます。ZIP単体、画像・原本保存、実Chromeの混在・推奨保存とWorkerのテストで共用し、日本語名・複数ファイルの内容一致と、中央CRCを壊した隔離コピーでの検出を確認します。
