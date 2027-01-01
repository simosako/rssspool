# Tasks

## 1. クリーン環境での配布物・公開ガイド検証（Part 1）

- [x] 1.1 リポジトリ外のクリーン一時ディレクトリ（グローバル `cf` / Wrangler なしの `PATH`）で [Step 19 引き渡しチェックリスト](../../../../docs/step19-handoff.md) の tarball 導入手順を実行し、`README.md` の GitHub 公開 URL・raw 画像 URL が HTTP 200 を返すこと、および英日両ガイド（`docs/quick-start.md` / `docs/quick-start_ja.md`）どおりに `init` → `npm install` → `npm run preview` → `dist/index.html` 生成が完了することを確認する。
- [x] 1.2 日本語 CLI × 英語サイト、英語 CLI × 日本語サイトの独立動作と番組原文の非翻訳を確認し、`docs/configuration*.md` の全 7 項目（`title`, `podcastLabel` 変更・非表示, `accentColor`, `siteUrl`, `episodesPerPage`, `hiddenEpisodes`, `language`）と `custom.css` が `npm run preview` で期待どおりに反映されることを確認する。

## 2. Cloudflare 実機での導入・公開・更新・非公開・復旧（Part 2）

- [x] 2.1 検証開始前のアカウント一覧（Worker・DO・R2・独自ドメイン・対象ホスト DNS）を記録したうえで、未認証 `npm run doctor`（ログイン未起動）、`npm run deploy -- --dry-run`、初回 `npm run deploy` の中止パス（クラウド無変更）と承認パスを実行し、非公開 R2・SQLite 付き DO・独自ドメイン・15 分 Cron・分離した秘密保存先・200/202 公開完了と公開ページ（`/`・`/style.css`・`/page-N.html`・各回・音声 URL・概要欄リンク・OGP・`lang`）を確認する。
- [x] 2.2 合成 RSS の新着追加と過去回削除を行い、`npm run sync`（手動同期）と 15 分 Cron（自動同期）で更新が反映され、RSS から外れた過去回が元の URL で保持されることを確認する。
- [x] 2.3 `rssspool.json`（`hiddenEpisodes`・`language`・表示設定）と `custom.css` を変更して `npm run deploy` を実行し、HTTP 304 時も変更が反映されて非公開回が一覧から消えて HTTP 404 になること、および不正な `rssspool.json` や壊れた RSS で前回公開版が維持されることを確認する。

## 3. 一時停止・手動撤去・検証記録の確定

- [x] 3.1 `docs/operations*.md` の手順どおりに Cron 削除による一時停止（サイト維持）を確認後、独自ドメイン解除・DNS 確認・Worker 削除（DO 消失確認）・R2 オブジェクト全削除とバケット削除・検証用合成 RSS リソース撤去・ローカル秘密と一時ディレクトリ削除を行い、開始前一覧と照合して残存 0 件を確認する。
- [x] 3.2 検証中に判明した公開ガイドの曖昧さや不具合があれば修正して再検証し、`docs/step19-verification.md` に検証日時・対象コミット・ローカル／Cloudflare 実機それぞれの結果・撤去確認・Linux / macOS / Windows および OAuth・最小権限等の確認済み／未確認範囲を明記する。
- [x] 3.3 [ロードマップ](../../../../docs/roadmap.md) を更新し、`npm test`、`openspec validate --all --strict`、`git diff --check` の全合格を確認して Step 20 へ引き渡す。
