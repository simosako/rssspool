# Cloudflare 利用量の試算ガイド

配信者が自分の番組規模・更新頻度・閲覧数から Cloudflare Free 枠の消費を見積もり、無料枠を超えやすい要因を確認するための計算式と試算例をまとめる。試算式は [benchmark/usage-estimation.js](../benchmark/usage-estimation.js) と [test/usage-estimation.test.js](../test/usage-estimation.test.js) で再計算して照合している。

## 公式料金表と確認日

確認日：**2026-12-29**。最新の単価・無料枠は運用前に公式資料で再確認すること。

| サービス・項目 | 集計単位 | 無料枠（Workers Free / R2 Always Free） | 超過時・Paid 時の参考単価 | 参照資料 |
|---|---|---|---|---|
| Workers リクエスト | 日次（00:00 UTC リセット） | 100,000 回/日 | Workers Paid で月間枠へ移行 | [Workers Pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| Workers CPU 時間 | リクエスト単位 | 10 ms/リクエスト | Workers Paid で拡張 | [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Durable Objects リクエスト | 日次（00:00 UTC リセット） | 100,000 回/日 | Workers Paid で月間枠へ移行 | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| Durable Objects 実行時間 | 日次（00:00 UTC リセット） | 13,000 GB-s/日（128 MB = 0.125 GB 換算） | $12.50 / 100 万 GB-s（Paid 超過分） | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite 読み取り行数 | 日次（00:00 UTC リセット） | 5,000,000 行/日 | Workers Paid で月間枠へ移行 | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite 書き込み行数 | 日次（00:00 UTC リセット） | 100,000 行/日 | Workers Paid で月間枠へ移行 | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite 保存容量 | アカウント合計 | 5 GB（単一 DO 上限 10 GB） | Workers Paid 超過課金 | [DO Limits](https://developers.cloudflare.com/durable-objects/platform/limits/) |
| R2 Class A（`PutObject`, `ListObjects` 等） | 月次（請求期間） | 1,000,000 回/月 | $4.50 / 100 万回 | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 Class B（`GetObject`, `HeadObject` 等） | 月次（請求期間） | 10,000,000 回/月 | $0.36 / 100 万回 | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 削除（`DeleteObject`, `DeleteObjects`） | 月次（請求期間） | 無料 | 無料 | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 ストレージ（Standard） | 月次（GB-month） | 10 GB-month/月 | 既存 PAYGO 契約（2027-03-15 まで）$0.015 / GB-month、新規（2027-01-01 以降）・2027-03-15 以降は $0.0185 / GB-month | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 下り転送（Egress） | 月次 | 無料 | 無料 | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |

## 実測・仮定・未取得の区別

- **実測（[Step 7 検証記録](step7-results.md)）**: 合成 RSS 100・1,000・5,000 件における DO 呼び出し回数、R2 PUT 回数、対応表サイズ（5,252 B / 51,152 B / 255,152 B）、閲覧 1 ファイルあたりの R2 GET 回数（3 回）、旧版整理の削除推移（1 回最大 500 キー）、Cloudflare Free 実機での完了時間（少数変更 1.1〜1.9 秒、全件変更 21.4〜1,010.1 秒）。
- **実測（Step 13 ローカル検証、`npm run pagination:verify`）**: 合成 RSS 5,000 件を 1 件ずつ表示する場合の公開計画の JSON サイズ（2,009,848 B、JSON 解析約 3 ms）、対応表サイズ（349,029 B、分割解除後は 255,191 B）、一覧 5,000 件 + 各回 5,000 件の分割保存と一覧 1,200 件目での失敗中断からの再開（Cron 1 回 + Alarm 438 回、再開後 8,803 PUT、ローカル約 37 秒）、分割解除（3 PUT、4,999 ページ撤去）、旧版整理（GC 12 回、5,001 キー削除）。**Cloudflare Free 実機では未計測**（約 349 KB の対応表の Worker CPU 時間、DO 実課金時間・SQLite 読み書き行数、Alarm 438 回連続実行の完了時間と安定性を含む）。
- **仮定（モデル計算）**: SQLite のテーブル走査行数・書き込み行数、DO の実課金稼働秒数（128 MB = 0.125 GB 換算）、実番組 1 回あたりの HTML サイズ（例では合成 RSS の約 615 B ではなく実番組寄りの **4,096 B** を仮定）、1 ページ閲覧あたりのファイル数（HTML + CSS = 2 ファイル、`cache-control: no-store`）。
- **未取得**: Cloudflare 側で課金計上される正確な SQLite 読み書き行数、DO のアイドル保持時間を含む実課金 GB-s、Workers/DO の CPU・メモリピーク値。**未取得の項目をゼロとみなして無料と断定しないこと。**
- **アカウント共有と再試行**: すべての枠は同一 Cloudflare アカウント内の他 Worker・DO・R2 バケットと共有される。通信障害や保存失敗による再試行、手動公開の追加実行、設定変更による分割やり直しが発生すると、DO 呼び出し・SQLite 書き込み・R2 Class A は増加する。

公開時の R2 内部エラー `10001` に対する自動再試行は、同じ DO 呼び出しの中で行う。以下の式で求めた PUT 数に実際の再試行回数を加える。例えば 23 PUT の更新で 1 ファイルが 2 回失敗して 3 回目に成功した場合、送信は合計 25 回、追加の待機は 0.7 秒となる。上限到達後に Cron や手動公開から再開した分は別途加算する。送信回数と実際の課金対象件数は区別する。

## 計算式（単一一覧・`episodesPerPage` 省略時）

以下の基本式と試算例は `episodesPerPage` を省略した単一一覧（`index.html` のみ）を前提とする。ページ分割を有効にした場合の追加消費は後述の[ページ分割時の追加消費](#ページ分割時episodesperpage-指定時の追加消費)で区別して見積もる。

変数の定義：

- $N$：公開対象エピソード数（バッチ数 $B = \lceil N / 20 \rceil$）
- $I$：1 日の Cron 確認回数（既定 15 分間隔 = **96 回/日**、30 日 = 2,880 回/月）
- $U$：月間の少数変更回数、$k$：1 回の少数変更で変わるエピソード数（$k \le 20$、例：$k = 2$）
- $F$：月間の全件変更・初回公開回数（番組名・カバー・形式変更を含む）
- $P_{\text{day}}$：通常日の PV、$P_{\text{peak}}$：ピーク日の PV（1 PV = HTML + CSS の 2 ファイル要求）
- $U_{\text{peak}}, F_{\text{peak}}, D_{\text{peak}}$：ピーク日に発生する少数変更回数、全件変更回数、GC 削除キー数

各リソースの計算式：

1. **ピーク日 Workers リクエスト（日次枠 100,000）**  
   $W_{\text{peak}} = 2 P_{\text{peak}} + I$
2. **ピーク日 DO リクエスト（日次枠 100,000）**  
   $D_{\text{req}} = I + F_{\text{peak}} \times B$（閲覧では DO を呼ばない。$k \le 20$ の少数変更は Cron の 1 回で完了）
3. **ピーク日 DO 実行時間 GB-s（日次枠 13,000、仮定）**  
   $D_{\text{gbs}} = (I \times t_{\text{idle}} + U_{\text{peak}} \times t_{\text{minor}} + F_{\text{peak}} \times t_{\text{full}}) \times 0.125$  
   （$t_{\text{idle}} = 0.2\text{ s}$ 仮定、$t_{\text{minor}} = 1.1 / 1.3 / 1.9\text{ s}$ 実測、$t_{\text{full}} = 22 / 218 / 1010\text{ s}$ 実測上限側）
4. **ピーク日 SQLite 読み取り行数（日次枠 5,000,000、仮定）**  
   $R_{\text{sql}} = I \times (N + 10) + U_{\text{peak}} \times (2N + 12) + F_{\text{peak}} \times (2N + 25B)$  
   （毎回の Cron で GC 判定のため `owned_keys` を走査する項 $I(N+10)$ を含む）
5. **ピーク日 SQLite 書き込み行数（日次枠 100,000、仮定）**  
   $W_{\text{sql}} = U_{\text{peak}} \times (3k + 15) + F_{\text{peak}} \times (3N + 2B + 15) + D_{\text{peak}}$
6. **SQLite 保存容量 MB（アカウント枠 5,000 MB、仮定）**  
   $S_{\text{sql}} = (N \times (S_{\text{ep}} + 452) + 50,000) / 10^6$（例では $S_{\text{ep}} = 4,096\text{ B}$）
7. **月間 R2 Class A 操作（月次枠 1,000,000）**  
   $A_{\text{month}} = F \times (N + 4) + U \times (k + 3)$（GC の `DeleteObjects` は無料、台帳参照のため通常 `ListObjects` なし）
8. **月間 R2 Class B 操作（月次枠 10,000,000）**  
   $B_{\text{month}} = 3 \times 2 \times (29 P_{\text{day}} + P_{\text{peak}}) + 30 I$（閲覧 1 ファイルあたり 3 GET + Cron の GC 検証 1 GET）
9. **月間 R2 ストレージ GB-month（月次枠 10 GB-month、仮定）**  
   $S_{\text{r2}} = 2 \times (N \times S_{\text{ep}} + (51N + 200) + (80N + 2,000) + 2,500) / 10^9$（GC 収束後の最大 2 版分）

## 条件別の試算例

すべて 15 分間隔 Cron（$I = 96$）、30 日/月、1 回の少数変更で $k = 2$（新着 1 + 修正 1）、$S_{\text{ep}} = 4,096\text{ B}$ 仮定。

| シナリオ | ピーク日 Workers（/100k 日） | ピーク日 DO（/100k 日） | ピーク日 DO GB-s（/13k 日） | ピーク日 SQLite 読（/5M 日） | ピーク日 SQLite 書（/100k 日） | SQLite 容量（/5GB） | 月間 R2 A（/1M 月） | 月間 R2 B（/10M 月） | R2 容量（/10 GB-m） | 単独枠判定 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 100 件・週 1 更新・日 300 PV（ピーク 1,500 PV） | 3,096 | 96 | 2.54 | 10,772 | 25 | 0.50 MB | 124 | 64,080 | 0.0009 | 枠内 |
| 1,000 件・週 2 更新・日 2,000 PV（ピーク 10,000 PV・全件 1 回） | 20,096 | 146 | 29.81 | 102,222 | 4,140 | 4.60 MB | 1,044 | 410,880 | 0.0085 | 枠内 |
| 5,000 件・毎日更新・日 5,000 PV（ピーク 25,000 PV・全件 1 回） | 50,096 | 346 | 128.89 | 507,222 | 20,540 | 22.79 MB | 5,154 | 1,022,880 | 0.0423 | 枠内 |
| 5,000 件・ピーク日 60,000 PV 集中 | **120,096** | 346 | 128.89 | 507,222 | 20,540 | 22.79 MB | 5,154 | 1,232,880 | 0.0423 | **Workers 日次超過** |
| 5,000 件・1 日に全件変更 6 回集中（GC 10,000 件） | 2,096 | 1,596 | 759.90 | 578,460 | **103,090** | 22.79 MB | 30,044 | 182,880 | 0.0423 | **SQLite 日次書超過** |

## 無料枠を超えやすい主な要因

1. **ピーク日の閲覧集中（Workers 日次 100,000 リクエスト枠）**: 1 PV で HTML と CSS の 2 リクエストを使うため、他用途がない場合でも日約 **49,952 PV**（1 ファイル要求あたり 99,904 回）で Workers Free の日次上限に達する。R2 Class B（月 1,000 万回 ≒ 日平均約 5.5 万 PV）より先に Workers の日次枠が制約になる。
2. **大規模番組での同日中の連続全件変更（SQLite 日次 100,000 行書き込み枠）**: 5,000 件の番組で番組名・カバー・形式変更や初回相当の再生成を 1 日に複数回繰り返すと、1 回あたり約 15,515 行（+ GC 削除 5,004 行）を消費し、同日 5〜6 回で日次上限に達し得る。通常の少数変更（約 21 行/回）は影響が極めて小さい。
3. **ページ分割時の高頻度更新・極端な細分化**: `episodesPerPage` を小さくして一覧ページ数 $L$ が大きい番組で新着を先頭に頻繁に追加すると、1 回ごとに $L$ ページ分の R2 PUT、DO Alarm、SQLite 書き込み・GC 削除が上乗せされる。
4. **アカウント内の他用途と再試行**: 同一アカウントで別のサイトや Worker を動かしている場合はその消費を合算する。通信障害による再試行や分割途中の設定変更によるやり直しも消費を増やす。

## ページ分割時（`episodesPerPage` 指定時）の追加消費

公開回 $N$ 件を 1 ページあたり $E$ 件で分割すると、一覧ページ数は $L = \max(1, \lceil N / E \rceil)$ となり、単一一覧に対して追加の一覧が $L - 1$ ファイル（`page-2.html`〜`page-L.html`）増える。

- **初回公開・全件変更**: 単一一覧の式に加えて一覧分 $L - 1$ 回の R2 PUT、一覧バッチ最大 $\lceil L / 20 \rceil$ 回の DO 呼び出し（最終一覧バッチは CSS と各回の先頭バッチを続けて処理する）、`owned_keys`・`published_files` への書き込み増加が生じる。
- **新着の追加（先頭への追加）**: ページ番号は掲載順の位置を表すため、先頭に新着が増えると後続のすべてのページ内容がずれ、一覧 $L$ ページすべてが再生成対象になる。単一一覧時の少数変更 $k + 3$ PUT に対し、先頭新着を含む更新では最大 $k + L + 2$ PUT（追加分 $+ (L - 1)$ PUT）となり、$L > 20$ では一覧保存だけで $\lceil L / 20 \rceil$ バッチ（Alarm 追加）が走る。
  - 例（500 件・`episodesPerPage: 25`、$L = 20$）：新着 1 件の追加で一覧 20 + 新着詳細 1 + 対応表 1 + `current` 1 = **23 PUT**（単一一覧時の 4 PUT から +19 PUT）。
  - 例（5,000 件・`episodesPerPage: 25`、$L = 200$）：新着 1 件の追加で一覧 200 + 新着詳細 1 + 対応表 1 + `current` 1 = **203 PUT**（単一一覧時の 4 PUT から +199 PUT、一覧保存に 10 バッチ）。
  - 例（5,000 件・`episodesPerPage: 1`、$L = 5,000$）：初回は一覧 5,000 + 各回 5,000 + CSS 1 + 対応表 1 + `current` 1 = **10,003 PUT**。新着 1 件でも 5,000 ページ以上が再生成されるため、極端に小さい値は推奨しない。
- **一覧全体がずれない変更**: 既存回のタイトル修正だけならその回を含む一覧 1 ページと対象回の詳細のみ（4 PUT）、本文・個別画像だけの修正は対象回の詳細のみ（3 PUT）、`podcastLabel` の変更は `index.html` のみ（3 PUT）、`episodesPerPage` の変更・解除は一覧のみ（解除時は `index.html`・`manifest.json`・`current` の 3 PUT）で、各回と CSS は再利用される。
- **対応表・旧版削除・未確認事項**: 一覧が増えた分だけ `manifest.json` が拡大する（5,000 件・1 件表示のローカル計測では 255,191 B → 349,029 B）。ページ縮小・解除で不要になった一覧は直前版の保護が外れた後の定期実行で 1 回最大 500 キーずつ自動削除される（R2 削除は無料だが SQLite の書き込み行数を消費する）。分割構成での Cloudflare Free 実機における Workers CPU 時間、DO 実課金時間、SQLite 実課金行数は未計測である。
