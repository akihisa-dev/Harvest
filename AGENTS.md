# Harvest リポジトリ指示

## 作業範囲

- 作業は `main` で行います。別作業との重複を避ける場合も、新しいブランチは作成しません。
- 製品機能、画面、対象サイト、保存情報、外部送信、権限、公開先、配布方法は明示依頼がある場合だけ追加します。権限を変えずに対象サイトを増やす場合も同様です。
- セキュリティ、権限、データ処理、ビルド、GitHub 運用を変更したら、関連文書も更新します。

## 編集先と生成物

- Manifest V3 の正本は `manifest.template.json` です。画面の HTML・CSS は `app/`、翻訳は `_locales/` に置きます。
- [src/core/](src/core/README.md) には DOM や Chrome API に依存しない共通処理を置き、モジュールの参照先も `core/` 内に限ります。
- 画面操作、ページの読み取り、通信、Chrome API の呼び出しは [src/extension/](src/extension/README.md#実行場所と依存方向) に置きます。ページに注入する `content/` の関数は実行時の import を使いません。

`dist/extension/` は直接編集しません。`pnpm build` で全体が置き換わるため、ビルドやそれを含む検証の前に既存の差分を確認します。

[同梱対象](scripts/build/artifact-plan.mjs) にはテスト、ビルド用スクリプト、文書も含まれます。`dist/extension/` の生成差分は変更元と同じコミットに含め、`dist/` 内の他の生成物はコミットしません。

## 権限と利用者データ

- `permissions`、`optional_permissions`、`host_permissions` の追加は、必要な機能を特定し、対象、取得・変更する情報、利用者への影響を説明して承認を得てから行います。
- 利用者データを扱う変更では、取得内容、保存先、保持期間、削除方法、移行、外部送信、失敗時の挙動を明記します。既存データを黙って削除・上書きしません。
- ページや Worker から受け取る値は受信時に検証します。通信先や認証情報の扱いは [SECURITY.md](SECURITY.md) に従います。
- 文字列の表示には `textContent` などの安全な DOM API を使い、HTML として実行しません。拡張機能ページに外部スクリプトを読み込みません。
- 目的に必要のない通信、解析、広告、リモートコード、保存情報を追加しません。

## 依存関係

- 依存パッケージは必要性、保守状況、脆弱性、ライセンスを確認してから追加します。版番号を完全に固定し、`pnpm-lock.yaml` を更新します。
- pnpm は `package.json` の `packageManager` と `pnpm-lock.yaml` で同じ版番号に固定します。通常設定は `pnpm-workspace.yaml` に置き、`.npmrc` はレジストリと認証の設定に限ります。

## 検証

該当する最も広い検証を選び、含まれる確認を個別に繰り返しません。

| 変更内容・実施時点 | 実行する検証 |
| --- | --- |
| 通常の変更（文書・版番号のみの変更を含む） | `pnpm verify` |
| 動作・画面の変更 | `pnpm verify` の後、影響する Chrome テストだけを実行。レイアウト変更なら `node --test tests/ui-layout.browser.mjs` |
| 広範囲の変更・公開前 | `pnpm verify:full`（`verify` と全 Chrome テスト） |
| タグ作成・リリース前 | `pnpm verify:release`（`verify:full` とリリース条件の確認） |

`pnpm verify` はビルドと型検査を含みます。テストを単独で実行するときは、ソース変更後に未ビルドなら先に `pnpm build` を実行します。

[`pre-push` フック](CONTRIBUTING.md#gitフック) は `pnpm verify` に続いて `pnpm check:generated` で生成物のコミット漏れを検査します。[プッシュ前の検証方針](CONTRIBUTING.md#push前のローカル検証) に従い、GitHub Actions で同じ検証を繰り返しません。

## バージョン管理

版番号の正本はルートの `package.json` にある `version` です。`MAJOR.MINOR.PATCH` の3つの整数で表し、明示依頼がある場合だけ更新します。

- **通常の更新**では、現在の版に未反映のコミットを対象にします。
- **全履歴の再計算**では、初回コミットから現在までを対象にします。特定の版への移行を理由に過去のコミットを除外したり、累積した番号をリセットしたりしません。

対象を古い順に読み、各コミットの変更内容と互換性から区分を決めて順次加算します。番号更新だけの専用コミットも確認記録に残し、加算からは除きます。

| 区分 | 判断基準 | 加算時に 0 に戻す項目 |
| --- | --- | --- |
| MAJOR | 公開機能・保存形式・設定の互換性を壊す変更 | MINOR と PATCH |
| MINOR | 互換性を保つ機能追加 | PATCH |
| PATCH | 不具合修正、文書、テスト、ビルド、保守 | なし |

`pnpm version:next -- patch minor patch` のように区分を順に渡すと、ファイルを変更せずに候補を確認できます。

更新時は `package.json` と `manifest.template.json` の版番号を揃え、ビルドで生成した `dist/extension/manifest.json` と関連する生成差分を同じ専用コミットに含めます。`pnpm version:check-staged` で3ファイルの版番号の一致と、更新時の同時登録を確認します。
