# Proposal

## Why

Cloudflare Free で、番組登録から静的ページの更新までを無人で継続できるかは未確認である。特に DO 内の生成処理と公開中のサイトを保護する仕組みを、本体の設計を確定する前に検証する。

## What Changes

- 同じ入力で繰り返し実行できる検証環境を用意し、100、1,000、5,000 件の番組で初回生成、差分反映、障害復旧を試す。
- ローカルでの動作確認と Free 上の実測を区別し、処理単位、費用、配信経路、導入手順の判断材料を残す。
- 検証結果をロードマップと ADR に反映する。製品版テーマ、音源の保存、自動セットアップの実装は対象外とする。

## Capabilities

### New Capabilities

- `publication-benchmark`: RSS 同期から静的サイト公開までの再現可能な負荷試験、障害試験、結果の比較。

### Modified Capabilities

なし。

## Impact

検証用の JavaScript、Hono JSX、合成 RSS と計測手順を追加する。実環境では隔離した Worker、Cron、SQLite 付き DO、Alarm、R2 を使用し、アカウントの利用枠を消費する。公開サイトや実在番組のデータは使わない。
