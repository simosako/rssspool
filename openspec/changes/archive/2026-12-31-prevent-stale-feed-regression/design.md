# Design

## Context

[Step 8](../../../docs/step8-results.md#新着が一時的に末尾へ移った原因) では保存された ETag と掲載順の逆戻りを確認した。当時の XML は残っておらず、CDN の関与や日時の逆転は未確認。[RSS 2.0 仕様](https://www.rssboard.org/rss-specification#optionalChannelElements) の lastBuildDate は任意なので、比較可能な場合に限って使う。

## Goals / Non-Goals

**Goals**

- [ADR 0004](../../../docs/decisions/0004-rss-synchronization.md) の同期時に番組と各回の巻き戻りを防ぎ、[ADR 0005](../../../docs/decisions/0005-static-site-generation.md) の差分公開と再試行を保つ。

**Non-Goals**

- 日付による各回のソート、過去版の履歴保存、CDN の制御、比較できない応答の保留は行わない。

## Decisions

1. RSS 解析時に channel 直下の lastBuildDate を読み、タイムゾーンを含む有効な日時を UTC のミリ秒に正規化する。取得時刻より 15 分を超えて先なら無効とする。通常の Cron 1 周期分を時計のずれの許容幅とする提案で、RSS 仕様の制限ではない。
2. 描画入力から日時を分離し、既存の SQLite の feed.validators JSON に任意の基準日時を加える。同期結果と同時に確定し、公開失敗後も保持する。本文が変わらなくても日時の前進を保存する。旧データは最初の有効な HTTP 200 から基準を持ち、304 では変更しない。URL 変更後の取得失敗では旧状態を維持する。
3. Publisher の同期で取得後、mergeEpisodes の前に判定する。手動の無条件取得にも適用する。古ければ受信データと取得条件を捨て、304 と同様に保存済みデータで未完了作業と設定変更を処理する。取得処理全体を早期終了すると非公開設定が反映されない。条件付き取得用の ETag は順序を表さず、各回の pubDate では過去回の修正を判定できない。

## Risks / Trade-offs

- 欠落・不正・同時刻では旧版を判別できない。日時が正しく進まない配信元では正当な更新を無視する可能性がある。新しい日時での差し戻しは受け入れる。
- 実測した掲載順を合成 RSS で再現し、日時はテスト用に設定する。過去の障害が確実に防げたとは断定しない。
