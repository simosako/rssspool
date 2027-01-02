# Proposal

## Why

Node.js 26（npm 11.20+）など最近の npm 環境で `npx rssspool init` 後に `npm install` を実行すると、`esbuild` と `workerd` の `postinstall` に対する `npm warn install-scripts`（`allowScripts` 未設定）と、`cf` → `miniflare` が固定依存する `ws@8.23.1` に対する 4 件の High 脆弱性（`npm audit`）が表示される。`npm audit` の案内に従って `npm audit fix --force` を実行すると `cf@0.8.0` へ破壊的ダウングレードされて動作不能になり、さらに npm 12 以降では未設定のインストールスクリプトが既定でブロックされるため、RssSpool 側で安全な既定設定と既存プロジェクト向けの非破壊移行導線を提供する必要がある。

## What Changes

- `rssspool init` が生成する番組プロジェクトの `package.json` に、以下 2 つの安全な既定フィールドを追加する。
  - `allowScripts`: `{ "esbuild": false, "workerd": false }` — 通常の `optionalDependencies` でネイティブバイナリが導入される 2 パッケージの `postinstall` 実行を明示的に拒否し、サプライチェーン攻撃面を広げずに警告を解消しつつ、将来追加される未知パッケージのスクリプト警告・ブロックは維持する。
  - `overrides`: `{ "miniflare": { "ws@>=8.0.0 <=8.23.3": "^8.23.4" } }` — `miniflare` 配下の脆弱版 `ws`（`8.0.0 - 8.23.3`）だけを修正版へ上書きし、上流が `8.23.4+` や `9.x` に更新された際は自動的に無効化されるようにする。
- `rssspool upgrade`（`planProjectScaffoldSync`）および `rssspool doctor` の足場ズレ検知（`inspectScaffoldDrift`）を拡張し、既存プロジェクト（v1.0〜v1.3）へも非破壊に `allowScripts` と `overrides` の不足分を案内・追記する。利用者が既に `esbuild`/`workerd` の `allowScripts` 設定（ピン留め含む）や `ws` の `overrides` を設定済みの場合は上書きせず尊重する。
- `upgrade` で新たに `overrides` を追記し、かつ自動 `npm install` を実行しなかった場合は、ロックファイルと `node_modules` へ反映するため `npm install` の実行を英日で案内する。
- RssSpool 開発リポジトリ自身の `package.json` についても `allowScripts` とスコープ限定 `overrides` を整合させる。
- 公開ガイド（`docs/operations.md` / `docs/operations_ja.md` および必要に応じて `docs/quick-start.md` / `docs/quick-start_ja.md`）に、`npm audit fix --force` を実行しない注意と `allowScripts` / `overrides` に関するトラブルシューティングを英日で追加する。

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

- `npm-cli`: 番組プロジェクト初期化時の `package.json` への安全な `allowScripts`・`overrides` 出力、既存プロジェクトの `upgrade` による非破壊同期と反映案内、`doctor` での足場ズレ検知と英日メッセージを追加する。

## Impact

- 対象コード: `src/commands.js`, `src/deploy.js`, `src/i18n.js`（新規外部依存なし、配布物 19 ファイル構成を維持）。
- 対象設定・テスト: `package.json`, `package-lock.json`, `test/cli.test.js`, `test/deploy.test.js`。
- 対象ドキュメント: `docs/operations.md`, `docs/operations_ja.md`, `docs/quick-start.md`, `docs/quick-start_ja.md`, `docs/roadmap.md`, 関連 ADR（`docs/decisions/0007-deployment-and-configuration.md` / `0009-upgrade-and-schema-migration.md` 参照）。
- 互換性: 古い npm（`allowScripts` 非対応版）では `package.json` の未知トップレベルフィールドとして無視されるため後方互換を壊さない。破壊的変更なし。
