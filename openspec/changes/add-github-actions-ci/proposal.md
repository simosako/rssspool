# Proposal

## Why

RssSpool v1.1.0 で `rssspool upgrade` と安全なスキーマ移行基盤が整ったが、配信者が長期運用する中でローカル PC の Node.js 環境を保守し続けたり、小さな設定・CSS 変更やバージョンアップのたびに端末からデプロイ操作を行ったりする負担が残っている。既存のローカル単独運用をそのまま保ちつつ、プライベートリポジトリと GitHub Actions（＋Dependabot）による最小負担の自動運用オプションを CLI 一発生成と英日ガイドで提供する。

## What Changes

- **`rssspool ci init` コマンドと `rssspool init --ci github` の追加**:
  - 既存プロジェクト向けに `rssspool ci init [--force] [--dry-run]` を追加し、新規作成時にも `rssspool init <dir> --rss <url> --ci github` で CI 設定一式を同梱できるようにする。
  - 生成物: 自己完結 `.github/workflows/rssspool.yml`、`.github/dependabot.yml`（`rssspool`・`cf` のグループ更新と `github-actions` 更新）、および `.gitignore` への `.rssspool-state/deploy.json` 追跡許可（`!/.rssspool-state/`・`/.rssspool-state/*`・`!/.rssspool-state/deploy.json`）の非破壊追記。
- **GitHub Secrets 2 個化と安全ガード（方式 1A・2A・4A・案 X）**:
  - 既存 `.rssspool-state/deploy.json` から `hostname` と `accountId` を読み取り、ワークフロー YAML の `env`（`RSSSPOOL_DOMAIN`・`CLOUDFLARE_ACCOUNT_ID`）へ自動転記することで、手動登録する Secrets を `CLOUDFLARE_API_TOKEN` と `RSSSPOOL_PUBLISH_TOKEN` の 2 個に最小化する（未デプロイ時は空プレースホルダーを出力し、ジョブ冒頭で安全停止）。
  - ワークフロー冒頭で `github.event.repository.private == true` を必須検証（公開リポジトリなら即停止）、`permissions: { contents: read }`、`concurrency` 排他制御、Dependabot PR を含む Secrets 不要の PR 検証（`preview`＋`deploy --dry-run`）、`main` push 時の `deploy --yes`（不可逆スキーマ移行時は安全停止）、`workflow_dispatch` での手動 `deploy` / `upgrade` / `sync` / `doctor`＋`allow_schema_upgrade` チェックボックスを備える。
  - CLI 本体の既存ローカル対話運用・他社 CI 向け非対話契約（`CLOUDFLARE_ACCOUNT_ID`・`--domain` 明示必須）は一切変更しない。
- **英日 CLI 案内と公開ガイド整備**:
  - `rssspool ci init` のヘルプ・結果案内（登録すべき Secrets と `RSSSPOOL_PUBLISH_TOKEN` の安全な確認方法、ブラウザ手順および任意の `gh` 時短コマンド）・エラーを英日で提供する。
  - 英日公開ガイド `docs/github-actions.md` / `docs/github-actions_ja.md` を新設し、`README*.md`・`docs/operations*.md`・`docs/quick-start*.md` から導線を追加する。あわせて Cloudflare API トークン権限の検証可能範囲を確認・記録する。

## Capabilities

### New Capabilities
- （なし。既存の `npm-cli` の要件拡張として整理する）

### Modified Capabilities
- `npm-cli`: `rssspool init --ci github` と `rssspool ci init [--force] [--dry-run]` による GitHub Actions ワークフロー・Dependabot 設定・`.gitignore` 例外（`deploy.json` のみ追跡許可）の一括生成、英日ヘルプ・案内・エラー翻訳の拡張、および既存ローカル運用の互換維持を追加する。

## Impact

- **コード**: `src/commands.js`, `src/deploy.js`（または新規 `src/ci.js` へ分離し `package.json` の `files` を更新するか `design.md` で確定）, `src/i18n.js`
- **テスト**: `test/cli.test.js`, `test/deploy.test.js`, `test/i18n.test.js`（および生成 `.gitignore` の `git check-ignore`・生成 YAML 構文/ガード検証）
- **ドキュメント**: `docs/roadmap.md`, `docs/decisions/0010-github-actions-ci.md`, `docs/github-actions.md`, `docs/github-actions_ja.md`, `README.md`, `README_ja.md`, `docs/quick-start.md`, `docs/quick-start_ja.md`, `docs/operations.md`, `docs/operations_ja.md`
- **依存関係**: 新規外部パッケージは追加しない（YAML はテンプレート生成・文字列エスケープを厳格検証）。既存のローカル単独運用・R2 キー構造・DO SQLite スキーマには一切影響しない。
- **対象外**: 初回からの完全 GitHub 完結（ローカル Node.js なしでの自動コミットバック）、公開リポジトリでの CI 運用、Reusable Workflow の提供。
