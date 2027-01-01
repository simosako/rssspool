# Proposal

## Why

現行の [README.md](../../../README.md) は日本語のみで、Git クローンや Wrangler の直接操作、旧開発版からの移行手順が中心となっている。Step 15〜17 で npm CLI、Cloudflare 導入の簡略化、英日多言語対応が揃った今、初めての配信者が GitHub や npm から製品を理解し、手元での試用から公開・更新・復旧・撤去まで迷わず進められる英語正本・日本語訳の公開ドキュメント体系を整備する。

## What Changes

- `README.md`（英語正本）と `README_ja.md`（日本語訳）を v1.0 の npm CLI 導入に合わせて全面改訂し、製品紹介・画面例・主な特徴と制約・必要環境・最短の導入例・公開前注意・各ガイドへの導線に整理する。
- 目的別の公開ガイドを英語正本と `_ja.md` 日本語訳の対で整備する：
  - Quick Start（`docs/quick-start.md` / `docs/quick-start_ja.md`）：Part 1（Cloudflare 不要のローカル試用）と Part 2（Cloudflare 公開）の 2 段階構成
  - Configuration（`docs/configuration.md` / `docs/configuration_ja.md`）：`rssspool.feed.json`、`rssspool.json`、`custom.css`、および Step 17 のサイト／CLI 言語設定
  - Operations & Troubleshooting（`docs/operations.md` / `docs/operations_ja.md`）：定期更新、設定変更、手動同期、本体アップデート、障害復旧、秘密情報の保護、一時停止・撤去手順
  - Costs & Free Tier Guide（`docs/costs.md` / `docs/costs_ja.md`）：[利用量試算ガイド](../../../docs/usage-estimation.md)に基づく配信者向けの料金・制限の要点
- `SECURITY.md` と `CHANGELOG.md` を英語正本・日本語訳（`SECURITY_ja.md` / `CHANGELOG_ja.md`）に揃え、既存の `DISCLAIMER.md` / `DISCLAIMER_ja.md`、`CONTRIBUTING.md` / `CONTRIBUTING_ja.md`、`LICENSE`、`THIRD_PARTY_NOTICES.md` と相互リンク・内容を照合する。
- 合成番組データと利用可能な画像で PC・スマートフォン（幅 360 CSS ピクセル含む）および英日表示のスクリーンショット（`docs/images/`）を作成する。
- GitHub、npm 紹介ページ、インストール済み配布物の各入口からリンク切れや画像切れが起きないように整理し、Step 19 の通し検証へ渡すチェックリストを用意する。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

なし。既存のシステム仕様・CLI・サイト生成の振る舞いは変更せず、公開ドキュメントと画面例・検証チェックリストの整備を行う（`.openspec.yaml` に `skip_specs: true` を設定）。

## Impact

ルートの公開ドキュメント（`README*.md`、`SECURITY*.md`、`CHANGELOG*.md`、`DISCLAIMER*.md`、`CONTRIBUTING*.md`、`THIRD_PARTY_NOTICES.md`）、`docs/` 配下の公開ガイド・画面画像（`docs/images/`）、および [ロードマップ](../../../docs/roadmap.md) が対象。ソースコードや `package.json` の実行時依存は変更しない。公開ドキュメントの最終通し検証と実機での新規導入確認は Step 19、npm レジストリ公開に伴う導入コマンド最終確認は Step 20 で行う。
