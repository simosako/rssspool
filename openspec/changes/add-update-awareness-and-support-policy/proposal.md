# Proposal

## Why

Step 21・22 でアップグレード基盤（`rssspool upgrade`、認証付き `GET /publish` によるクラウド実状態取得）と任意の GitHub Actions / Dependabot 運用は整備できたが、ローカル単独運用の利用者が RssSpool の新バージョンやクラウドとの版・互換日・足場のズレに気づく導線がなく、サポート対象バージョンや互換性・非推奨の約束も公開文書に明文化されていない。`v1.2.0` 公開後の長期保守に向けて、最小の実装・運用コストで「更新の気づき」と「サポート方針」を整える必要がある。

## What Changes

- **`doctor` によるローカル・クラウド差分および足場ズレの警告:** 既存の `GET /publish` 実状態とローカルの RssSpool 版・`workerCompatibilityDate`・`targetSchemaVersion` を比較し、クラウド側の未反映更新（旧版・互換日更新・未適用スキーマ移行）やプロジェクト足場（`package.json`・`.gitignore`）の更新余地を `doctor` の警告として案内する。
- **`doctor` での軽量 npm 最新版チェック（非致命・抑止可能）:** `doctor` 実行時に外部依存なしで npm レジストリの最新安定版を短いタイムアウト（3 秒）で確認し、パッチ／マイナー更新には `npm install rssspool@latest` ＋ `npx rssspool upgrade`、メジャー更新には変更履歴・移行手順の確認を案内する。ネットワーク失敗・タイムアウトで `doctor` を失敗させず、`CI` 環境・環境変数（`RSSSPOOL_NO_UPDATE_CHECK` / `NO_UPDATE_NOTIFIER`）・`--no-update-check` で無効化できるようにする。
- **Node.js 最小対応ライン使用時の警告土台:** 既存の `engines.node`（`>=24`）未満でのエラー停止を維持しつつ、稼働可能な下限ラインと推奨ラインを分離管理できる判定を追加し、下限ライン使用時（`engines.node` は満たすが推奨ライン未満）に `doctor` で更新を促す警告を出せるようにする（LTS 判定や EOL 日付のハードコードは行わない）。
- **サポート・互換性方針の英日明文化:** `SECURITY.md` / `SECURITY_ja.md` にサポート対象バージョン（Supported Versions）表を追加し、セマンティックバージョニング、互換性・非推奨ポリシー、Node.js・`cf`・`compatibility_date` の保守方針をまとめた `docs/support.md` / `docs/support_ja.md` を新設して `README*`・`docs/operations*` から相互リンクする。
- **スコープ外（YAGNI）:** `.github/workflows/rssspool.yml` のテンプレート差分検知および `hiddenEpisodes` 旧パス形式の非推奨警告は今回見送る。

## Capabilities

### New Capabilities

（なし — 既存の `npm-cli` 能力の診断・更新案内要件を拡張する）

### Modified Capabilities

- `npm-cli`: `doctor` におけるローカル／クラウド差分警告、プロジェクト足場ズレ案内、非致命・抑止可能な npm 最新版チェック、および稼働可能な最小 Node.js ライン使用時の警告を追加する。

## Impact

- 対象コード: `src/cloudflare.js`（semver 比較・Node.js 下限／推奨判定）、`src/deploy.js`（`runDoctor`・`inspectPreflight` での差分・足場・npm 最新版チェック）、`src/commands.js`（`doctor` へのローカル版・足場定義・`--no-update-check` 受け渡し）、`src/i18n.js`（英日メッセージとヘルプ更新）。新規外部依存なし、`package.json` の `files`（19 ファイル）変更なし。
- 対象テスト: `test/deploy.test.js`、`test/cli.test.js`（オフライン既定・モック応答・タイムアウト／失敗非致命・CI／環境変数／オプション抑止・差分警告・Node.js 下限警告・英日文言）。
- 対象ドキュメント: `SECURITY.md` / `SECURITY_ja.md`、`docs/support.md` / `docs/support_ja.md`（新規）、`README.md` / `README_ja.md`、`docs/operations.md` / `docs/operations_ja.md`、`docs/decisions/0011-update-awareness-and-support-policy.md`、`docs/roadmap.md`。
