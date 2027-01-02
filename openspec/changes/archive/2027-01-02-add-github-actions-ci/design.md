# Design

## Context

See [proposal.md](proposal.md) for motivation and scope. 関連する設計判断は [ADR 0010](../../../docs/decisions/0010-github-actions-ci.md) および [ADR 0009](../../../docs/decisions/0009-upgrade-and-schema-migration.md) に記録している。

現行 v1.1.0 の前提と制約：
- `initProject`（[src/commands.js](../../../src/commands.js)）が生成する `.gitignore` には `/.rssspool-*/` が含まれ、`.rssspool-state/deploy.json` は既定で Git 除外されている。
- 非対話の `deploy` / `upgrade` / `sync`（[src/deploy.js](../../../src/deploy.js)）は、`CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID`・`--domain`（および既存サイト同期時の `RSSSPOOL_PUBLISH_TOKEN`）の明示指定を要求し、`deploy.json` と照合する。
- Step 21 で導入した不可逆 DO スキーマ移行ゲートは、非対話時に `--yes` のみでは停止し `--allow-schema-upgrade` の明示指定を要求する。
- `src/deploy.js` はすでに約 104 KB まで肥大化しているため、CI 設定生成ロジックは独立モジュール `src/ci.js` へ分離するのが保守上適切。

## Goals / Non-Goals

**Goals:**
- 既存のローカル単独運用（対話 OAuth および他社 CI 等の非対話実行）に一切の破壊的変更や挙動変更を加えない。
- 初回ローカルデプロイ後に `npx rssspool ci init` 一発で、自己完結した GitHub Actions ワークフロー・Dependabot 設定・`.gitignore` 例外を生成し、手動登録する GitHub Secrets を 2 個（`CLOUDFLARE_API_TOKEN`・`RSSSPOOL_PUBLISH_TOKEN`）へ最小化する。
- 公開リポジトリへの誤適用・シェルインジェクション・同時デプロイ衝突・秘密漏洩・既存ファイル誤上書きを設計段階で封じる。
- 新規外部依存パッケージを追加しない（YAGNI）。

**Non-Goals:**
- ローカル Node.js なしの初回完全 GitHub 完結（CI からの自動コミットバック `contents: write`）。
- 公開リポジトリでの CI 運用サポート。
- `simosako/rssspool` の Reusable Workflow 提供。
- `gh` CLI を必須依存にすること（ガイドでの任意時短コマンド併記にとどめる）。

## Decisions

### 1. モジュール構成とコマンド体系（`src/ci.js`, `src/commands.js`, `package.json`）
- 新規モジュール `src/ci.js` を作成し、`package.json` の `files` へ `"src/ci.js"` を追加する（配布物は 19 ファイル構成）。
- CLI コマンド：
  - `rssspool ci init [--force] [--dry-run]`（`rssspool ci --help`、`rssspool ci init --help`、`rssspool help ci` に対応）。
  - `rssspool init <directory> [--rss <url>] [--ci github]`（`--ci` の許容値は `"github"` のみ。未対応値は既存データを変更せず非ゼロ終了）。
- `rssspool ci init` はプロジェクトルート確認（`package.json`・`rssspool.feed.json`・`rssspool.json` の存在確認）を行い、番組プロジェクト外での誤実行を防ぐ。

### 2. `.gitignore` の例外設計（Git 親ディレクトリ除外仕様への対応）
- Git は親ディレクトリが `/.rssspool-*/` で除外されていると配下の `!/.rssspool-state/deploy.json` だけでは unignore できないため、次の 3 行セットを非破壊追記する：
  ```gitignore
  !/.rssspool-state/
  /.rssspool-state/*
  !/.rssspool-state/deploy.json
  ```
- これにより `.rssspool-state/deploy.json` だけが追跡対象となり、`.rssspool-build-*`・`.rssspool-secrets-*`・`.rssspool-state/` 内の他ファイル・`.rssspool/` は引き続き除外される。
- `rssspool upgrade` の `.gitignore` 非破壊同期とも競合しない（既存行を消さないため）。

### 3. 生成する `.github/workflows/rssspool.yml` の構造と安全対策
- ワークフロー仕様：
  - `permissions: { contents: read }`（最小権限）
  - `concurrency: { group: rssspool-deploy, cancel-in-progress: false }`（409 競合・並列デプロイ防止）
  - `env`:
    - `RSSSPOOL_DOMAIN`: 有効な `deploy.json` があれば検証済み `hostname`、未デプロイ時は `""`
    - `CLOUDFLARE_ACCOUNT_ID`: 有効な `deploy.json` があれば検証済み `accountId`、未デプロイ時は `""`
    - YAML 出力時は厳格な文字種検証＋ダブルクォートエスケープ（`JSON.stringify`）を行い、YAML インジェクションを防止する。
  - トリガー：
    - `push` / `pull_request`（`main` ブランチ、番組設定・CSS・転送・`package*.json`・`deploy.json`・ワークフロー変更時）
    - `workflow_dispatch`:
      - `action`: `choice`（`deploy` / `upgrade` / `sync` / `doctor`、既定 `deploy`）
      - `allow_schema_upgrade`: `boolean`（既定 `false`）
  - ジョブ内ステップ：
    1. **Private repo 必須チェック**: `if: ${{ github.event.repository.private != true }}` でエラー終了（公開リポジトリでは Secrets 参照や実行前に即停止）。
    2. `actions/checkout@v4`、`actions/setup-node@v4`（`node-version: 24`, `cache: npm`）、`npm ci`。
    3. **`pull_request` 時（Dependabot PR 含む）**: Secrets なしで `npm run preview` と `npm run deploy -- --dry-run --domain "${RSSSPOOL_DOMAIN:-preview.example.com}"` を実行。
    4. **`push` / `workflow_dispatch` 時**:
       - `RSSSPOOL_DOMAIN`・`CLOUDFLARE_ACCOUNT_ID` が空なら「初回ローカルデプロイ後に `npx rssspool ci init --force` を実行してください」と案内して失敗。
       - 必要な Secrets（`CLOUDFLARE_API_TOKEN`、`RSSSPOOL_PUBLISH_TOKEN`）の未設定チェックを秘密値を出力せずに実施。
       - `inputs.action` / `inputs.allow_schema_upgrade` はすべて `env:` 経由（`RSSSPOOL_ACTION`, `RSSSPOOL_ALLOW_SCHEMA_UPGRADE`）でシェルへ渡し、`${{ ... }}` の直接埋め込みを行わない。
       - `push` または `action=deploy`: `npm run preview` → `npm run deploy -- --domain "$RSSSPOOL_DOMAIN" --yes`（`RSSSPOOL_ALLOW_SCHEMA_UPGRADE=true` 時のみ `--allow-schema-upgrade` 追加）。
       - `action=upgrade`: `npm run upgrade -- --domain "$RSSSPOOL_DOMAIN" --yes`（同様に `--allow-schema-upgrade` 制御）。
       - `action=sync`: `npm run sync -- --domain "$RSSSPOOL_DOMAIN"`。
       - `action=doctor`: `npm run doctor -- --domain "$RSSSPOOL_DOMAIN"`。

### 4. 生成する `.github/dependabot.yml`
- `npm`（週次、`rssspool` と `cf` を `rssspool-runtime` グループでまとめて PR 作成）と `github-actions`（週次）を設定し、長期放置でも `rssspool`・`cf`・GitHub Actions ランナー部品の更新 PR が自動で届くようにする。

### 5. 書き込み安全性と案内出力
- 出力先（`.github`, `.github/workflows`, 各ターゲットファイル）がシンボリックリンクの場合は拒否する。
- 書き込みは一時ファイル＋`rename` で原子的に行う。
- 完了時の案内出力では、秘密値（`PUBLISH_TOKEN` 本文）を一切出力せず、秘密ファイルの保存先パスと GitHub Secrets 登録手順（ブラウザ手順＋任意の `gh` 時短コマンド）を英日で示す。

### 6. Cloudflare API トークン権限の実機確認範囲
- 実装・テスト後に、利用可能な Cloudflare 権限の範囲で最小権限 API トークンまたは非対話 CI 相当実行（`CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID`・`RSSSPOOL_PUBLISH_TOKEN`・`--domain`）の動作を確認し、検証できた範囲と未検証範囲を英日ガイドおよび検証記録に明記する。

## Risks / Trade-offs

- **[Risk] 利用者が誤ってリポジトリを Public にして `.rssspool-state/deploy.json` や `CLOUDFLARE_ACCOUNT_ID` を露出する** → ワークフロー先頭の `repository.private != true` 強制停止、CLI 出力および英日ガイドでの Private Repo 必須警告で多層防御する（かつ両ファイルとも認証トークン・秘密値は一切含まない）。
- **[Risk] Dependabot PR 上では GitHub Secrets が参照できずワークフローが落ちる** → `pull_request` イベントでは Secrets を使わず `preview`＋`deploy --dry-run` のみを実行する分岐にする。
- **[Risk] `init --ci github` 後に初回デプロイせずそのまま push する** → `RSSSPOOL_DOMAIN` / `CLOUDFLARE_ACCOUNT_ID` が空文字ならデプロイジョブ先頭で明快な案内を出して安全停止させる。
- **[Risk] 将来 Node.js 26 等へ上がった際に既存ワークフローが古くなる** → `rssspool ci init --force` で最新テンプレートへ再同期でき、将来の `upgrade` 拡張でも更新検知できる構造にしておく。

## Migration Plan

1. 既存の v1.0 / v1.1 ローカル運用ユーザーは、CI を使わなければ何も変更不要。
2. GitHub Actions 運用へ移行したいユーザーは、プロジェクト内で `npm install rssspool@latest` → `npx rssspool ci init` を実行し、プライベートリポジトリへ push して GitHub Secrets 2 件（`CLOUDFLARE_API_TOKEN`, `RSSSPOOL_PUBLISH_TOKEN`）を登録するだけで移行完了。
