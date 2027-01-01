# Proposal

## Why

Step 15 で配布物からプレビューできるようになったが、公開にはリポジトリの複製、2 種類の CLI の認証、設定の転記、秘密情報の手動登録が残っている。配信者が公開先と費用を確認し、同じ番組プロジェクトから安全に公開・更新できるようにする。

## What Changes

- 番組プロジェクトに検証した版の cf を npm 依存として追加する。Node.js 24 と npm で導入でき、プレビューには認証を求めない。
- npm run doctor で設定と公開前提を診断し、npm run deploy で認証、対象確認、初回構築または再デプロイ、公開要求まで案内する。
- npm run sync でデプロイ済みの設定のまま手動同期する。公開完了、受付、競合、失敗を区別する。
- 同一版の再デプロイで過去回を保持する。v1.0 未満の開発環境からの移行は扱わない。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

- `npm-cli` — 番組プロジェクトに Cloudflare 公開用の依存と操作を追加し、診断、対象確認、公開、再実行、秘密情報の扱いを定める。

## Impact

CLI、生成する package.json、npm 配布対象、Worker のビルドと利用者設定の受け渡し、検証手順に影響する。公開先は配信者の Cloudflare アカウント内の独自ドメイン、Worker、Cron、SQLite 付き Durable Object、非公開 R2 を使う。既存の配信・同期仕様は維持する。npm 公開は Step 20 で行う。
