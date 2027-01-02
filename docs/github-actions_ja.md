# GitHub Actions 運用ガイド（任意）

[English (Original)](github-actions.md)

初回のローカルデプロイが完了したあと、その後の設定変更や RssSpool の更新を **プライベート（Private）** の GitHub リポジトリと GitHub Actions（＋Dependabot）へ任せることができます。ブラウザ上で `rssspool.json` や `custom.css` を編集したり、Dependabot の PR をマージしたりするだけで、Cloudflare の公開サイトが自動更新されます。

GitHub を使わない従来のローカル単独運用も、これまでどおりそのまま利用できます。

## 前提条件

- **Node.js 24 以降** と npm（初回のローカル構築時のみ使用）。
- **Git**。
- **Cloudflare アカウント**（有効な独自ドメインのゾーンと、手動で有効化した R2 Object Storage）。
- **GitHub アカウント**（**Private リポジトリ**が必須）。

グローバルな `cf` や GitHub CLI（`gh`）のインストールは**不要**です。

## セットアップ手順

### 1. 初回デプロイ済みのプロジェクトを用意する（または `--ci github` で初期化する）

すでに手元から Cloudflare へ公開済みの場合は（[Quick Start](quick-start_ja.md) 参照）、手順 2 へ進んでください。

新規プロジェクト作成時に GitHub Actions 設定もまとめて生成したい場合は、`--ci github` を指定できます。

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml' --ci github
cd my-podcast
npm install
npm run preview
npm run deploy
```

`--ci github` 付きで作成した直後は、初回デプロイ前のためワークフロー内の `RSSSPOOL_DOMAIN` と `CLOUDFLARE_ACCOUNT_ID` が空のプレースホルダーになっています。初回ローカル `npm run deploy` の完了後に `npx rssspool ci init --force` を実行すると、`.rssspool-state/deploy.json` から自動転記されます。

### 2. GitHub Actions 設定を生成する

公開済みプロジェクトのディレクトリ内で、まず変更予定を確認できます（どのファイルにも書き込みません）。

```sh
npx rssspool ci init --dry-run
```

問題なければ設定を生成します。

```sh
npx rssspool ci init
```

次の 3 点が生成・更新されます。

- `.github/workflows/rssspool.yml` — Secrets 不要の PR 検証、`main` push 時の自動デプロイ、Actions タブからの手動実行を備えた自己完結ワークフロー。
- `.github/dependabot.yml` — `rssspool` と `cf` のグループ週次更新、および `github-actions` の週次更新設定。
- `.gitignore` — `.rssspool-state/deploy.json` **だけ**を追跡対象にし、他の `.rssspool-*` ディレクトリ・`.rssspool/`・秘密ファイルは引き続き除外する 3 行を非破壊追記。
  ```gitignore
  !/.rssspool-state/
  /.rssspool-state/*
  !/.rssspool-state/deploy.json
  ```

すでに `.github/workflows/rssspool.yml` または `.github/dependabot.yml` が存在する場合、`--force` を付けない限り上書きを拒否します。

### 3. **プライベート（Private）** リポジトリへ push する

> **Private リポジトリ必須:** `.rssspool-state/deploy.json` は秘密情報を含みませんが、アカウント ID・ゾーン ID・ドメイン・Worker 名・バケット名などの運用識別子を含みます。リポジトリは必ず **Private** にしてください。生成されるワークフローは最初のステップで `github.event.repository.private` を検査し、公開リポジトリでは即座に停止します。

GitHub で新しい **Private** リポジトリを作成し、プロジェクト一式（`.rssspool-state/deploy.json`、`.github/workflows/rssspool.yml`、`.github/dependabot.yml`、`.gitignore` を含む）を push します。

```sh
git init -b main
git add .
git status
git commit -m "Set up RssSpool with GitHub Actions"
git remote add origin https://github.com/<your-user>/<your-private-repo>.git
git push -u origin main
```

コミット前に `git status` を確認し、`.rssspool-state/deploy.json` が含まれており、秘密ファイル・`.env*`・`.dev.vars*`・`.rssspool/` が含まれていないことを確かめてください。

### 4. GitHub Secrets を 2 件登録する

`rssspool ci init` がドメイン名とアカウント ID をワークフローの `env` に自動転記するため、手動で登録する GitHub Secrets は **2 件だけ**です。

- `CLOUDFLARE_API_TOKEN` — 対象アカウントとゾーンに絞った Cloudflare API トークン（権限の目安は[後述](#cloudflare-api-トークン権限)を参照）。
- `RSSSPOOL_PUBLISH_TOKEN` — 初回ローカルデプロイ時に生成された既存の `publishToken`。

既定では、既存の `publishToken` はプロジェクト**外**の次のファイルに保存されています。

```text
~/.config/rssspool/secrets/<projectId>.json
```

（`$XDG_STATE_HOME` / `$XDG_CONFIG_HOME` / `$RSSSPOOL_SECRET_DIR` を指定している場合はその配下）。`rssspool ci init` はトークン本文を表示せず、保存先パスだけを案内します。

#### ブラウザでの登録手順（標準）

1. GitHub で対象の Private リポジトリを開きます。
2. **Settings** → **Secrets and variables** → **Actions** を開きます。
3. **New repository secret** を押します。
4. `CLOUDFLARE_API_TOKEN` を作成し、Cloudflare API トークンを貼り付けます。
5. もう一度 **New repository secret** を押し、`RSSSPOOL_PUBLISH_TOKEN` を作成してローカル秘密 JSON ファイル内の `publishToken` の値だけを貼り付けます。

#### 任意: `gh` CLI を使う時短手順

すでに GitHub CLI（`gh`）を使っている場合、秘密値をコマンド引数やシェル履歴に残さずに登録できます。

```sh
gh secret set CLOUDFLARE_API_TOKEN
```

入力プロンプトが表示されるのでトークンを貼り付けて Enter を押します。`RSSSPOOL_PUBLISH_TOKEN` も同様に対話入力できるほか、ローカル秘密ファイルから `publishToken` だけを読み取って標準入力で渡すこともできます。

```sh
node -e '
const fs = require("node:fs");
const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
process.stdout.write(data.publishToken);
' ~/.config/rssspool/secrets/<projectId>.json | gh secret set RSSSPOOL_PUBLISH_TOKEN
```

`<projectId>` は `npx rssspool ci init` の出力または `.rssspool-state/deploy.json` の値に置き換えてください。

## 日常の運用

### 設定・CSS・転送の更新

GitHub のブラウザ編集（またはローカル編集＋push）で `rssspool.json`・`custom.css`・`redirects.txt` を変更します。

- **Pull Request 時:** Secrets を使わずに `npm ci`、`npm run preview`、`npm run deploy -- --dry-run` を実行して事前検証します。
- **`main` への push 時:** `npm run preview` と `npm run deploy -- --domain "$RSSSPOOL_DOMAIN" --yes` を自動実行します。

同時実行は排他制御（`concurrency: rssspool-deploy`、`cancel-in-progress: false`）で直列化されます。

### Dependabot PR によるアップデート

Dependabot が週次で `rssspool`・`cf`（`rssspool-runtime` グループ）と `github-actions` の更新を確認します。

1. Dependabot が PR を作成します。
2. PR チェックが Secrets なしで `npm ci`・`preview`・`deploy --dry-run` を検証します。
3. 必要に応じて変更履歴を確認し、PR をマージします。
4. `main` へマージされると自動でデプロイが走ります。

### 手動実行（`workflow_dispatch`）

GitHub の **Actions** タブ → **RssSpool** → **Run workflow** から次を実行できます。

- **`action`:**
  - `deploy` — 現在のリポジトリ内容で再ビルド・デプロイ。
  - `upgrade` — プロジェクト足場（`package.json` / `.gitignore`）を同期して安全に再デプロイ。
  - `sync` — 再デプロイせずに即時 RSS 公開を要求。
  - `doctor` — 公開済み環境に対する読み取り専用診断。
- **`allow_schema_upgrade`:** チェックボックス（既定は **オフ**）。

### 不可逆スキーマ移行時の承認手順

将来の RssSpool リリースで不可逆な Durable Object SQLite スキーマ移行が必要になった場合:

- `main` への自動 push や通常の実行（`allow_schema_upgrade` オフ）は**アップロード前に安全停止**し、既存の公開サイトはそのまま配信され続けます。
- [CHANGELOG](../CHANGELOG_ja.md) で変更内容を確認します。
- 移行を承認する場合は、**Actions** → **RssSpool** → **Run workflow** を開き、`deploy` または `upgrade` を選んで **`allow_schema_upgrade`** にチェックを入れて実行します。

旧スキーマへのダウングレードは、チェックの有無にかかわらず常に拒否されます。

### 将来ワークフローテンプレートを更新するとき

将来の RssSpool で推奨ワークフロー（例: Node.js バージョン）が更新されたら、`rssspool` を更新したあとに次を実行します。

```sh
npx rssspool ci init --force
```

`git diff` で変更内容を確認してコミットしてください。

## Cloudflare API トークン権限

トークンの対象は**対象の Cloudflare アカウントと対象ゾーンだけ**に絞ってください。

- **アカウント:**
  - `Workers Scripts: Edit`
  - `Workers R2 Storage: Edit`（`doctor` のみなら `Read`）
  - `Account Settings: Read`
- **対象ゾーン:**
  - `Zone: Read`
  - `DNS: Read`
  - `Workers Routes: Edit`

**検証範囲の注記:** 上記は RssSpool が呼び出す API 操作に基づく権限一覧です。この GitHub Actions テンプレートを使った厳密な最小権限の通し検証は、新規 Cloudflare Free アカウント上ではまだ未実施です。

## トラブルシューティング

| 症状 | 主な原因 | 対処 |
| --- | --- | --- |
| `Require private repository` で失敗 | リポジトリが Public になっている | GitHub の Settings で **Private** に変更してください（このガードは外さないでください）。 |
| `RSSSPOOL_DOMAIN and CLOUDFLARE_ACCOUNT_ID are not set` | 初回ローカルデプロイ前にワークフローを生成した | 初回ローカル `npm run deploy` を完了し、`npx rssspool ci init --force` を実行してワークフローと `.rssspool-state/deploy.json` を push してください。 |
| `Missing required GitHub Actions secret(s)` | 2 件の Secrets のうち未登録がある | **Settings** → **Secrets and variables** → **Actions** で `CLOUDFLARE_API_TOKEN` と `RSSSPOOL_PUBLISH_TOKEN` を登録してください。 |
| スキーマ移行ゲートで停止 | 新版 RssSpool で不可逆な DO SQLite スキーマ移行が必要 | [CHANGELOG](../CHANGELOG_ja.md) を確認し、**Actions** → **RssSpool** → **Run workflow** で `allow_schema_upgrade` にチェックを入れて実行してください。 |
| HTTP 409 / 待機ジョブ | 別の公開処理またはデプロイが進行中 | 完了を待ってください。詳細は[運用ガイド](operations_ja.md)を参照してください。 |

## 関連ガイド

- [Quick Start](quick-start_ja.md)
- [設定ガイド](configuration_ja.md)
- [運用・トラブルシューティング・秘密保護・撤去ガイド](operations_ja.md)
