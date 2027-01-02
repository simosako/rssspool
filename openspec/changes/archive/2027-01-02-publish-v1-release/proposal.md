# Proposal

## Why

Step 15〜19.5 で npm 配布物、Cloudflare 導入コマンド（`doctor` / `deploy` / `sync`）、サイト・CLI の英日対応、公開ドキュメント一式、各回 URL カスタマイズと旧リンク転送、および Linux / Cloudflare Free 実機での通し検証と撤去まで完了した。残存リスク・配布内容・権限を最終確認し、明示的な公開判断を経て RssSpool `v1.0.0` を npm レジストリ、Git タグ、GitHub Release として正式公開し、公開レジストリ経由の新規導入まで確認する。

## What Changes

- 公開向けパッケージ設定（`package.json` から `"private": true` を外し、`description`・`keywords`・`homepage`・`bugs` を整備し、`package-lock.json` と同期）および `THIRD_PARTY_NOTICES.md`・`npm audit`・配布ファイル一覧（`npm pack --dry-run` / `npm publish --dry-run`）を最終確認する。
- 公開前注記と Step 19.5 反映漏れの公開文書を更新する（`README.md` / `README_ja.md` の公開前注記解除と既定 URL・`episodeUrlPattern`・`redirects.txt` 記載の整合、`docs/quick-start.md` / `docs/quick-start_ja.md` の公開前注記解除、`CHANGELOG.md` / `CHANGELOG_ja.md` の `1.0.0` リリース日付確定と未検証範囲の明記）。
- GitHub の脆弱性非公開報告設定、CI の全件通過、npm レジストリのパッケージ名・認証・2FA/公開権限、および未確認範囲を含む残存リスクを整理し、利用者の明示的な公開承認（Go/No-Go 判断）を得る。
- 承認後に、CI 通過済みの `main` コミットから `rssspool@1.0.0` を npm レジストリへ公開し、注釈付き Git タグ `v1.0.0` と GitHub Release `v1.0.0`（既知の制約・未検証範囲を含むリリースノート）を作成する。
- 公開後、リポジトリ外のクリーンな環境（グローバル `cf` / Wrangler 除外）で live の npm レジストリから `npx rssspool@1.0.0 init` → `npm install` → `npm run preview`、CLI 英日切替、配布リンク到達性を実機検証し、結果と残存リスクをリリース記録（`docs/step20-release-record.md`）と [ロードマップ](../../../../docs/roadmap.md) に記録する。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

なし。RssSpool 本体や CLI の仕様上の振る舞いは変更せず、v1.0.0 正式公開に向けた配布設定・文書更新・公開判断・公開作業・公開後検証を行う（`.openspec.yaml` に `skip_specs: true` を設定）。

## Impact

- パッケージ・依存: `package.json`、`package-lock.json`、`THIRD_PARTY_NOTICES.md`
- 公開文書: `README.md`、`README_ja.md`、`docs/quick-start.md`、`docs/quick-start_ja.md`、`CHANGELOG.md`、`CHANGELOG_ja.md`
- 内部記録: `docs/step20-release-record.md`、`docs/roadmap.md`
- 外部公開先（明示承認後のみ実行）: npm レジストリ（`rssspool@1.0.0`）、GitHub リポジトリ（タグ `v1.0.0`、GitHub Release `v1.0.0`）
- 対象外: 新機能の追加、破壊的変更、v1.0 未満からの移行、macOS / Windows 実機検証や実デスクトップ OAuth 検証の新規実施（未検証範囲としてリリースノートと記録に明記する）
