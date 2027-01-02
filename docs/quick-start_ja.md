# Quick Start

[English (Original)](quick-start.md)

このガイドは次の 2 ステップで進みます。

- **Part 1 — 手元で試す:** Cloudflare アカウントなしで、自分の PC 上にサイトを生成して見え方を確認します。
- **Part 2 — Cloudflare で公開する:** 独自ドメインのサブドメインで公開し、15 分ごとの自動更新を始めます。

## Part 1: 手元で試す（Cloudflare 不要）

### 必要なもの

- **Node.js 24 以降**（npm 同梱）。
- 公開してよい `http://` または `https://` の Podcast RSS 2.0 URL。

### 1. 番組プロジェクトを作成する

番組の RSS URL を指定して `init` を実行します（CLI の表示言語を切り替えたい場合は `--lang ja` / `--lang en` を付けられます）。

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml'
```

`--rss` を省略した場合は対話で URL の入力を求められます。番組設定（`rssspool.feed.json`・`rssspool.json`・`custom.css`）と各種コマンドを含むフォルダが作成されます。

### 2. 依存関係を入れてプレビューを生成する

```sh
cd my-podcast
npm install
npm run preview
```

必要なツールはすべてこのフォルダ内へ自動で入るため、`cf` や Wrangler を別途インストールする必要はありません。生成される `package.json` には安全な `allowScripts` とスコープ限定の `overrides` も含まれます（`npm audit fix --force` は `cf` を非互換な旧版へ下げるため実行しないでください）。

### 3. `dist/index.html` をブラウザで開く

生成された `dist/index.html`（CLI が `file://` URL を表示します）をブラウザで開き、以下を確認します。

- 番組カバー、番組名、紹介文、エピソード一覧。
- 各回ページ、概要欄リンク、音声の再生。

手元プレビューのメモ:

- カバー画像と音声は配信元サーバーから直接読み込むため、閲覧時にもインターネット接続が必要です。
- `npm run preview` を再実行すると `dist/` 全体が最新 RSS で作り直されます（`dist/` 内は直接編集しないでください）。失敗時は前回のプレビューが残ります。
- `dist/` は手元確認用であり、Cloudflare へはアップロードされません。

公開前に番組名・色・ページ分割・URL・言語・CSS を調整したい場合は[設定ガイド](configuration_ja.md)をご覧ください。

## Part 2: Cloudflare で公開する

### 公開前の準備

1. [RssSpool で公開する前に（免責事項）](../DISCLAIMER_ja.md)と[料金ガイド](costs_ja.md)を読む。
2. 有効な独自ドメインを持つ Cloudflare アカウントと、**未使用のサブドメイン**（例: `podcast.example.com`）を用意する。
3. Cloudflare ダッシュボードで **R2 Object Storage を手動で有効化**しておく（RssSpool は課金やプラン設定を自動で変更しません）。

### 1. Cloudflare へ公開する

公開したいサブドメインを指定して、対話デプロイを実行します。

```sh
npm run deploy -- --domain podcast.example.com
```

画面の案内に沿って進むだけで完了します。

1. **ログイン:** 未ログインの場合はブラウザで Cloudflare にログインするか確認されます。
2. **アカウント選択と事前チェック:** 複数アカウントがあれば対象を選びます。ドメイン・R2 の状態や、既存リソースと衝突しないかを自動で確認します。
3. **計画と費用の確認:** 公開先と費用の注意が表示され、承諾（`y`）を入力するまでクラウドへは一切書き込みません。
4. **構築と公開:** 承諾すると Cloudflare 上にサイト環境を作成し、所有識別子を `.rssspool-state/deploy.json` に（同期用の秘密はプロジェクト外の安全な場所へ）保存したうえで初回公開を行います。

### 2. 公開サイトを確認する

- **公開が完了しました**と表示されたら、`https://podcast.example.com/` を開きます。
- エピソード数が多い番組（目安として 20 件超）では、**公開処理を受け付け、バックグラウンドで実行中です**と照合用 ID が表示されます。少し待ってから `https://podcast.example.com/`（または Cloudflare Worker ログの `publication_completed`）で完了を確認してください。
- トップページ、各回ページ、概要欄リンク、音声再生を確認します。
- 初回の HTTPS 証明書の発行に数分かかることがあります。表示まで少し待ち、必要なら `npm run sync` を実行してください。

### 任意: 公開前に設定だけ確認したいとき

Cloudflare へ何も書き込まずに事前確認だけ行うこともできます。

- **読み取り専用の診断（`doctor`）:** Node.js・設定・Cloudflare 接続を確認します。未ログインでもブラウザログインは開始せず、未認証であることを表示して終了します。
  ```sh
  npm run doctor -- --domain podcast.example.com
  ```
- **手元でのドライラン:** 設定検証とビルド確認だけを行います。
  ```sh
  npm run deploy -- --dry-run --domain podcast.example.com
  ```

## 次のステップ

- **デザインや URL をカスタマイズする:** [設定ガイド](configuration_ja.md)
- **今後の編集や本体更新を GitHub で自動化する（任意）:** 初回公開後に `npx rssspool ci init` を実行し、[GitHub Actions 運用ガイド](github-actions_ja.md)へ進む
- **既存サイトから引っ越す:** [既存サイトからの移行ガイド](migration_ja.md)
- **日常運用・トラブル対処・撤去手順:** [運用ガイド](operations_ja.md)
