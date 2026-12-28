# Design

## Context

Step 1 の `fetchFeed` と `pages` はファイル操作から独立している。[Step 0](../../../../docs/step0-results.md) では R2 の直接配信で古い CSS と 404 が残った。Worker 経由では公開版の切り替えを確認できた。

## Goals / Non-Goals

**Goals:** 配信者が公開を開始し、生成から配信まで Cloudflare 内で完結させる。

**Non-Goals:** Cron、過去回の蓄積、差分更新、画像や音源のコピー。`npm run generate` はローカル確認用に残す。

## Decisions

- **生成**：[ADR 0003](../../../../docs/decisions/0003-cloudflare-architecture.md) に沿い、Worker がシークレットで認証した POST から番組の DO を呼ぶ。RSS URL はデプロイ設定に固定する。DO が共通処理で全ページを生成するため、`dist/` のアップロードは不要。Step 3 で同じ処理を定期起動できる。
- **公開**：[ADR 0005](../../../../docs/decisions/0005-static-site-generation.md) の候補から版別保存を選ぶ。非公開 R2 の新しい版に HTML と CSS を書き、全件成功後に公開版を示すキーを更新する。途中で失敗したら切り替えず、次回は新しい版でやり直す。
- **配信**：Worker がリクエストごとに公開版を読み、`/` と `/index.html`、`/episodes/<32桁の小文字16進数>.html`、`/style.css` のみを解決する。初回公開前は 404。閲覧時に DO は呼ばず、当初はキャッシュを無効にする。音声は[配信元を参照](../../../../docs/decisions/0006-media-storage.md)する。

## Risks / Trade-offs

- 全件生成は大きな番組で呼び出し制限に達し得る → まず小さな番組で一括公開し、失敗時の旧版維持を確認する。分割再開は Step 3 で扱う。
- 閲覧ごとに Worker と R2 読み取りが発生し、旧版も残る → 実機検証は少数回に限り、検証用リソースは終了後に撤去する。定期更新の導入時に旧版の削除を扱う。

## Migration Plan

既存サイトと分けた検証用サブドメインで合成 RSS を公開する。更新失敗と再公開を確認後、今回作成したドメイン設定、Worker、検証データを撤去する。既存のローカル出力に移行作業はない。
