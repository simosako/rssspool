# Design

## Context

モチベーションと範囲は [proposal.md](proposal.md) を参照。本検証は [ADR 0003](../../../../docs/decisions/0003-cloudflare-architecture.md)、[ADR 0004](../../../../docs/decisions/0004-rss-synchronization.md)、[ADR 0005](../../../../docs/decisions/0005-static-site-generation.md)、[ADR 0007](../../../../docs/decisions/0007-deployment-and-configuration.md)、[Step 16 検証記録](../../../../docs/step16-verification.md)、および Step 18 で作成した [Step 19 引き渡しチェックリスト](../../../../docs/step19-handoff.md) に基づき、`main` のコミット `50d4a44` 以降の最新配布物（`npm pack` の tarball）を対象に実施する。

Step 16 では開発途中の修正を重ねた同一環境で Cloudflare 実機検証を行ったが、Step 17（英日対応）と Step 18（公開ドキュメント整備）の完了後に「最終配布物と公開ガイドだけを使った新規導入から撤去まで」の通し検証は未実施である。

## Goals / Non-Goals

**Goals:**
- Node.js 24 と npm のみ（グローバル `cf` / Wrangler なし、開発リポジトリ参照なし）の隔離環境で、`npm pack` の tarball と英語・日本語の公開ガイドだけで Part 1（ローカル試用）と Part 2（Cloudflare 初回公開・更新・非公開・復旧・一時停止・撤去）を完走できることを実証する。
- Step 17 で追加したサイト／CLI の独立言語設定と Step 18 の公開ガイド記述（コマンド、JSON 例、リンク、手順、障害対応、撤去手順）が実機でも食い違わないことを確認する。
- Linux、macOS、Windows の OS 別検証範囲、および OAuth・API トークン最小権限・大規模ページ分割の実機計測など未確認事項を曖昧さなく切り分けて記録し、Step 20 の公開判断材料を揃える。

**Non-Goals:**
- 新機能の追加や既存 OpenSpec 仕様の振る舞い変更。
- `package.json` の `"private": true` 解除、npm レジストリへの公開、Git タグ・GitHub Release の作成（Step 20 で実施）。
- 実在のポッドキャスト番組や既存運用中ドメインへの変更、および本環境にない macOS / Windows 機での動作の推測。

## Decisions

1. **クリーン環境の隔離とグローバル CLI 排除**
   - リポジトリ外の独立一時ディレクトリで [Step 19 引き渡しチェックリスト](../../../../docs/step19-handoff.md) の tarball 差し替え手順のみを使い、`PATH` からグローバルの `cf` / `wrangler` を除外した状態で実行する。
   - `HOME` と `RSSSPOOL_SECRET_DIR` も検証専用の隔離ディレクトリに分離し、開発者の既存設定や秘密保存先に影響を与えない。
   - 検証完了後は一時ディレクトリと `/tmp` の作業ファイルをすべて削除する。

2. **英語ガイド・日本語ガイド双方でのローカル試用検証（Part 1）**
   - 英語版（`docs/quick-start.md` + `docs/configuration.md` + `--lang en`）と日本語版（`docs/quick-start_ja.md` + `docs/configuration_ja.md` + `--lang ja`）の双方で `init` → `npm install` → `npm run preview` を実行する。
   - 日本語 CLI × 英語サイト、英語 CLI × 日本語サイトの独立動作、および `rssspool.json` 全 7 項目（`title`、`podcastLabel` 変更・非表示、`accentColor`、`siteUrl`、`episodesPerPage`、`hiddenEpisodes`、`language`）と `custom.css` の反映を確認する。
   - `README.md` の GitHub 公開 URL・raw 画像 URL が公開リポジトリ上で実際に HTTP 200 を返すことも確認する（マージ済み `main` 上の実到達確認）。

3. **専用の一時 Cloudflare 環境での通し検証（Part 2〜撤去）**
   - 既存サイトと衝突しない未使用サブドメインと、専用の合成 RSS（25 回以上を含め分割公開 202 と過去回保持を検証可能な構成）を使う。
   - 検証開始前と撤去後の両方で、対象アカウントの Worker、Durable Object 名前空間、R2 バケット、カスタムドメイン、対象ホストの DNS レコード一覧を照合し、既存リソースへ影響がないことと撤去後の残存 0 件を実証する。
   - `docs/quick-start*.md` と `docs/operations*.md` の手順どおりに、未認証 `doctor`（ログイン未起動）、`deploy --dry-run`、初回 `deploy`（中止パス＋承認パス）、200/202 確認、公開ページ（`/`、`/style.css`、`/page-N.html`、各回、音声 URL、概要欄リンク、OGP タグ、英日 `lang`）、手動 `sync`、15 分 Cron 自動同期、RSS から外れた過去回の保持、設定変更と緊急非公開（HTTP 404）・不正 `rssspool.json` での旧版維持、Cron 削除による一時停止、および手動撤去手順を一貫検証する。
   - ブラウザ目視確認を行う場合は [AGENTS.md](../../../AGENTS.md) に従い統合ブラウザのみを使用し、スタンドアロンブラウザのダウンロードは行わない。

4. **環境別の確認範囲と未確認事項の厳格な分離**
   - 本環境（Linux / Node.js 24 / API トークン）で実測できた項目と、未確認の項目（macOS、Windows、実デスクトップでの `cf auth login` ブラウザ OAuth、厳密な最小 API トークン権限、大規模ページ分割の Cloudflare Free 実機計測、実 X 上のカード表示、npm レジストリ公開後の直接 `npx` 導入）を [検証記録](../../../../docs/step19-verification.md) に明確に分けて記録する。
   - 検証中にドキュメントの誤記・曖昧さや軽微な不具合が見つかった場合は、修正コミットを作成して対象項目を再検証し、修正内容も記録する。

## Risks / Trade-offs

- **Cloudflare 一時リソースの課金・残存リスク** → 開始前と撤去後に Worker / DO / R2 / DNS の一覧を必ず照合し、検証用合成 RSS 用 Worker を含めて完全撤去を確認する。
- **TLS 証明書や新ビルドの反映遅延** → 待機時間と実測挙動（`npm run sync` での復旧含む）をそのまま記録し、公開ガイドの案内と食い違いがあれば補強する。
- **macOS / Windows・OAuth の未検証残り** → Linux の結果から他 OS や OAuth の成功を推定せず、未確認範囲として明記したうえで Step 20 の公開判断へ引き渡す。
