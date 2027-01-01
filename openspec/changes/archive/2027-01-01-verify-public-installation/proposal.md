# Proposal

## Why

Step 15〜18 で npm 配布物、Cloudflare 導入コマンド（`doctor` / `deploy` / `sync`）、サイトと CLI の英日対応、公開ドキュメント一式が揃った。v1.0 の公開判断（Step 20）に進む前に、開発用リポジトリに依存しないクリーンな環境（Node.js 24 と npm のみ）で、最終配布物（tarball）と公開ガイドだけに従って導入・ローカル試用・Cloudflare 公開・更新・非公開・復旧・撤去まで完走できることを実機で実証し、OS 別（Linux / macOS / Windows）および認証方式別の確認済み範囲と未確認範囲を確定する。

## What Changes

- [Step 19 引き渡しチェックリスト](../../../../docs/step19-handoff.md) に従い、開発リポジトリ外の一時ディレクトリに `npm pack` の tarball のみを導入し、英語・日本語の両ガイドでローカル試用（Part 1）から設定反映・言語独立動作まで検証する。
- 専用の一時公開先（未使用サブドメイン・合成 RSS・分離した秘密保存先）を用い、公開ガイドの手順どおりに診断（`doctor`）、ドライラン、初回公開（`deploy`）、公開確認、手動同期（`sync`）、自動同期（15 分 Cron）、過去回保持、設定変更・緊急非公開（HTTP 404）・不正設定時の旧版維持、一時停止、手動撤去までを通し検証する。
- 検証中に手順の曖昧さ・誤記・軽微な不具合が見つかった場合は公開ガイドや実装を修正して再検証し、すべての検証結果、撤去確認、および Linux / macOS / Windows・OAuth 等の確認済み範囲と未確認範囲を検証記録（`docs/step19-verification.md`）と [ロードマップ](../../../../docs/roadmap.md) に残す。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

なし。既存の仕様・公開手順の通し検証と結果記録を行う（`.openspec.yaml` に `skip_specs: true` を設定）。

## Impact

一時的な検証用ローカルディレクトリ・一時 Cloudflare リソース（Worker・SQLite DO・非公開 R2 バケット・独自ドメイン・検証用合成 RSS）、検証記録ドキュメント（`docs/step19-verification.md`）、[ロードマップ](../../../../docs/roadmap.md)、および検証で判明した公開ドキュメント等の軽微な修正が対象。npm レジストリ公開・Git タグ作成・GitHub Release 作成は Step 20（`publish-v1-release`）で行う。
