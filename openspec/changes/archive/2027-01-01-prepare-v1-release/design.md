# Design

## Context

[ADR 0001](../../../../docs/decisions/0001-product-scope.md) と [ADR 0007](../../../../docs/decisions/0007-deployment-and-configuration.md) に沿い、配信者が Git から導入する。現在の既定の Wrangler 設定は技術検証用である。

## Goals / Non-Goals

- Node.js 24 と固定した依存関係で、Cloudflare の資格情報を使わず再現できる検証を整える。
- 機能追加、外部へのデプロイ、公開判断は含めない。

## Decisions

- PR の検証は読み取り権限で実行する。検証用 Worker の設定は benchmark に移し npm run dev の動作を維持する。
- npm への公開は無効のままとし、本体と第三者のライセンス表示を分ける。依存監査と防御的レビューは対象と限界を記録する。

## Risks / Trade-offs

- ローカルの結果から GitHub Actions や Cloudflare 実機の成功を推定しない。要修正事項には対応状況と次の確認方法を残す。
