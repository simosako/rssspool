# RssSpool

[English (Original)](README.md)

RssSpool は、Podcast の RSS フィードからシンプルで高速な静的サイトを作成し、配信者自身の Cloudflare アカウントで運用できるツールです。一度公開すれば 15 分ごとに RSS を自動チェックして更新し、RSS から外れた過去回も残し続け、更新に失敗しても直前の公開サイトを維持します。

> **公開前に必ずお読みください:** [RssSpool で公開する前に（免責事項と運用上の注意）](DISCLAIMER_ja.md)。Cloudflare 版では RSS からエピソードを削除しても公開が続く場合があります。また、無料での運用は保証されません。

## 生成される画面

番組トップ（エピソード一覧と任意のページ分割）と、音声プレイヤー・安全な概要欄リンクを備えた各回ページを生成します。閲覧や再生にクライアント側 JavaScript は不要です。

### トップページ（PC / スマートフォン）

| 英語表示（`en`） | 日本語表示（`ja`） |
| --- | --- |
| ![英語表示のトップページ（PC 幅）。Harbor Notes のカバー画像、紹介文、再生ボタン、ページ移動、エピソード一覧を表示](docs/images/home-en-desktop.png) | ![日本語表示のトップページ（PC 幅）。みなとの記録のカバー画像、紹介文、再生ボタン、ページ移動、エピソード一覧を表示](docs/images/home-ja-desktop.png) |
| ![英語表示のトップページ（幅 360 CSS ピクセル）。横スクロールなしで表示](docs/images/home-en-mobile.png) | ![日本語表示のトップページ（幅 360 CSS ピクセル）。横スクロールなしで表示](docs/images/home-ja-mobile.png) |

### エピソード詳細ページ（PC / スマートフォン）

| 英語表示（`en`） | 日本語表示（`ja`） |
| --- | --- |
| ![英語表示のエピソード詳細ページ（PC 幅）。一覧へ戻るリンク、公開日、音声プレイヤー、概要欄リンクを表示](docs/images/episode-en-desktop.png) | ![日本語表示のエピソード詳細ページ（PC 幅）。一覧へ戻るリンク、公開日、音声プレイヤー、概要欄リンクを表示](docs/images/episode-ja-desktop.png) |
| ![英語表示のエピソード詳細ページ（幅 360 CSS ピクセル）。音声プレイヤーと折り返された概要欄リンクを表示](docs/images/episode-en-mobile.png) | ![日本語表示のエピソード詳細ページ（幅 360 CSS ピクセル）。音声プレイヤーと折り返された概要欄リンクを表示](docs/images/episode-ja-mobile.png) |

上記の画面例は、実在番組や外部 URL に依存しない合成番組 RSS と自作カバー画像からローカル生成したものです。

## まずは 1 分で手元プレビュー

Cloudflare アカウントを作る前に、手元でサイトの見え方を試せます（Node.js 24 以降と公開 RSS URL だけあれば動きます）。

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml'
cd my-podcast
npm install
npm run preview
```

生成された `dist/index.html` をブラウザで開いて確認できます。独自ドメインでの公開手順は [Quick Start ガイド](docs/quick-start_ja.md)に進んでください。

## 必要なもの

- **手元で試すとき:** Node.js 24 以降（npm 同梱）と公開されている Podcast RSS 2.0 URL。
- **Cloudflare で公開するとき:** Cloudflare アカウント、有効な独自ドメイン、未使用のサブドメイン（例: `podcast.example.com`）、Cloudflare ダッシュボードで有効化した R2 Object Storage。`cf` や Wrangler の個別インストールは不要です。
- **任意（GitHub Actions 自動化）:** Git と **Private（非公開）** の GitHub リポジトリ。ブラウザ上で設定編集や Dependabot によるアップデートを行えます。

## 主な特徴

- **シンプルな静的 Podcast サイト:** 番組トップ、任意のページ分割一覧、番号ベースの読みやすい各回 URL（例: `/ep8.html` や `/s2-ep8.html`）、既存サイトからの移行用リダイレクト（`redirects.txt`）に対応します。
- **安全な概要欄リンクと SNS 共有プレビュー:** 概要欄の安全な URL を自動でリンク化し、危険な HTML を取り除いたうえで、Open Graph や X 向けの共有メタ情報を出力します。
- **柔軟なカスタマイズ:** 番組名、トップラベル、アクセント色、ページ分割、各回 URL 規則、個別非公開、サイト表示言語、独自 CSS を `rssspool.json` と `custom.css` で調整できます。
- **英語・日本語の独立対応:** サイトの表示言語（`en` / `ja`、または RSS の言語設定に追従）と CLI の操作言語を別々に選べます。番組本文の機械翻訳は行いません。
- **自動更新と安全なアップグレード:** Cloudflare 上で 15 分ごとに RSS を自動チェックし、RSS から外れた過去回も保持します。更新失敗時も直前の公開サイトが残り、`rssspool upgrade` や任意の [GitHub Actions 自動化](docs/github-actions_ja.md)で本体更新も簡単に行えます。

## 公開前に知っておきたい制約

- **音源と画像は配信元のまま参照します:** 音声ファイルを R2 へ複製しないため、配信元で音声が削除されると再生できなくなります。
- **履歴が残るのは初回公開以降です:** 初回同期より前に RSS から外れていた回は復元できません。
- **RSS から外れた回も自動では非公開になりません:** 公開を止めたい場合は `hiddenEpisodes` に追加して再デプロイしてください（配信元メディアや外部キャッシュは削除されません）。
- **一時停止と完全撤去は手動手順です:** 手順は[運用ガイド](docs/operations_ja.md)にまとめています。
- **閲覧者側の言語切替・機械翻訳には対応していません。**
- **Cloudflare 無料枠での運用は保証されません:** 公開前に[料金ガイド](docs/costs_ja.md)をご確認ください。

## 公開ガイド

- [Quick Start（手元で試す・Cloudflare で公開する）](docs/quick-start_ja.md)（[English](docs/quick-start.md)）
- [設定ガイド（タイトル・色・CSS・URL・転送・言語）](docs/configuration_ja.md)（[English](docs/configuration.md)）
- [GitHub Actions 運用ガイド（任意・Private リポジトリ自動化と Dependabot）](docs/github-actions_ja.md)（[English](docs/github-actions.md)）
- [既存サイトからの移行ガイド（URL 照合・転送・DNS 切替）](docs/migration_ja.md)（[English](docs/migration.md)）
- [運用・トラブルシューティング・秘密保護・撤去ガイド](docs/operations_ja.md)（[English](docs/operations.md)）
- [料金と Cloudflare 無料枠ガイド](docs/costs_ja.md)（[English](docs/costs.md)）

## サポート・方針・開発

- [RssSpool で公開する前に（免責事項）](DISCLAIMER_ja.md)（[English](DISCLAIMER.md)）
- [サポート・互換性方針](docs/support_ja.md)（[English](docs/support.md)）
- [セキュリティ方針と非公開報告](SECURITY_ja.md)（[English](SECURITY.md)）
- [変更履歴](CHANGELOG_ja.md)（[English](CHANGELOG.md)）
- [貢献ガイド・ローカル開発手順](CONTRIBUTING_ja.md)（[English](CONTRIBUTING.md)）
- [MIT ライセンス](LICENSE) / [第三者ライセンス通知](THIRD_PARTY_NOTICES.md)

内部設計資料（日本語）: [ロードマップ](docs/roadmap.md)、[アーキテクチャ](docs/architecture.md)、[利用量試算ガイド](docs/usage-estimation.md)。
