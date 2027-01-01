# 変更履歴

[English (Original)](CHANGELOG.md)

## 未リリース（v1.0.0 候補）

> **公開状況:** RssSpool v1.0.0 はまだ npm および GitHub Releases に**公開されていません**（`package.json` は現在 `"private": true` です）。

### 追加機能

- **各回 URL のカスタマイズと旧 URL 転送（Step 19.5）:** `episodeUrlPattern` テンプレート（`{id}`、`{year}`、`{month}`、`{day}`、`{episode}`、`{season}`、`{slug}`）に対応し、既定はシーズン・番号による命名（`/ep8.html`、`/s2-ep8.html`、短縮 ID 代替）。HTTP 304 をまたいでも維持される SQLite 割当（重複番号の接尾辞・改名処理を含む）、改名後も維持される安定した `hiddenEpisodes` キー（`id:`＋32桁16進、従来パスも受付）、クエリを保持する HTTP 301 の任意 `redirects.txt`（版ごとに保存）、移行前の URL 照合用ローカル専用 `.rssspool/episodes.csv`。**破壊的変更:** 既定の各回パスが `episodes/<32桁>.html` から番号ベースに変わります。移行時の旧 URL には `redirects.txt` の明記が必要です。
- **RSS 2.0 からの静的サイト生成:** 番組トップ、追加一覧（`page-N.html`）、各回ページ、配信元 URL を参照する HTML `<audio>` 再生、概要欄の安全なリンク化（認証情報なしの絶対 HTTP/HTTPS）、Open Graph / X の `summary` カード（各回の `itunes:image` 優先・任意の `siteUrl`）。
- **カスタマイズ（`rssspool.json`・`custom.css`・`redirects.txt`）:** 任意の `title`、`podcastLabel`（変更・非表示）、`accentColor`、`siteUrl`、`episodesPerPage`、`episodeUrlPattern`、`hiddenEpisodes`、`redirects.txt`、`language`。
- **npm CLI 基盤（Step 15）:** 独立プロジェクト用の `rssspool init`・`rssspool preview` と、失敗時に前回出力を保持する管理済み `dist/` の入れ替え。
- **Cloudflare 導入の簡略化（Step 16）:** プロジェクト内の `cf@1.4.0` 依存（グローバル `cf`・Wrangler 不要）、`esbuild` による設定・CSS 内包バンドルとビルド ID 照合（`GET /publish`・`x-rssspool-build-id`）、および `doctor`（読み取り専用・未認証でもログイン開始なし）・`deploy`・`sync`。
- **独立した英語・日本語対応（Step 17）:** `src/i18n.js` により、サイト表示（`rssspool.json` の `language` → RSS の `channel/language` → `en`）と CLI 表示（`--lang` → `RSSSPOOL_LANG` → `LC_ALL`/`LC_MESSAGES`/`LANG` → 未設定時のみ `Intl` ロケール → `en`）を独立に切り替え。番組原文は翻訳しない。
- **信頼性と差分公開:** 15 分間隔 Cron、SQLite 付き Durable Object での過去回保持、`channel/lastBuildDate` の巻き戻り防止（未来 15 分まで）、対応表による差分更新（最大 20 件の Alarm バッチ）、R2 一時エラー `10001` の自動再試行（200 ms・500 ms・1,000 ms）、不要な所有済み旧版の自動削除（1 Cron 最大 500 キー）。
- **英日公開ドキュメントと画面例（Step 18）:** `README`、Quick Start、設定、運用、料金、セキュリティ、変更履歴、免責事項、貢献ガイドの英語正本・日本語訳と、合成番組の PC・幅 360 px スクリーンショット。

### 既知の制約

- **音源と画像は配信元参照のみ:** v1.0 は R2 に音源や画像を複製しません。初回同期前に RSS から外れた回は復元できません。
- **一時停止と撤去は手動:** 自動一時停止・自動撤去コマンドは未実装です。[運用ガイド](docs/operations_ja.md#一時停止と手動撤去)を参照してください。
- **公開前に未検証の範囲:** 最終配布物と公開ガイドだけを使った通し検証（Step 19）、各回 URL カスタマイズの Cloudflare 実機検証（Step 19.5: 初回公開・重複番号・改名・転送・非公開・障害時保護は Workers テストで確認済みだが、作業環境の API トークンが検証ゾーンの DNS を読めないため実機では未確認）、実デスクトップでの OAuth ブラウザログイン、最小 API トークン権限の特定、macOS・Windows での動作確認、実 X 上のカード表示、大規模ページ分割時の Cloudflare Free 実機計測。
- **無料枠での運用は保証されません:** 試算と制限は[料金ガイド](docs/costs_ja.md)を参照してください。

導入・設定・料金・復旧の詳細は [README_ja.md](README_ja.md) を参照してください。
