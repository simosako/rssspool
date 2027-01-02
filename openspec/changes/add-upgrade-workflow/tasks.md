# Tasks

## 1. DO SQLite スキーママイグレーションと認証付き状態自己申告

- [x] 1.1 `src/worker-core.js` に専用 1 行テーブル `schema_version` による順方向ステップマイグレーション（`blockConcurrencyWhile`＋各ステップ `transactionSync`、v1.0.0 既存データの `0 → 1` 正規化、テスト用マイグレーション注入対応）とダウングレード拒否（`schema_version > targetSchemaVersion` 時の無書き込み・書き込み全拒否・構造化ログ `schema_downgrade_rejected`・R2 静的配信継続）を実装し、`workers/new-features.workers.js` で v1 正規化・`v1 → v2 → v3` 多段移行・途中失敗ロールバックと再起動冪等性・ダウングレード拒否時の GET/HEAD 継続を検証する
- [x] 1.2 `src/worker-build.js` と `src/worker-core.js` を拡張し、認証付き `GET /publish`（および `Publisher.getStatus()`）が既存 `workerBuildId` / `publisherBuildId` に加えて `rssspoolVersion`・`compatibilityDate`・`doSchemaVersion`・`targetSchemaVersion`・`r2Format`・`schemaCompatible` を返すようにし、`workers/new-features.workers.js` と `test/deploy.test.js`（実 `workerd` バンドル検証）で認証成功・無認証拒否・後方互換を検証する

## 2. `cf` バージョンレンジ管理とプロジェクト初期化

- [x] 2.1 `src/cloudflare.js` に外部依存なしの軽量バージョン比較と `cf` レンジ指定（推奨 `~1.4.0`、`1.4.x` 互換判定）を実装し、`src/commands.js` の `initProject` が `cf: "~1.4.0"` と `upgrade` スクリプトを書き出すよう更新して、`test/cli.test.js` と `test/deploy.test.js` で `1.4.x` 許容・レンジ外拒否・初期化出力を検証する

## 3. クラウド状態確認・スキーマ移行ゲートと `rssspool upgrade`

- [x] 3.1 `src/deploy.js` に認証付き `GET /publish` の都度取得（ローカル `.rssspool-state/deploy.json` へキャッシュしない、v1.0.0 応答の `doSchemaVersion = 1` 後方互換フォールバック付き）と `doctor` での稼働版・互換日・DO スキーマ版表示を実装し、`test/deploy.test.js` で既存環境・v1.0.0 応答・未認証／未デプロイ時の挙動を検証する
- [x] 3.2 `src/deploy.js` の `runDeploy` と `waitForBuildPropagation` にアップロード前の不可逆スキーマ移行確認ゲート（`--allow-schema-upgrade`、非対話時は `--yes` のみでは不許可）、ダウングレード事前拒否、`GET /publish` 取得不能時の安全側確認、および伝播確認での `schemaCompatible === false` 検知を実装し、`test/deploy.test.js` で全分岐を検証する
- [x] 3.3 `src/commands.js`・`src/deploy.js`・`src/i18n.js` に `rssspool upgrade` コマンド（`--domain`, `--yes`, `--dry-run`, `--allow-schema-upgrade`, `--rotate-publish-token`, `--skip-deploy`）、Node.js 要件検査、`package.json`・`.gitignore` の非破壊同期、英日メッセージおよびヘルプ翻訳を実装し、`test/cli.test.js`・`test/deploy.test.js`・`test/i18n.test.js` で v1.0.0 形式プロジェクトの同期・独自設定保持・`--dry-run` 無変更・未デプロイ時停止・英日出力と秘密保護を検証する

## 4. 公開ドキュメント・配布物・統合検証

- [x] 4.1 `README.md` / `README_ja.md`、`docs/quick-start.md` / `docs/quick-start_ja.md`、`docs/operations.md` / `docs/operations_ja.md` に `rssspool upgrade`・`cf` レンジ管理・スキーマ移行確認・ダウングレード制約を反映し、英日 CLI の `--help` と記載コマンド・フラグの一致およびリンク整合を検証する
- [x] 4.2 `npm pack` 配布物をリポジトリ外のクリーン環境へ導入し、v1.0.0 形式の擬似プロジェクトに対する `rssspool upgrade --dry-run`・足場同期・`doctor`・`deploy --dry-run` と 18 ファイル構成（意図しない混入・欠落なし）を確認する
- [x] 4.3 `npm test`、`npm run test:workers`、`npm run pagination:verify`、`OPENSPEC_TELEMETRY=0 openspec validate --all --strict`、`git diff --check` の全件通過を確認し、`docs/roadmap.md` と `docs/decisions/0009-upgrade-and-schema-migration.md` に実装・検証結果を記録する

## Workflow follow-up

- レビューと必要に応じて Cloudflare 実機検証（v1.0.0 環境から新版へのアップグレード疎通と撤去）を完了した後、Change をアーカイブして仕様を本体へ同期する。
