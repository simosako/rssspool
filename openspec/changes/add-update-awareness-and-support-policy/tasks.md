# Tasks

## 1. Semver 比較と Node.js 2 段下限判定

- [x] 1.1 `src/cloudflare.js` に安定版 semver 比較（`compareSemver`・更新種別判定）と `recommendedNodeRange`（現行 `>=24`）を用いた `checkNodeVersionCompatibility` の最小ライン警告判定（`atMinimumWarning`）を追加し、`test/deploy.test.js` の単体テスト（大小比較・プレリリース除外・Node 下限エラー／最小ライン警告／推奨以上 OK）が通ることを確認する。

## 2. `doctor` のローカル／クラウド差分・足場ズレ・npm 最新版チェック

- [x] 2.1 `src/deploy.js`・`src/commands.js`・`src/i18n.js` に、`doctor` でのプロジェクト足場ズレ検知（`planProjectScaffoldSync` の読み取り専用再利用）、クラウド実状態との差分警告（旧版 Worker・`compatibilityDate` 差分・未適用 DO スキーマ移行）、および最小 Node.js ライン警告を英日メッセージ付きで実装し、`test/deploy.test.js`・`test/cli.test.js` でファイル・クラウド無変更かつ各警告が出力されることを検証する。
- [x] 2.2 `src/deploy.js`・`src/commands.js`・`src/i18n.js` に `doctor` 限定・非致命の `checkLatestRssSpoolVersion`（3 秒タイムアウト、`redirect: "manual"`、安定版 semver のみ、`registryFetchImpl` 分離、`CI` / `RSSSPOOL_NO_UPDATE_CHECK` / `NO_UPDATE_NOTIFIER` / `--no-update-check` で抑止、未認証・`cf` 未導入時でもローカル結果表示）を実装し、`test/deploy.test.js`・`test/cli.test.js` でパッチ／マイナー／メジャー案内、プレリリース・同等版無視、失敗・タイムアウト非致命、抑止動作、および `preview` / `deploy` / `sync` / `upgrade` からレジストリへ問い合わせないことを検証する。

## 3. サポート・互換性ポリシーの英日公開ドキュメント整備

- [x] 3.1 `SECURITY.md` / `SECURITY_ja.md` に Supported Versions（サポート対象バージョン）表を追加し、互換性・SemVer・DO SQLite 移行・Node.js／`cf`／`compatibility_date`・非推奨ポリシー・プラットフォーム境界をまとめた `docs/support.md` / `docs/support_ja.md` を新設したうえで、`README.md`（GitHub `blob/main` URL）・`README_ja.md`・`docs/operations.md` / `docs/operations_ja.md`（相対リンクおよび `--no-update-check` / 環境変数記載）から相互リンクし、全公開文書のリンク・アンカー整合を検証する。

## 4. 統合検証と内部記録更新

- [x] 4.1 `npm test`・`npm run test:workers`・`npm run pagination:verify`・`npm pack --dry-run`（19 ファイル構成・不要ファイル非混入・新規依存ゼロ）・リポジトリ外 `/tmp` クリーン環境での tarball 導入および `doctor --help` / `--no-update-check` 動作確認・`OPENSPEC_TELEMETRY=0 openspec validate --all --strict`・`git diff --check` がすべて通過することを確認し、`docs/decisions/0011-update-awareness-and-support-policy.md` と `docs/roadmap.md` に検証結果を記録する。

## Workflow follow-up

- レビュー承認後に `openspec/specs/npm-cli/spec.md` へ同期し、本変更をアーカイブする。
