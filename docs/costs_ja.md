# 料金と Cloudflare 無料枠ガイド

[English (Original)](costs.md)

RssSpool は Cloudflare Free 枠での運用を目指していますが、**無料での運用は保証されません**。Cloudflare アカウントに発生する費用は利用者の負担となり、公開前にダッシュボードで R2 を手動有効化する必要があります。

> **確認日:** 以下の上限・単価は **2026-12-29** 時点のものです。公開や規模拡大の前に、必ず Cloudflare の公式料金ページで最新情報を再確認してください。

計算式や計測条件の詳細は[利用量試算ガイド](usage-estimation.md)を参照してください。

## 公式の上限・料金リファレンス

| リソース | 集計期間 | 無料枠 | 超過時・Paid 時の参考単価 | 参照先 |
| --- | --- | --- | --- | --- |
| Workers リクエスト | 日次（00:00 UTC） | 100,000 回/日 | Workers Paid で月間枠へ移行 | [Workers Pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| Workers CPU 時間 | リクエスト単位 | 10 ms/リクエスト | Workers Paid で拡張 | [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Durable Objects リクエスト | 日次（00:00 UTC） | 100,000 回/日 | Workers Paid で月間枠へ移行 | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| Durable Objects 実行時間 | 日次（00:00 UTC） | 13,000 GB-s/日 | $12.50 / 100 万 GB-s（Paid 超過分） | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite 読み取り行数 | 日次（00:00 UTC） | 5,000,000 行/日 | Workers Paid で月間枠へ移行 | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite 書き込み行数 | 日次（00:00 UTC） | 100,000 行/日 | Workers Paid で月間枠へ移行 | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite 保存容量 | アカウント合計 | 5 GB（単一 DO 上限 10 GB） | Paid 超過課金 | [DO Limits](https://developers.cloudflare.com/durable-objects/platform/limits/) |
| R2 Class A（`PutObject`、`ListObjects` 等） | 月次 | 1,000,000 回/月 | $4.50 / 100 万回 | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 Class B（`GetObject`、`HeadObject` 等） | 月次 | 10,000,000 回/月 | $0.36 / 100 万回 | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 削除 | 月次 | 無料 | 無料 | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 ストレージ（Standard） | 月次（GB-month） | 10 GB-month/月 | 既存 PAYGO（2027-03-15 まで）$0.015 / GB-month、新規（2027-01-01 以降）・2027-03-15 以降は $0.0185 / GB-month | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 下り転送（Egress） | 月次 | 無料 | 無料 | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |

## 試算例（単一一覧・ページ分割なし）

前提: 既定の 15 分間隔 Cron（96 回/日、30 日/月）、少数変更 1 回あたり 2 件変更（新着 1 + 修正 1）、各回 HTML サイズ 4,096 B 仮定、1 PV = 2 リクエスト（HTML + CSS、`no-store`）、他用途なし。

| シナリオ | ピーク日 Workers（/100k） | ピーク日 DO（/100k） | ピーク日 DO GB-s（/13k） | ピーク日 SQLite 読（/5M） | ピーク日 SQLite 書（/100k） | SQLite 容量（/5 GB） | 月間 R2 A（/1M） | 月間 R2 B（/10M） | R2 容量（/10 GB-m） | 単独枠判定 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 100 件・週 1 更新・日 300 PV（ピーク 1,500） | 3,096 | 96 | 2.54 | 10,772 | 25 | 0.50 MB | 124 | 64,080 | 0.0009 | 枠内 |
| 1,000 件・週 2 更新・日 2,000 PV（ピーク 10,000・全件 1 回） | 20,096 | 146 | 29.81 | 102,222 | 4,140 | 4.60 MB | 1,044 | 410,880 | 0.0085 | 枠内 |
| 5,000 件・毎日更新・日 5,000 PV（ピーク 25,000・全件 1 回） | 50,096 | 346 | 128.89 | 507,222 | 20,540 | 22.79 MB | 5,154 | 1,022,880 | 0.0423 | 枠内 |
| 5,000 件・ピーク日 60,000 PV 集中 | **120,096** | 346 | 128.89 | 507,222 | 20,540 | 22.79 MB | 5,154 | 1,232,880 | 0.0423 | **Workers 日次超過** |
| 5,000 件・同日全件変更 6 回集中（GC 10,000 件） | 2,096 | 1,596 | 759.90 | 578,460 | **103,090** | 22.79 MB | 30,044 | 182,880 | 0.0423 | **SQLite 日次書超過** |

注意: SQLite の行数や DO の稼働 GB-s の一部は**モデル計算の仮定値**であり、Cloudflare 側の正確な課金計上値ではありません。未計測の項目をゼロとみなさないでください。

## 無料枠を超えやすい要因

### アカウント全体での枠共有

すべての上限は**同じ Cloudflare アカウント内の他の Worker・Durable Object・R2 バケットと共有**されます。他サイトや他プロジェクトがあると、RssSpool で使える残量は減ります。

### 閲覧の集中（Workers 日次リクエスト枠）

1 PV で HTML と CSS の 2 リクエストを使います。他用途がない場合でも、1 日（UTC 基準）約 **49,952 PV** で R2 Class B より先に Workers の日次 10 万リクエスト枠に達します。

### 大規模番組での連続全件変更（SQLite 書き込み枠）

`title`、番組カバー、`siteUrl`、解決後の `language` を変更すると全 HTML を再生成します。5,000 件の番組で同日中に全件変更を 5〜6 回繰り返すと、SQLite の日次 10 万行書き込み枠を超過し得ます。通常の少数変更の消費はごくわずかです。

### ページ分割と再試行の影響

- **ページ分割（`episodesPerPage`）:** ページ番号は掲載順の位置を表すため、先頭に新着を 1 件追加するだけで**全一覧ページ**が再生成対象になります。
  - 500 件・`episodesPerPage: 25`（一覧 20 ページ）: 新着 1 件の追加で **23 PUT**（分割なしは 4 PUT）。
  - 5,000 件・`episodesPerPage: 25`（一覧 200 ページ）: 新着 1 件の追加で **203 PUT**（一覧保存だけで 10 バッチ）。
  - 5,000 件・`episodesPerPage: 1`: 初回公開で **10,003 PUT**。大規模番組での極端に小さい値は推奨しません。
  - 分割構成での Cloudflare Free 実機における CPU 時間、DO 実課金 GB-s、SQLite 実課金行数は**未計測**です。
- **再試行とやり直し:** R2 の一時エラー `10001` が起きると、書き込み 1 件につき同じ呼び出し内で最大 3 回の追加 PUT（合計最大 1.7 秒待機）が発生します。Cron や手動 `sync` による再開、分割途中の設定変更によるやり直しも DO 呼び出し・SQLite 書き込み・R2 Class A を増加させます。

サイト全体の設定変更や反響の大きい公開の後は、Cloudflare ダッシュボードで利用量を定期的に確認してください。
