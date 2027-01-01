# Tasks

## 1. 画面例と入口・導入ガイド

- [x] 1.1 合成番組 RSS と利用可能な合成カバー画像から英日両言語のサイトをローカル生成し、統合ブラウザで PC 幅と幅 360 CSS ピクセルのトップ・各回画面を撮影して `docs/images/` に保存する。代替テキスト案と秘密・個人情報・実在番組の非混入を確認する。
- [x] 1.2 現行 `README.md` の内容を配信者向け・開発者向け・旧開発版記録に整理し、英語正本 `README.md` と日本語訳 `README_ja.md` を v1.0 向けに全面改訂する。画面例、主な特徴と制約、必要環境、最短試用例、公開前注意（DISCLAIMER）、各ガイドへの導線を含め、npm 公開前の注記と配布物外ファイル向け公開 URL が壊れないことを確認する。
- [x] 1.3 `docs/quick-start.md` と `docs/quick-start_ja.md` を Part 1（Node.js 24 と npm のみでのローカル試用）と Part 2（Cloudflare 準備・未使用サブドメイン・R2 有効化・費用確認・認証・対象確認・初回公開・確認）の 2 段階で作成する。未認証の `doctor` がログインを開始しない点とグローバル CLI 不要の前提を `src/commands.js`・`src/deploy.js` の実挙動と照合し、両言語の手順一致を確認する。

## 2. 設定・運用・トラブルシューティングガイド

- [x] 2.1 `docs/configuration.md` と `docs/configuration_ja.md` を作成し、`rssspool.feed.json`、`rssspool.json`（`title`, `podcastLabel`, `accentColor`, `siteUrl`, `episodesPerPage`, `hiddenEpisodes`, `language`）、`custom.css` の役割、有効な JSON 例、既定値と解除方法、およびサイト／CLI 独立の言語優先順位（言語未指定時の英語既定、日本語 CLI × 英語サイト例、番組原文の非翻訳）を記載する。掲載した JSON 例を `src/site.js` / `src/generate.js` の検証ロジックと照合して有効性を確認する。
- [x] 2.2 `docs/operations.md` と `docs/operations_ja.md` の通常運用セクションを作成し、`init`・`preview`・`doctor`・`deploy`・`sync` の全コマンドとオプションを実際の `--help` 出力（英日）と照合する。15 分間隔の自動同期、設定変更と再デプロイ、手動同期、本体アップデート、分割処理の 200/202 の区別、RSS から外れた過去回の保持（ローカル生成との差）、緊急非公開手順と配信元・外部キャッシュの限界を記載して確認する。
- [x] 2.3 `docs/operations.md` と `docs/operations_ja.md` に障害対応・秘密保護・撤去セクションを追加する。認証・権限不足、対象衝突、TLS と新版伝播待ち、409/422、RSS 取得失敗、途中失敗、R2 10001 再試行と再発行の使い分け、ローカル状態と利用者専用秘密の保護・端末移行制約、非対話 API トークンの権限目安と未検証範囲、一時停止と手動撤去手順（Worker・DO・R2・DNS・ローカル秘密の後始末と削除で失う履歴）を記載し、未実装の自動撤去コマンドを前提にしていないことを英日両版で確認する。

## 3. 料金・セキュリティ・変更履歴・権利資料

- [x] 3.1 [利用量試算ガイド](../../../docs/usage-estimation.md) から配信者向けの `docs/costs.md` と `docs/costs_ja.md` を作成する。確認日（2026-12-29）、公式料金ページ、試算条件、アカウント全体の利用量共有、再試行・ページ分割時の増加要因、無料を保証しない前提を記載し、数値と計算前提が試算ガイドと一致することを確認する。
- [x] 3.2 `SECURITY.md`（英語正本）と `SECURITY_ja.md`（日本語訳）、および `CHANGELOG.md`（英語正本）と `CHANGELOG_ja.md`（日本語訳）を整備する。通常の不具合と非公開脆弱性報告窓口の区別、v1.0.0 未リリース（Unreleased）としての Step 15〜17 の変更点・既知制約の反映を確認する。
- [x] 3.3 既存の `DISCLAIMER.md` / `DISCLAIMER_ja.md`、`CONTRIBUTING.md` / `CONTRIBUTING_ja.md`、`LICENSE`、`THIRD_PARTY_NOTICES.md` を相互リンク・現行仕様・`package-lock.json` の本番依存と照合し、不整合があれば修正して英日版と配布要件の一致を確認する。

## 4. 横断検証と Step 19 への引き渡し

- [x] 4.1 全公開ドキュメント（英日）の相互リンク、画像参照、JSON 例、CLI コマンド例、既定値、`npm pack --dry-run` の配布物一覧（17 ファイル構成）を機械的に検査し、GitHub・npm 紹介ページ・インストール済み配布物のいずれの入口でもリンク切れや不整合がないことを確認する。
- [x] 4.2 Step 19 向けの英日別通し検証チェックリスト（tarball 導入差し替え手順、導入・公開・更新・復旧・撤去の確認項目、OAuth・OS 別動作などの未確認点）を内部資料にまとめ、`npm test`、`openspec validate --all --strict`、および [ロードマップ](../../../docs/roadmap.md) の更新を完了する。
