# Proposal

## Why

RssSpool v1.0.0 は設定と本体コードを分離しているが、長期運用で Node.js・`cf` CLI・Cloudflare Workers の `compatibility_date` や Durable Object SQLite スキーマが更新された際、既存のデプロイ済み環境を安全かつ簡単に追従させる仕組みがまだない。v1.0.0 直後のスキーマが単一版のうちに、バージョン自己申告・順方向スキーマ移行・`cf` レンジ管理・`rssspool upgrade` コマンドの基盤を整備し、将来の破壊的変更や長期放置からの更新でもデータを守れるようにする。

## What Changes

- **`rssspool upgrade` コマンドの追加**: 番組プロジェクト内で Node.js 要件検査、プロジェクト足場（`package.json` の推奨 `cf` レンジと `scripts`・`.gitignore`）の非破壊同期、`--dry-run` 差分プレビュー、事前診断・ビルド確認、Cloudflare への再デプロイを一貫して行う `rssspool upgrade`（`npm run upgrade`）を追加する。
- **`cf` 依存のレンジ管理（方式 2A）**: `init` と `upgrade` が書き出す `cf` 指定を単一固定（`1.4.0`）からパッチ追従レンジ（`~1.4.0`）へ変更し、`doctor` / `deploy` / `upgrade` で許容レンジとの互換性を外部依存なしで検証する。
- **認証付き `GET /publish` によるクラウド状態の自己申告**: `GET /publish` の JSON 応答に `rssspoolVersion`・`compatibilityDate`・`doSchemaVersion`（SQLite の `schema_version` テーブルの実スキーマ版）・`targetSchemaVersion`・`r2Format` を追加し、CLI はローカル `.rssspool-state/deploy.json` にキャッシュせず毎回クラウドから正本を取得する（v1.0.0 既存 Worker は `doSchemaVersion = 1` として後方互換に解釈）。
- **DO SQLite の順方向ステップマイグレーションとダウングレード保護**: `Publisher` DO に専用 1 行テーブル `schema_version` に基づく `v1 → v2 → ...` の段階マイグレーション基盤（`blockConcurrencyWhile`＋各ステップ `transactionSync`）と、逆マイグレーション非提供時のダウングレード拒否（`schema_version > targetSchemaVersion` で無書き込みのままフェイルクローズしつつ R2 静的配信は維持）を追加する。
- **不可逆スキーマ変更時のデプロイ前確認ゲート**: `deploy` および `upgrade` が Worker アップロード前にクラウドの実 `doSchemaVersion` を確認し、スキーマ版が上がる場合や確認不能時に不可逆変更の警告・明示確認（非対話時は `--allow-schema-upgrade` 相当の明示フラグなしなら停止）、ダウングレード検知時はアップロード前拒否を行う。
- **公開ガイド・英日 CLI メッセージの更新**: `upgrade` コマンド、アップグレード手順、スキーマ移行確認とダウングレード制約を英日 CLI 辞書および公開ガイド（`operations.md` / `operations_ja.md` 等）へ反映する。

## Capabilities

### New Capabilities
- （なし。既存の `npm-cli` と `site-publication` の要件拡張として整理する）

### Modified Capabilities
- `npm-cli`: `rssspool upgrade` コマンド、プロジェクト足場と `cf` レンジ指定（`~1.4.0`）の同期・互換チェック、認証付き `GET /publish` によるクラウド実状態の都度確認、不可逆スキーマ移行時のデプロイ前確認ゲート・ダウングレード事前拒否、および英日 CLI 翻訳の対象拡張を追加する。
- `site-publication`: 認証付き `GET /publish` での実行版・互換日・DO スキーマ版の返却、DO SQLite の `schema_version` テーブルによる順方向ステップマイグレーション、およびダウングレード検知時の書き込み拒否（R2 静的配信継続）を追加する。

## Impact

- **コード**: `src/worker-core.js`, `src/worker-build.js`, `src/cloudflare.js`, `src/deploy.js`, `src/commands.js`, `src/i18n.js`
- **テスト**: `test/cli.test.js`, `test/deploy.test.js`, `test/i18n.test.js`, `workers/site.workers.js`, `workers/new-features.workers.js`
- **ドキュメント**: `docs/roadmap.md`, `docs/decisions/0009-upgrade-and-schema-migration.md`, `docs/operations.md`, `docs/operations_ja.md`, `docs/quick-start.md`, `docs/quick-start_ja.md`, `README.md`, `README_ja.md`
- **依存関係**: 新規外部パッケージは追加しない（軽量なバージョン比較を自前実装）。v1.0.0 の R2 キー構造・既存 DO データ・公開 URL 互換性を維持する。
- **対象外（後続バックログ）**: GitHub Actions 自動デプロイ雛形（アイデア 4）、`doctor` 等での外部レジストリ照会による更新・非推奨通知（アイデア 5）、逆マイグレーション（`v2 → v1`）。
