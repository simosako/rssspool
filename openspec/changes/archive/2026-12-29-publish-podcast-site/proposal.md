# Proposal

## Why

手元で確認できた番組サイトを、配信者の独自ドメインでリスナーに届けたい。更新に失敗しても公開中のサイトを引き続き閲覧できるようにする。

## What Changes

- 配信者が手動で公開を開始すると、Cloudflare 上で設定済みの RSS からサイトを生成する。
- 独自ドメインで完成した版の HTML と CSS だけを配信する。
- 定期更新と RSS から外れた回の保存は Step 3 で扱う。

## Capabilities

### New Capabilities

- `site-publication`: 番組サイトの公開、独自ドメインでの配信、公開失敗時の旧版維持。

### Modified Capabilities

## Impact

Step 1 の生成処理を再利用し、Worker、Durable Object、非公開 R2 バケットを使う。既存のローカル生成手順は維持する。
