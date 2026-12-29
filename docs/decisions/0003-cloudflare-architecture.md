# ADR 0003: Cloudflare 上の実行環境とデータ配置

## Status

Proposed — Cron と SQLite 付き DO を採用方針とし、Step 7 で差分公開・旧版整理・利用量試算まで実機検証済み（実番組での長期運用確認は Step 8）。

Step 7 の[検証記録](../step7-results.md)では、対応表導入により閲覧時の R2 GET は 1 ファイルあたり 2 回から 3 回へ増える一方、5,000 件時の対応表（約 255 KB）を O(1) 参照で解決することで Workers Free の 10 ms CPU 制限内に収まり、少数変更の R2 PUT を 5,003 回から 5 回へ削減できることを確認した。更新頻度・閲覧数別の無料枠比較は[利用量試算ガイド](../usage-estimation.md)に記録した。

Step 3 では Step 2 の番組ごとの DO 内に SQLite のテーブルを設け、Cron と手動公開で記録を共有する。R2 は引き続き生成済みサイトの配信に使う。

Step 0 の[結果](../step0-results.md)では Cron・DO・Alarm の実行と分割生成、配信経路の小規模比較を確認した。一括実行では Worker 側の API 呼び出し制限に到達し、利用枠の正確な残量と統合運用には未確認事項が残るため Proposed を維持する。

## Context

利用者の PC が停止中でも更新し、閲覧のたびに RSS を解析する負荷を避けたい。長期的に番組情報と画像を保持する必要がある。

## Decision

1 番組につき 1 つの Durable Object と 1 つの R2 バケットを基本案とする。Worker は Cron の受信と必要な配信処理、DO は同期・生成と SQLite の状態管理、R2 は画像と公開成果物の保存を担当する。

## Alternatives Considered

- Workers KV：軽量な更新確認には使えるが、複数のエピソードと処理進捗を一貫して更新する用途では SQLite を優先する。
- 静的なマニフェストのみ：公開版の識別には便利だが、掲載範囲から外れた各回や処理途中の状態を別途管理する必要がある。
- D1：複数の実行主体でデータベースを共有する要件が出た場合に再検討する。

## Consequences

運用基盤が Cloudflare に依存する。アカウント内の他の利用分も含めて CPU、経過時間、メモリ、SQLite 行数、R2 操作数を評価する。通常 Worker の制限と DO 固有の制限を区別する。

## Open Questions

DO の資料にある既定 CPU 時間 30 秒を Free で利用できるかは未確認。Cron からの呼び出しと Alarm の制限、分割処理の実用範囲を実測する。

## References

- [Durable Objects の制限](https://developers.cloudflare.com/durable-objects/platform/limits/)
- [Workers の制限](https://developers.cloudflare.com/workers/platform/limits/)
- [Durable Objects の料金](https://developers.cloudflare.com/durable-objects/platform/pricing/)
