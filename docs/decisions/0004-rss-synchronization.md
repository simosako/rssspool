# ADR 0004: RSS の定期同期と処理の再開

## Status

Proposed — Cron による定期起動を基本とし、Alarm の併用を検証する。

Step 3 では初回から 15 分間隔の Cron と条件付き取得を採用した。SQLite に保存した公開待ち状態を確認し、304 でも未公開なら再生成する。Step 3 時点では一括処理のため Alarm による継続は保留する。

Step 0 の[結果](../step0-results.md)では合成 304 と Alarm 停止からの再開を確認した。一方、合成応答による試作であり、実際の RSS や全規模の障害復旧は未検証のため Proposed を維持する。

## Context

新規公開、過去回の修正、フィードの掲載範囲の変化を取り込みたい。初回の大量処理や一時障害があっても、手作業なしで同期を再開できることが望ましい。

## Decision

Step 9 では取得条件に解析形式の版を保存する。旧形式のまま HTTP 304 を受けると除去済みのリンク先を復元できないため、移行時は条件なしで再取得し、同期成功後に条件付き取得を再開する。掲載外の回は保存済みの本文を維持する。

Step 7 では保存と公開範囲を分離し、`hiddenEpisodes` で指定された回を SQLite に保持したまま公開対象から除外する。RSS からの消失は自動では非公開にしない。設定変更は HTTP 304 でも検出し、分割公開中に設定が変わった場合は旧作業を放棄して新設定で一貫した版を再開する。

Step 6 で採用した方式では、同期結果と作業行を一括確定し、手動・Cron・Alarm が同じ進捗を使う。生成中は再同期せず、外観・形式の変更は別版で再開し、移転時は新しい取得結果を待つ。障害後は次の Cron または手動で再開する。実機での 100〜5,000 件および実 Cron 復旧は [Step 6](../step6-results.md)・[Step 7](../step7-results.md) で確認済み。

Cron Trigger から番組の DO を呼び出す。検証時の間隔は 15 分を候補とする。条件付き HTTP リクエストを利用し、必要に応じて正規化した内容を比較する。GUID を優先して各回を識別し、タイトル変更で公開 URL が変わらないようにする。

取得済みの状態、公開済みの状態、未完了の作業を SQLite で区別する。大量処理は進捗を保存し、Alarm で継続する。次の Cron でも未完了分を確認する。再実行時に同じ回や作業が重複しないようにする。

## Alternatives Considered

- Cron だけで続行すると20件ごとに最大15分待つ。

- Alarm のみ：次回時刻を柔軟に決められるが、初回予約と再試行終了後の復旧が必要になる。
- GitHub Actions の定期実行：プライベートリポジトリの実行枠を継続的に消費する。
- 毎回の全生成：実装は簡単だが、変更がない場合も書き込みが増える。

## Consequences

Alarm の重複実行や Cron との重なりを考慮する。RSS の取得失敗や解析失敗で既存データを削除しない。HTTP 304 でも未完了の公開作業は再開する。

## Open Questions

GUID の欠落・重複、毎回変化する配信日時、設定での RSS URL 変更をどう扱うか。再試行の上限と異常の通知方法も決める。

## References

- [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Durable Objects Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)
