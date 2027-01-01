# Design

## Context

モチベーションと変更範囲は [proposal.md](proposal.md) を参照。本変更は [ADR 0001](../../../docs/decisions/0001-product-scope.md)、[ADR 0003](../../../docs/decisions/0003-cloudflare-architecture.md)、[ADR 0004](../../../docs/decisions/0004-rss-synchronization.md)、[ADR 0005](../../../docs/decisions/0005-static-site-generation.md)、[ADR 0006](../../../docs/decisions/0006-media-storage.md)、[ADR 0007](../../../docs/decisions/0007-deployment-and-configuration.md) の決定、および事前整理した [Step 18 作業案](../../../docs/step18-plan.md) に基づく。

現時点で `package.json` は `"private": true` であり、`npm pack` の配布物（17 ファイル）には `README.md`、`LICENSE`、`THIRD_PARTY_NOTICES.md` は含まれるが、`README_ja.md`、`docs/` 配下のガイド、`docs/images/` の画像は含まれない。また `DISCLAIMER.md` / `DISCLAIMER_ja.md` と `CONTRIBUTING.md` / `CONTRIBUTING_ja.md` は英日対で作成済みである一方、`README.md`、`SECURITY.md`、`CHANGELOG.md` は日本語のみで旧導入手順や Step 15 以前の説明が残っている。

## Goals / Non-Goals

**Goals:**
- 初めての配信者が GitHub または npm から RssSpool を理解し、手元試用から公開・更新・障害復旧・撤去まで進められる英語正本・日本語訳の公開ドキュメント体系を確立する。
- 配信者向けの公開ガイドから、開発者向け手順（貢献ガイドへ分離）と v1.0 未満の旧開発版移行・切り戻し手順を分離する。
- Step 15〜17 の実装（npm CLI、`cf` のローカル依存管理、`doctor` / `deploy` / `sync`、サイトと CLI の独立した英日対応）とすべての記述・サンプル・コマンド例を正確に一致させる。
- Step 19 の通し検証に引き渡せる英日別のチェックリストと未確認事項の整理を完了する。

**Non-Goals:**
- アプリケーションコード、CLI の挙動、`package.json` の配布ファイル構成や依存関係の変更。
- v1.0 未満の開発版（Step 6 や Step 12 以前）からの移行・切り戻し手順の維持。
- npm レジストリへの公開操作、および配布物と公開ガイドだけを用いた実機での新規導入通し検証（それぞれ Step 20・Step 19 で実施）。
- 将来のメディアアーカイブ機能など未実装機能の提供時期や仕様の約束。

## Decisions

1. **公開ドキュメントのファイル構成と英日対訳ルール**
   - ルートに `README.md` / `README_ja.md`、`SECURITY.md` / `SECURITY_ja.md`、`CHANGELOG.md` / `CHANGELOG_ja.md`、`DISCLAIMER.md` / `DISCLAIMER_ja.md`、`CONTRIBUTING.md` / `CONTRIBUTING_ja.md`、`LICENSE`、`THIRD_PARTY_NOTICES.md` を配置する。
   - 目的別ガイドを `docs/` 配下に配置し、`quick-start`、`configuration`、`operations`、`costs` の 4 分野をそれぞれ英語正本（`<name>.md`）と日本語訳（`<name>_ja.md`）の対で作成する。画面画像は `docs/images/` にまとめる。
   - 代替案として 1 つの巨大な README に集約する案もあったが、初見の配信者にとって重くなりやすく、設定・運用・料金の参照性も下がるため分離する。内部の ADR・検証記録・ロードマップは既存ルールどおり日本語のまま維持する。

2. **README の役割限定と 2 段階 Quick Start**
   - `README.md` / `README_ja.md` は製品概要、生成サイトの画面例、主な特徴と制約、必要環境（Node.js 24 と npm）、最短のローカル試用例、公開前の注意点（[DISCLAIMER](../../../DISCLAIMER.md) への目立つ導線）、各ガイド・サポートへのリンクに集中する。
   - Quick Start は **Part 1（手元で試す）** と **Part 2（Cloudflare で公開する）** に分ける。Part 1 では Cloudflare アカウント不要で `init` → 依存導入 → `npm run preview` → `dist/index.html` の確認まで完結させ、配信者が自分に合うか判断したうえで Part 2（Cloudflare 準備、未使用サブドメイン、R2 有効化と費用確認、ブラウザ認証、対象確認、`deploy`、公開確認）へ進める構成とする。未認証の `doctor` はログインを開始しないこと、グローバルの `cf` / Wrangler は不要であることも明記する。

3. **npm 公開前の注記と入口別リンク設計**
   - `package.json` が `"private": true` の間は、npm レジストリから今すぐインストールできると誤認させない表現にする。Step 19 での tarball 検証用差し替え手順は公開ガイドに混ぜず内部の引き渡し資料に置き、Step 20 の公開作業で正式な導入コマンドを再確認する。
   - `README.md` は GitHub のリポジトリトップだけでなく npm のパッケージ紹介ページや `node_modules/rssspool/README.md` からも閲覧される。`npm pack` に含まれない `README_ja.md`、`docs/*.md`、`docs/images/*` へのリンクを相対パスのままにすると npm 側でリンク切れ・画像切れを起こすため、`README.md` から配布物外の資料・画像を参照する場合は GitHub の公開 URL（`https://github.com/simosako/rssspool/...`）を用い、`docs/` 配下のガイド同士および `README_ja.md` ではリポジトリ内リンクと相互言語リンクを整合させる。

4. **実コード・仕様との厳密な照合**
   - **設定ガイド**: `rssspool.feed.json`、`rssspool.json`（`title`, `podcastLabel`, `accentColor`, `siteUrl`, `episodesPerPage`, `hiddenEpisodes`, `language`）、`custom.css` の役割、有効な JSON 例、既定値と解除方法を整理する。特に Step 17 で導入したサイト表示言語（`language` → RSS の `channel/language` → `en`）と CLI 操作言語（`--lang` → `RSSSPOOL_LANG` → OS ロケール → `en`）の独立性、言語指定がない場合に英語既定になる点、日本語 CLI で英語サイトを運営する例、番組内容は翻訳されない点を明記する。
   - **運用ガイド**: `init`、`preview`、`doctor`、`deploy`、`sync` の実際の `--help` 出力と照合し、15 分間隔の自動同期、設定変更と再デプロイ、手動同期、本体アップデート、分割処理の受付（202）と完了（200）の区別、RSS から外れた過去回の保持（ローカルプレビューとの違い）、急いで非公開にする手順と共有キャッシュの限界を解説する。障害対応表では認証・権限不足、対象衝突、TLS と新版伝播待ち、処理中競合（409）、設定不正（422）、RSS 取得失敗、途中失敗、R2 10001 再試行と再発行の使い分けを整理する。さらにローカル状態と秘密保存先の保護、端末変更・紛失時の制約、非対話 API トークン運用の権限目安と未検証範囲、自動更新の一時停止と手動撤去手順（未実装の自動撤去コマンドを前提にしない）を明記する。
   - **料金・権利・問い合わせ**: [利用量試算ガイド](../../../docs/usage-estimation.md)（確認日 2026-12-29）から一般配信者向けの料金ガイドを作成し、アカウント全体の利用量共有・再試行時の加算・無料保証なしを明記する。`SECURITY.md` / `SECURITY_ja.md` では通常の不具合と非公開の脆弱性報告窓口を整理し、`CHANGELOG.md` / `CHANGELOG_ja.md` は正式公開まで未リリース（`Unreleased` / `v1.0.0` 候補）として Step 15〜17 の機能と既知制約を反映する。`THIRD_PARTY_NOTICES.md` は `package-lock.json` の本番依存と照合する。

5. **画面例（スクリーンショット）の作成方針**
   - 実在の番組や外部 URL に依存せず、権利上問題のない合成番組 RSS と合成カバー画像からローカル生成したサイトを使用する。
   - PC 幅およびスマートフォン幅（幅 360 CSS ピクセル）で、トップページとエピソード詳細ページの英語・日本語表示を撮影し、`docs/images/` に保存する。
   - 撮影時は [AGENTS.md](../../../AGENTS.md) に従い、追加のスタンドアロンブラウザをダウンロードせず環境で利用可能な統合ブラウザを優先する。全画像に適切な代替テキストを付け、秘密情報や個人情報の写り込みがないことを確認する。

## Risks / Trade-offs

- **npm ページと GitHub の両方でのリンク・画像表示** → `README.md` から配布物外のガイドや画像を参照するリンク形式を統一し、Markdown リンク検査と `npm pack --dry-run` の照合で検証する。
- **英日ガイド間の内容ズレ** → 英語正本を先に確定し、日本語訳を同じ構成・例・既定値で対応させ、両言語の差分チェックを行う。
- **公式料金・Cloudflare UI や権限名の変更** → 確認日と公式リファレンス URL を明記し、最小権限の組み合わせや無料枠の継続を保証しない旨を明示する。
- **公開前の導入手順が実機環境で通るかの未確認** → Step 18 ではコマンドヘルプ・JSON 検証・リンク検証・画面確認までを完結させ、第三者視点での新規導入・公開・更新・復旧・撤去の通し検証は Step 19 の引き渡しチェックリストに明確に分離する。
