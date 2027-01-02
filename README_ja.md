# RssSpool

[English (Original)](README.md)

RssSpool は、Podcast の RSS 2.0 フィードからシンプルでセルフホスト型の静的サイトを生成し、配信者自身の Cloudflare アカウントで運用するソフトウェアです。RSS から外れた過去回のメタデータを保持し、定期実行で自動更新し、更新に失敗しても直前の公開版を維持します。

> **公開前に必ずお読みください:** [RssSpool で公開する前に（免責事項と運用上の注意）](DISCLAIMER_ja.md)。Cloudflare 版では RSS からエピソードを削除しても公開が続く場合があります。また、無料での運用は保証されません。

## 生成される画面

RssSpool は番組トップ（エピソード一覧と任意のページ分割）と、HTML 音声プレイヤー・安全な概要欄リンクを備えた各回ページを生成します。閲覧にクライアント側 JavaScript は不要です。

### トップページ（PC 幅 / 幅 360 CSS ピクセル）

| 英語表示（`en`） | 日本語表示（`ja`） |
| --- | --- |
| ![英語表示のトップページ（PC 幅）。Harbor Notes のカバー画像、紹介文、再生ボタン、ページ移動、エピソード一覧を表示](docs/images/home-en-desktop.png) | ![日本語表示のトップページ（PC 幅）。みなとの記録のカバー画像、紹介文、再生ボタン、ページ移動、エピソード一覧を表示](docs/images/home-ja-desktop.png) |
| ![英語表示のトップページ（幅 360 CSS ピクセル）。横スクロールなしで表示](docs/images/home-en-mobile.png) | ![日本語表示のトップページ（幅 360 CSS ピクセル）。横スクロールなしで表示](docs/images/home-ja-mobile.png) |

### エピソード詳細ページ（PC 幅 / 幅 360 CSS ピクセル）

| 英語表示（`en`） | 日本語表示（`ja`） |
| --- | --- |
| ![英語表示のエピソード詳細ページ（PC 幅）。一覧へ戻るリンク、公開日、音声プレイヤー、概要欄リンクを表示](docs/images/episode-en-desktop.png) | ![日本語表示のエピソード詳細ページ（PC 幅）。一覧へ戻るリンク、公開日、音声プレイヤー、概要欄リンクを表示](docs/images/episode-ja-desktop.png) |
| ![英語表示のエピソード詳細ページ（幅 360 CSS ピクセル）。音声プレイヤーと折り返された概要欄リンクを表示](docs/images/episode-en-mobile.png) | ![日本語表示のエピソード詳細ページ（幅 360 CSS ピクセル）。音声プレイヤーと折り返された概要欄リンクを表示](docs/images/episode-ja-mobile.png) |

上記の画面例は、実在番組や外部 URL に依存しない合成番組 RSS と自作カバー画像からローカル生成したものです。

## 主な特徴と制約

### v1.0 でできること

- **RSS 2.0 からの静的サイト生成:** 番組トップ、追加一覧（`page-N.html`）、各回ページ（既定はシーズン・番号 URL の `/ep8.html` や `/s2-ep8.html`、番号欠落時は短縮 ID 代替、`episodeUrlPattern` で変更可能）、任意の HTTP 301 旧 URL 転送（`redirects.txt`）、`style.css` を生成します。
- **概要欄の安全なリンク:** 本文中の認証情報を含まない絶対 `http://` / `https://` URL と文言付きリンクを開けるようにし、危険な装飾やイベント属性は除去します。
- **共有時のプレビュー:** Open Graph と X の `summary` カード情報を出力します（各回の有効な `itunes:image` を番組カバーより優先し、`siteUrl` 設定時は `og:url` を出力）。
- **カスタマイズ:** `title`、`podcastLabel`（変更・非表示）、`accentColor`、`siteUrl`、`episodesPerPage`、`episodeUrlPattern`、`hiddenEpisodes`、`language`、`custom.css`、`redirects.txt` を設定できます。
- **英語・日本語の独立対応:** サイト表示言語（`en` / `ja`、省略時は RSS の `channel/language`、欠落・未対応時は `en`）と CLI 操作言語（`--lang`、`RSSSPOOL_LANG`、OS ロケール、既定 `en`）を別々に選べます。番組の原文自体は翻訳されません。
- **Cloudflare での自動更新:** 番組プロジェクトのローカル依存として対応レンジの `cf`（`~1.4.0`）を利用し、グローバルの `cf` や Wrangler は不要です。15 分間隔の Cron で確認し、順方向スキーマ移行とダウングレード保護を備えた SQLite 付き Durable Object に過去回を保持し、古い `channel/lastBuildDate` の応答を除外し、差分公開と R2 エラー `10001` の自動再試行、旧版自動削除（1 Cron 最大 500 キー）、および安全な更新を行う `rssspool upgrade`（`npm run upgrade`）を提供します。

### v1.0 の制約と非対象

- **音源と画像は配信元参照:** v1.0 は R2 へ音源を複製しません。配信元で音声が削除されると再生できなくなります。
- **履歴は初回同期以降:** 初回同期より前に RSS から外れていた回は復元できません。
- **掲載外の回も自動では非公開にならない:** 公開停止したい場合は `hiddenEpisodes` に指定して再デプロイし、HTTP 404 を確認してください。非公開指定は保存済みメタデータ、配信元メディア、外部キャッシュを削除しません。
- **自動撤去コマンドは未実装:** 一時停止とリソース撤去は運用ガイドの手動手順で行います。
- **閲覧者側の言語切り替え・機械翻訳は非対象。**
- **無料枠での運用は保証されない:** 公開前にアカウント全体の利用量と上限を確認してください。

音源アーカイブ、ブラウザ管理画面、撤去支援、英日以外の多言語対応などの将来構想は検討候補であり、提供時期や仕様を約束していません。

## 必要なもの

- **手元での試用（Cloudflare 不要）:** Node.js 24 以降、npm、公開 HTTP(S) の Podcast RSS 2.0 URL。
- **Cloudflare での公開:** Cloudflare アカウント、有効な独自ドメインのゾーン、未使用サブドメイン（例: `podcast.example.com`）、Cloudflare ダッシュボードで手動有効化した R2 Object Storage。

グローバルな `cf` や Wrangler のインストールは**不要**です。RssSpool は番組プロジェクトの `node_modules` にある対応レンジ（`~1.4.0`）の `cf` だけを使用します。

## 最短の試用手順

Cloudflare アカウントを作る前に、手元でサイトの見え方を確認できます。

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml'
cd my-podcast
npm install
npm run preview
```

ブラウザで `dist/index.html` を開きます。手元での試用（Part 1）と Cloudflare への公開（Part 2）の詳細は [Quick Start ガイド](docs/quick-start_ja.md)を参照してください。

## 公開ガイド

- [Quick Start（Part 1: 手元で試す / Part 2: Cloudflare で公開する）](docs/quick-start_ja.md)（[English](docs/quick-start.md)）
- [設定ガイド（`rssspool.feed.json`、`rssspool.json`、`custom.css`、`redirects.txt`、言語設定）](docs/configuration_ja.md)（[English](docs/configuration.md)）
- [既存サイトからの移行ガイド（URL 照合、転送、DNS 切替、切り戻し）](docs/migration_ja.md)（[English](docs/migration.md)）
- [GitHub Actions 運用ガイド（任意・Private リポジトリ自動更新と Dependabot）](docs/github-actions_ja.md)（[English](docs/github-actions.md)）
- [運用・トラブルシューティング・秘密保護・撤去ガイド](docs/operations_ja.md)（[English](docs/operations.md)）
- [料金と Cloudflare 無料枠ガイド](docs/costs_ja.md)（[English](docs/costs.md)）

## サポート・方針・開発

- [RssSpool で公開する前に（免責事項）](DISCLAIMER_ja.md)（[English](DISCLAIMER.md)）
- [セキュリティ方針と非公開報告](SECURITY_ja.md)（[English](SECURITY.md)）
- [変更履歴](CHANGELOG_ja.md)（[English](CHANGELOG.md)）
- [貢献ガイド・ローカル開発手順](CONTRIBUTING_ja.md)（[English](CONTRIBUTING.md)）
- [MIT ライセンス](LICENSE) / [第三者ライセンス通知](THIRD_PARTY_NOTICES.md)

内部設計資料（日本語）: [ロードマップ](docs/roadmap.md)、[アーキテクチャ](docs/architecture.md)、[利用量試算ガイド](docs/usage-estimation.md)。
