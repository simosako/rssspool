# Quick Start

[English (Original)](quick-start.md)

このガイドは 2 段階に分かれています。

- **Part 1 — 手元で試す:** Node.js 24、npm、公開 RSS 2.0 URL だけを使います。Cloudflare アカウントは不要です。
- **Part 2 — Cloudflare で公開する:** 独自ドメインの未使用サブドメインを接続し、Cloudflare アカウント上で自動更新サイトを公開します。

## Part 1: 手元で試す（Cloudflare 不要）

### 事前準備

- Node.js 24 以降と npm。
- 再掲載してよい公開 `http://` または `https://` の Podcast RSS 2.0 URL（認証情報を含まないもの）。

### 1. 番組プロジェクトを初期化する

`init` で番組専用のディレクトリを作成します。`--lang ja` または `--lang en` で CLI の操作言語を指定できます（詳細は[設定ガイド](configuration_ja.md#言語設定)）。

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml'
```

対話端末で `--rss` を省略すると入力を求められます。以下のファイルが作成されます。

- `package.json`: `preview` / `doctor` / `deploy` / `sync` / `upgrade` スクリプトと依存関係（`rssspool`、`cf` レンジ指定 `~1.4.0`）。
- `rssspool.feed.json`: `{ "rssUrl": "..." }`。
- `rssspool.json`: 初期値 `{}`。
- `custom.css`: 空ファイル。
- `.gitignore`: `node_modules/`、`/dist/`、`/.rssspool/`、`/.rssspool-*/`、`.wrangler/`、`.cloudflare/`、`/.dev.vars*`、`/.env*` を除外。

`init` は端末の言語を `rssspool.json` に書き込みません。

### 2. 依存関係を導入してプレビューを生成する

```sh
cd my-podcast
npm install
npm run preview
```

グローバルの `cf` や Wrangler は不要です。`npm install` により対応レンジ（`~1.4.0`）の `cf` が番組プロジェクトの `node_modules` に導入されます。

### 3. `dist/index.html` を確認する

生成された `dist/index.html`（CLI が `file://` URL を表示します）をブラウザで開き、以下を確認します。

- 番組カバー、番組名、作者、紹介文、エピソード一覧。
- 各回ページ、概要欄のリンク、`<audio>` での再生。
- `rssspool.json` に `episodesPerPage` を設定した場合はページ移動（`dist/page-2.html` など）。

ローカルプレビューの注意点:

- カバー画像と音源は配信元から読み込むため、閲覧時にもインターネット接続が必要です。
- `npm run preview` を再実行すると `dist/` 全体が現在の RSS の内容で置き換わります。手編集したファイルを `dist/` に置かないでください。
- 取得・解析・設定検証に失敗した場合、前回の `dist/` は残ります。
- ローカルプレビューでは、すでに RSS から外れた過去回は保存されません。
- `dist/` は手元確認用であり、Cloudflare への公開には使われません。

公開前に番組名、ラベル、色、ページ分割、言語、CSS を調整したい場合は[設定ガイド](configuration_ja.md)を参照してください。将来の更新を GitHub のプライベートリポジトリで自動化する場合は、`init` に `--ci github` を付けることもできます（[GitHub Actions ガイド](github-actions_ja.md)）。

## Part 2: Cloudflare で公開する

### 事前準備

公開前に以下を準備・確認してください。

1. [RssSpool で公開する前に（免責事項）](../DISCLAIMER_ja.md)と[料金ガイド](costs_ja.md)を読む。
2. 有効な独自ドメインのゾーンを持つ Cloudflare アカウント。
3. そのゾーン配下の**未使用**サブドメイン（例: `podcast.example.com`）。既存の DNS レコードや他 Worker に紐付いていないこと。
4. Cloudflare ダッシュボードで **R2 Object Storage を手動で有効化**しておくこと。RssSpool は R2 の有効化、プラン変更、課金設定変更を自動では行いません。

### 1. 読み取り専用診断（`doctor`）を実行する

Node.js 要件、ローカル設定、プロジェクト内の `cf` CLI（`~1.4.0`）、Cloudflare 側の前提条件、および既存公開済みでローカル公開用トークンがある場合は認証付き `GET /publish` によるクラウド稼働版・DO スキーマ版を診断します。

```sh
npm run doctor -- --domain podcast.example.com
```

**重要:** `npm run doctor` は読み取り専用です。未認証の状態で実行しても **`doctor` はブラウザログインを開始しません**。未認証であることを表示して非ゼロ終了します。また、読み取り専用診断では確認できない項目（書き込み権限、無料枠残量、実 HTTPS/TLS 到達性）も区別して表示します。

### 2. 任意: ドライランで事前ビルドする

Cloudflare に書き込まずに、設定検証・Worker バンドル生成・`cf` のドライランを実行できます。

```sh
npm run deploy -- --dry-run --domain podcast.example.com
```

### 3. Cloudflare へ公開する

対話形式でデプロイを開始します。

```sh
npm run deploy -- --domain podcast.example.com
```

未認証の場合、対話実行ではブラウザ認証（`cf auth login`）を開始してよいか確認されます。認証後、次の順に処理されます。

1. 複数アカウントがある場合は対象を選択し、ゾーン、R2 利用可否、DNS / Worker / R2 / Durable Object の衝突がないことを検証します。
2. 公開計画（アカウント、独自ドメイン、非公開 R2 バケット、`workers.dev` とプレビュー URL を無効化した Worker、SQLite 付き `Publisher` Durable Object、Cron `*/15 * * * *`、`PUBLISH_TOKEN` の扱い）と費用・課金の注意を表示します。
3. クラウドに書き込む前に明示的な承認（`[y/N]`）を求めます。
4. 専用のランダムな `PUBLISH_TOKEN` を生成してプロジェクト外の利用者専用秘密保存先に保管し、非公開 R2 バケット作成、Worker デプロイ、`.rssspool-state/deploy.json` への記録を行います。
5. 認証付き `GET /publish` で新 Worker と Publisher Durable Object の反映を待ち、確認後に `POST /publish` で公開を要求します。

### 4. 公開サイトを確認する

- **公開が完了しました**（HTTP 200）と表示されたら、`https://podcast.example.com/` を開きます。
- **公開処理を受け付け、バックグラウンドで実行中です**（HTTP 202）と表示されたら、分割公開（目安として一覧・各回が 20 件超）が Durable Object Alarm で継続中です。表示された照合用 ID を控え、Cloudflare Worker のログ（`publication_completed`）と `https://podcast.example.com/` で完了を確認します。
- トップページ、`/style.css`、各回ページ、概要欄リンク、音声再生を確認します。`episodesPerPage` を設定している場合はページ移動の「末尾」も確認してください。
- 初回の TLS 証明書伝播に少し時間がかかった場合は、数分待ってから `npm run sync` を実行してください。

日常の更新、手動同期、障害対応、秘密保護、撤去手順は[運用ガイド](operations_ja.md)に進んでください。初回デプロイ後の設定変更や更新 PR を自動化したい場合は、任意の [GitHub Actions 運用ガイド](github-actions_ja.md)（`npx rssspool ci init`）を参照してください。
