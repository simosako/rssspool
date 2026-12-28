# ADR 0005: DO での静的 HTML 生成と R2 への公開

## Status

Proposed

Step 3 では変更のない定期実行で R2 への書き込みを省略する。変更時は過去回を含む全件を別の版に保存する。差分生成に伴う複数版の参照管理を避けられる一方、過去回を含む総数が一括処理の上限を受ける。

[Step 2](../roadmap.md) では、公開中のファイルを上書きせず、版ごとに全件保存してから R2 の `current` を切り替え、Worker 経由で配信する方式を採用した。小規模な手動公開で旧版維持を確認した。定期更新での差分保存、分割実行、不要な版の削除は未検証。

Step 0 の[結果](../step0-results.md)では版別キーによる旧版保護と差分更新を別々の試作で確認した。R2 カスタムドメインの小規模試験では、上書き後の旧 CSS と 404 のキャッシュ、直接配信では Worker の安定 URL を解決できないことを観測した。両方式の統合と実運用上の公開手順は未検証のため Proposed を維持する。

## Context

SQLite に保存した過去の回も含め、閲覧時にデータベースへ接続せず表示できるサイトを作りたい。通常は新着数件の反映、初回や外観変更時には全体の再生成が必要になる。

## Decision

DO で対象データを少量ずつ読み、HTML を生成して R2 に書き込む。日常の更新は対象ページと関連する一覧・リンクなどに限定する。公開成功を確認する前に作業を完了扱いにしない。表示に必要な CSS や画像の更新も同じ公開手順で扱う。

## Alternatives Considered

- Astro + Workers Builds + Static Assets：既存のビルドと配信を利用できる。SQLite からの安全なデータ受け渡し、Deploy Hook、ビルド状態の追跡が必要。
- リクエストごとの HTML 生成：更新直後の表示は容易だが、閲覧が DO の稼働状況と処理能力に依存する。

## Consequences

ページ間の依存関係と公開の整合性を自分たちで管理する。全ページをメモリ上に保持しない。R2 の複数オブジェクトの書き換えを一括で切り替えられるとは仮定しない。

## Open Questions

- 世代ごとの公開切り替えと差分更新をどう両立するか。障害時に直前のサイトを維持できるか。
- R2 のカスタムドメインと配信用 Worker のどちらで、末尾スラッシュ、404、キャッシュ失効、独自ドメインなしの導入を扱うか。
- 1 回の処理件数を CPU、メモリ、サブリクエスト数の実測からどう決めるか。

## References

- [R2 Public Buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/)
- [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)
- [ADR 0004: RSS の定期同期](0004-rss-synchronization.md)
