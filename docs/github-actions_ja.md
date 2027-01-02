# GitHub Actions 運用ガイド（任意）

[English (Original)](github-actions.md)

初回のローカル公開が終わったあと、任意で番組プロジェクトを **Private（非公開）** の GitHub リポジトリへ連携できます。一度設定すれば、ブラウザ上で `rssspool.json` や `custom.css` を編集したり、毎週届く Dependabot の更新 PR をマージしたりするだけで Cloudflare のサイトが自動更新され、手元 PC の Node.js を保守し続ける必要がなくなります。

GitHub を使わないローカル単独運用も、これまでどおりそのまま利用できます。

## 必要なもの

- **Node.js 24 以降**と npm（初回のローカルセットアップ時のみ使用）。
- **Git**。
- **Cloudflare アカウント**（[Quick Start](quick-start_ja.md) で手元から初回公開済みであること）。
- **GitHub アカウント**（**Private リポジトリ**が必須）。

グローバルな `cf` や GitHub CLI（`gh`）のインストールは**不要**です。

## セットアップ（4 ステップ）

### 1. まず手元から初回公開を完了する

まだ Cloudflare へ公開していない場合は、先に [Quick Start](quick-start_ja.md) で初回デプロイまで進めてください（`.rssspool-state/deploy.json` と同期用トークンが作成されます）。

> **最初から CI ファイル込みで作る場合:** `npx rssspool init my-podcast --rss '...' --ci github` も使えます。その場合は初回ローカル `npm run deploy` の完了後に `npx rssspool ci init --force` を実行すると、ドメインと Cloudflare アカウント ID がワークフローへ自動転記されます。

### 2. GitHub Actions の設定ファイルを生成する

番組プロジェクトのフォルダ内で次を実行します。

```sh
npx rssspool ci init
```

（作成前に内容だけ確認したい場合は `npx rssspool ci init --dry-run` を実行してください。）

次の 3 つが生成・更新されます。

- `.github/workflows/rssspool.yml` — PR の事前チェック、`main` 更新時の自動デプロイ、Actions タブからの手動実行ボタンを用意します。
- `.github/dependabot.yml` — `rssspool`・`cf`・GitHub Actions に新版が出たとき、毎週自動で更新 PR を作ります。
- `.gitignore` — `.rssspool-state/deploy.json` だけを Git 追跡対象にし、他の一時ファイルや秘密ファイルは引き続き除外します。

すでにワークフローや Dependabot 設定がある場合は、`--force` を付けない限り上書きしません。

### 3. **Private（非公開）** リポジトリへ push する

> **Private リポジトリ必須:** `.rssspool-state/deploy.json` にパスワードやトークンは含まれませんが、Cloudflare アカウント ID・ドメイン名・リソース名が入っています。リポジトリは必ず **Private** にしてください。安全ガードとして、公開リポジトリで実行された場合はワークフローが即座に停止します。

GitHub で新しい **Private** リポジトリを作成し、プロジェクト一式（`package-lock.json` と `.rssspool-state/deploy.json` を含む）を push します。

```sh
git init -b main
git add .
git status
git commit -m "Set up RssSpool with GitHub Actions"
git remote add origin https://github.com/<your-user>/<your-private-repo>.git
git push -u origin main
```

コミット前に `git status` を確認し、`.rssspool-state/deploy.json` と `package-lock.json` が含まれており、`.env*`・`.dev.vars*`・`.rssspool/` が含まれていないことを確かめてください。

### 4. GitHub Secrets を 2 件登録する

ドメインとアカウント ID はワークフローへ自動転記されているため、手動で登録する Secrets は **2 件だけ**です。

1. **`CLOUDFLARE_API_TOKEN`** — 対象アカウントと対象ドメインだけに絞った Cloudflare API トークン（権限は[後述](#cloudflare-api-トークン権限)）。
2. **`RSSSPOOL_PUBLISH_TOKEN`** — 初回ローカル公開時に作成された同期用トークン。

同期用トークンはプロジェクト**外**の次のファイルに保存されています。

```text
~/.config/rssspool/secrets/<projectId>.json
```

`npx rssspool ci init` の完了画面に正確なパスが表示されます（トークン本文自体は画面に出ません）。

#### GitHub のブラウザ画面で登録する（標準）

1. GitHub で対象の Private リポジトリを開きます。
2. **Settings** → **Secrets and variables** → **Actions** を開きます。
3. **New repository secret** を押し、名前を `CLOUDFLARE_API_TOKEN` にして Cloudflare API トークンを貼り付けます。
4. もう一度 **New repository secret** を押し、名前を `RSSSPOOL_PUBLISH_TOKEN` にして、ローカル秘密 JSON ファイル内の `publishToken` の値だけを貼り付けます。

#### 任意: GitHub CLI（`gh`）で登録する時短手順

すでに `gh` を使っている場合は、トークンをシェル履歴に残さずに登録できます。

```sh
gh secret set CLOUDFLARE_API_TOKEN
```

プロンプトが出たらトークンを貼り付けて Enter を押します。`RSSSPOOL_PUBLISH_TOKEN` も対話入力できるほか、秘密ファイルから `publishToken` だけを渡すこともできます。

```sh
node -e '
const fs = require("node:fs");
const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
process.stdout.write(data.publishToken);
' ~/.config/rssspool/secrets/<projectId>.json | gh secret set RSSSPOOL_PUBLISH_TOKEN
```

## 日常の使い方

### 設定・CSS・リダイレクトの変更

GitHub のブラウザ編集（またはローカル編集＋push）で `rssspool.json`・`custom.css`・`redirects.txt` を更新します。

- **Pull Request 時:** Secrets を使わずにビルドと設定チェック（`preview`・`deploy --dry-run`）を自動実行します。
- **`main` への push 時:** 自動でビルドして Cloudflare へ公開します。同時に複数ジョブが走らないよう順番に実行されます。

### Dependabot PR でのバージョンアップ

1. `rssspool` や `cf` に新版が出ると、Dependabot が毎週 PR を作成します。
2. PR 上でビルドチェックが自動実行されます。
3. 問題なければ **Merge** ボタンを押すだけで Cloudflare のサイトが最新版へ更新されます。

### GitHub 画面からの手動実行

**Actions** タブ → **RssSpool** → **Run workflow** から次を 1 クリック実行できます。

- **`deploy`** — 現在の内容で再ビルド・公開。
- **`upgrade`** — プロジェクト設定（`package.json` / `.gitignore`）を同期して安全に再公開。
- **`sync`** — 再デプロイせずに今すぐ RSS を取り込んで更新。
- **`doctor`** — 公開済みサイトの読み取り専用チェック。

### データベース形式の大きな更新（ロールバック不可）を承認するとき

将来の RssSpool で元に戻せないデータベース構造の更新（DO SQLite スキーマ移行）が必要になった場合:

- 通常の push や PR マージでは**アップロード前に安全停止**し、公開中のサイトはそのまま動き続けます。
- [変更履歴](../CHANGELOG_ja.md) で内容を確認します。
- 実行を許可する場合は、**Actions** → **RssSpool** → **Run workflow** で `deploy` または `upgrade` を選び、**`allow_schema_upgrade`** にチェックを入れて実行します。

古いバージョンへのダウングレードは、チェックを入れても常に拒否されます。

### ワークフロー自体を最新化するとき

将来の RssSpool で推奨ワークフロー（例: Node.js の新バージョン）が更新されたら、`rssspool` を更新したあと次を実行してください。

```sh
npx rssspool ci init --force
```

`git diff` で差分を確認してコミットします。

## Cloudflare API トークン権限

Cloudflare ダッシュボードでカスタムトークンを作成し、対象を**該当アカウントと該当ドメインゾーンだけ**に絞ってください。

- **アカウント:** `Workers Scripts: Edit`、`Workers R2 Storage: Edit`（`doctor` のみなら `Read`）、`Account Settings: Read`
- **対象ゾーン:** `Zone: Read`、`DNS: Read`、`Workers Routes: Edit`

**検証範囲の注記:** 上記は RssSpool が利用する API 操作に基づく権限一覧です。この GitHub Actions テンプレートを使った厳密な最小権限の通し検証は、新規 Cloudflare Free アカウント上ではまだ未実施です。

## トラブルシューティング

| 症状 | 主な原因 | 対処 |
| --- | --- | --- |
| `Require private repository` で失敗 | リポジトリが Public になっている | GitHub の Settings で **Private** に変更してください。 |
| `RSSSPOOL_DOMAIN and CLOUDFLARE_ACCOUNT_ID are not set` | 初回ローカル公開前にワークフローを作成した | 初回ローカル `npm run deploy` を完了し、`npx rssspool ci init --force` 実行後にワークフローと `.rssspool-state/deploy.json` を push してください。 |
| `Missing required GitHub Actions secret(s)` | 必要な Secret が未登録 | **Settings** → **Secrets and variables** → **Actions** で `CLOUDFLARE_API_TOKEN` と `RSSSPOOL_PUBLISH_TOKEN` を登録してください。 |
| スキーマ移行ゲートで停止 | 元に戻せないデータベース更新が必要 | [変更履歴](../CHANGELOG_ja.md) を確認し、**Actions** → **RssSpool** → **Run workflow** で `allow_schema_upgrade` をオンにして実行してください。 |
| HTTP 409 / 待機ジョブ | 別の更新が進行中 | 先行ジョブの完了を待ってください。詳細は[運用ガイド](operations_ja.md)を参照してください。 |

## 関連ガイド

- [Quick Start](quick-start_ja.md)
- [設定ガイド](configuration_ja.md)
- [運用・トラブルシューティング・秘密保護・撤去ガイド](operations_ja.md)
