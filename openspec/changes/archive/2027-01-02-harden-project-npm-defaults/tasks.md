# Tasks

## 1. 番組プロジェクト既定設定（init・足場同期・CLI メッセージ）

- [x] 1.1 `src/commands.js` に標準の `allowScripts`（`esbuild: false`, `workerd: false`）と `overrides`（`miniflare > ws@>=8.0.0 <=8.23.3: ^8.23.4`）定数を定義し、`initProject` が生成する `package.json` へ含めるとともに、`test/cli.test.js` で新規初期化時の生成内容と既存動作を確認する（`node --test test/cli.test.js` が全件通過すること）
- [x] 1.2 `src/deploy.js` の `planProjectScaffoldSync`・`inspectScaffoldDrift`・`runUpgrade` および `src/i18n.js` の英日辞書を拡張し、`allowScripts` と `overrides` の不足検知・非破壊マージ（既存の `esbuild`/`workerd` 承認や `ws` override、非オブジェクト値の保護）・`--dry-run` 無変更・`overrides` 追記時の `npm install` 案内を実装し、`test/deploy.test.js` で旧版移行・既存設定尊重・`doctor` 警告・英日メッセージ・辞書キー整合を検証する（`node --test test/deploy.test.js` が全件通過すること）

## 2. リポジトリ整合・ドキュメント・ADR 記録

- [x] 2.1 RssSpool 自身の `package.json`（および必要に応じて `package-lock.json`）に `allowScripts` とスコープ限定 `overrides` を反映し、`npm install-scripts ls` で未レビュー警告 0 件かつ `npm audit` で脆弱性 0 件を確認する
- [x] 2.2 `docs/operations.md` / `docs/operations_ja.md`（および必要に応じ `docs/quick-start.md` / `docs/quick-start_ja.md`）に `npm warn install-scripts`（`allowScripts`）と `ws` 脆弱性（`npm audit fix --force` 禁止と `npm run upgrade` + `npm install` による安全な反映）を英日で追記し、`docs/decisions/0007-deployment-and-configuration.md`（または関連 ADR）と `docs/roadmap.md` に本決定・検証範囲（Linux 実測・macOS/Windows 未実測）を記録する（英日リンク・アンカー整合および `git diff --check` が通過すること）

## 3. 統合・クリーン環境検証

- [x] 3.1 `npm test`、`npm run test:workers`、`npm run pagination:verify`、`npm pack --dry-run`（19 ファイル構成・新規外部依存なし・ソースコメント追加なし）、およびリポジトリ外 `/tmp` クリーン環境での tarball 導入（`init` → `npm install --strict-allow-scripts` → `npm audit` 0 件 → `npm run preview` → `npm run deploy -- --dry-run`、および旧形式 `package.json` への `doctor` / `upgrade --dry-run` / `upgrade --skip-deploy`）がすべて通過することを確認する
- [x] 3.2 `OPENSPEC_TELEMETRY=0 openspec validate --all --strict` および `git diff --check` が通過することを確認する

## Workflow follow-up

- 実装・レビュー完了後に `openspec-archive-change` で本変更をアーカイブし、`openspec/specs/npm-cli/spec.md` へ同期する。
