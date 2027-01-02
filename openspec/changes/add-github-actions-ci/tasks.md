# Tasks

## 1. CI 設定生成モジュールと CLI 統合

- [ ] 1.1 `src/ci.js` を新設し、`package.json` の `files` に `"src/ci.js"` を追加して、自己完結 `.github/workflows/rssspool.yml`（Private Repo 必須ガード・`contents: read`・`concurrency`・PR の Secrets 不要検証・`main` push 自動 `deploy --yes`・`workflow_dispatch` の `action`/`allow_schema_upgrade`・`env` 経由の安全な入力受け渡し・既存 `deploy.json` からの `hostname`/`accountId` 転記と未デプロイ時プレースホルダー）、`.github/dependabot.yml`（`rssspool`・`cf` グループ更新＋`github-actions` 更新）、および `.gitignore` 例外（`!/.rssspool-state/`・`/.rssspool-state/*`・`!/.rssspool-state/deploy.json`）の非破壊・原子的生成（シンボリックリンク拒否・`--force` なし既存上書き拒否・`--dry-run` 無変更）を実装し、`test/ci.test.js`（または `test/deploy.test.js`）で生成 YAML 構造・ガード・一時 Git リポジトリでの `git check-ignore` 挙動を検証する
- [ ] 1.2 `src/commands.js` と `src/i18n.js` に `rssspool ci init [--force] [--dry-run]`（`ci --help`・`ci init --help`・`help ci` 含む）および `rssspool init <directory> [--rss <url>] [--ci github]` を追加し、英日ヘルプ・案内（Secrets 2 件のブラウザ手順＋任意の `gh` 時短コマンド、秘密値非表示）・エラー翻訳を実装して、`test/cli.test.js`・`test/i18n.test.js` で全分岐・既存ローカル単独運用互換・配布物 19 ファイル構成を検証する

## 2. 英日公開ガイドと導線整備

- [ ] 2.1 英日公開ガイド `docs/github-actions.md` / `docs/github-actions_ja.md` を新設し、前提条件（Node.js 24+・Git・Cloudflare・GitHub、グローバル `cf`・`gh` 不要）、初回ローカル構築〜`rssspool ci init`〜Private Repo push〜Secrets 2 件（`CLOUDFLARE_API_TOKEN`・`RSSSPOOL_PUBLISH_TOKEN`）のブラウザ手順と任意の `gh` 時短コマンド（秘密をコマンド引数に含めない安全な方法）、Dependabot PR マージ運用、不可逆スキーマ移行時の `allow_schema_upgrade` 承認、Cloudflare API トークン権限チェックリストを記載して英日対・リンク整合を検証する
- [ ] 2.2 `README.md` / `README_ja.md`、`docs/quick-start.md` / `docs/quick-start_ja.md`、`docs/operations.md` / `docs/operations_ja.md` に `rssspool ci init`・`init --ci github`・GitHub Actions ガイドへの導線（`README.md` は GitHub `blob/main` URL、その他は相対リンク）を反映し、英日 CLI の `--help` フラグ一覧および全リンク・アンカーの整合を検証する

## 3. クリーン環境配布物検証・統合チェック

- [ ] 3.1 `npm pack` 配布物（19 ファイル構成）をリポジトリ外のクリーン環境へ導入し、`rssspool init --ci github` および既存プロジェクトへの `rssspool ci init --dry-run` / `rssspool ci init` / `--force`・一時 Git リポジトリでの `git check-ignore`・英日ヘルプ出力を確認し、一時ディレクトリを削除する
- [ ] 3.2 `npm test`、`npm run test:workers`、`npm run pagination:verify`、`OPENSPEC_TELEMETRY=0 openspec validate --all --strict`、`git diff --check` の全件通過を確認し、`docs/roadmap.md` と `docs/decisions/0010-github-actions-ci.md` に実装・検証結果を記録する

## Workflow follow-up

- レビューと必要に応じて Cloudflare API トークン権限・非対話 CI 相当の実機検証を完了した後、Change をアーカイブして仕様を本体へ同期する。
