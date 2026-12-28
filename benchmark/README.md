# Step 0 ローカル検証

Node.js と npm が必要。Cloudflare へのデプロイや認証は不要。

```sh
npm install
npm run dev
```

別の端末で `curl http://localhost:8787/` を実行し、`RssSpool feasibility` を含む HTML が返ることを確認する。終了時は開発サーバーを停止する。これはローカル実行であり、Cloudflare Free の制限を確認した結果ではない。

合成フィードと画像の再現性は `npm test` で確認する。`benchmark/fixtures.js` の `feed(count)` は固定 GUID と、共通画像・各回固有画像を交互に参照する RSS を返す。`image(path)` は対応する合成 SVG を返す。URL は予約済みの `example.invalid` を使用し、音源を取得しない。

`benchmark/parse-feed.js` は検証用の既知の合成 RSS を `fast-xml-parser` で解析し、XML の妥当性、必須項目、GUID の重複を確認する。実在する RSS 全般や信頼できない入力の安全性を検証した実装ではない。

`npm run measure:fixture -- 100` はローカル Node.js でのフィード生成を 1 処理単位として JSON を出力する。CPU はプロセスのユーザー時間とシステム時間の差、メモリは処理後のプロセス RSS であり、DO の呼び出し単位の値やピーク値ではない。この処理は SQLite と R2 を使用しないため、その操作数は 0。未取得の値は `null` とし、0 と区別する。後続の解析・保存・公開処理についての測定結果ではない。

`local-measurement.json` はこのコマンドの実行例であり、他の環境での再現値や Cloudflare 上の実測値ではない。

SQLite と R2 の計測確認は `npm run measure:dev` を起動し、別の端末から `curl http://localhost:8787/` を実行する。ポートが使用中の場合は起動時に表示されるポートを使う。`benchmark/wrangler.measurement.jsonc` はローカル専用でありデプロイしない。DO 内で SQLite に 1 行を書いて読み、ローカル R2 に 1 オブジェクトを書いて読む。SQLite の行数はテーブル作成を含む各 SQL カーソルの `rowsRead` / `rowsWritten` を集計し、R2 の操作数はこの処理で実行した呼び出しを数える。CPU・メモリは取得できないため `null`、経過時間はローカル workerd の `performance.now()` の差であり、解像度の制約で 0 になり得る。終了時は開発サーバーを停止する。

`local-storage-measurement.json` はローカルでの初回実行例。SQLite のスキーマ作成を含むため、既存の状態で繰り返すと行数は異なる。実環境の課金値や公開処理の性能ではない。

## 初回公開のローカル検証

`npm run publication:dev` を起動し、別の端末から `npm run publication:run -- 100`、`1000`、`5000` を順に実行する。既定ポート以外の場合、件数の次に `http://127.0.0.1:8788` のように指定する。通常モードのランナーはローカル HTTP のみ許可し、実環境は `--remote` と Secret ファイルの明示が必要。終了時は開発サーバーを停止する。`benchmark/wrangler.publication.jsonc` とこの検証用 Worker はアクセス制御がないためデプロイしない。

合成 RSS を DO で解析・SQLite に保存し、20 件ずつ描画してローカル R2 に書き込む。別プロセスのランナーが入力件数から独立に期待キーを作り、R2 全キー、トップ・一覧・各回・画像への HTTP アクセス、元音源 URL と画像 URL を照合する。想定外キーは音源コピーを含めて失敗扱いにする。結果は `results/local-*.json` を参照する。

解析・保存・描画・書き込みの値はローカル workerd の `performance.now()` による各処理の経過時間で、合計は各バッチの値を加算したもの。CPU 時間やピークメモリではなく、0 ms の場合は無処理の証拠にもならない。SQLite はカーソルの計測値、R2 は成功した PUT と照合の GET・LIST の呼び出し数を示す。`OFFSET` での再走査により、件数に対して SQLite 行読み取りが大きく増える。ローカルの値は Cloudflare Free の制限や課金量を実測したものではない。

## 差分更新のローカル検証

`npm run update:dev` を起動し、別の端末で `npm run update:run` を実行する。既定ポート以外の場合は引数に `http://127.0.0.1:8788` のように指定する。終了時は開発サーバーを停止する。`wrangler.update.jsonc` の Worker もアクセス制御がなく、デプロイしない。

100 件で初回同期後、未変更、1 件追加、説明修正、最古の回を入力から除外、CSS 変更を順に実行する。各段階で一覧の重複と欠落、全回の URL と音源 URL、削除対象の保持、説明と CSS の反映、書き込み対象を確認する。結果は `results/local-update.json`。この試作は現在のキーを直接更新するため、書き込み途中の公開保護や障害復旧は検証していない。

## 版切り替えと中断のローカル検証

`npm run recovery:dev` を起動し、別の端末で `npm run recovery:run` を実行する。ポート変更時は引数でローカル URL を渡す。`wrangler.recovery.jsonc` の Worker にもアクセス制御はなく、デプロイしない。

4 オブジェクトから成る版を SQLite の進捗に従い 1 件ずつ書き、全件後に R2 の公開版ポインターを更新する。合成 RSS の 503 応答と R2 書き込み後・進捗確定前の停止を注入し、旧版のトップ・一覧・各回と版固有 CSS を毎回 HTTP で確認する。再試行時に同じキーを再書き込みし、公開後も保存した旧 HTML から旧 CSS を取得できるか確認する。RSS 応答と停止はコードでの故障注入であり、実際のネットワーク障害やプロセス強制終了ではない。保存した HTML はキャッシュ済みページを模したもので、CDN キャッシュ自体は検証していない。結果は `results/local-recovery.json`。

`npm run test:workers` では Cloudflare の Workers Vitest 統合を使い、書き込み後の中断、予約済み Alarm の削除、次の Cron ハンドラー呼び出し、残りの Alarm を順に実行する。Cron は合成の HTTP 304 を受けたものとして未完了作業を確認し、同じキーを再実行する。Alarm はテストヘルパーで即時実行し、完了後の 4 キーの欠落・重複、公開版、Alarm の停止を照合する。実際の配信元や Cloudflare 上の Cron / Alarm の実測ではない。

## 実環境の使用量確認

実環境の権限・利用量・アクセス制限、専用リソースの停止と削除、配信経路の観測結果は [`cloudflare-run.md`](cloudflare-run.md) を参照する。`CLOUDFLARE_API_TOKEN` を設定して `node benchmark/check-usage.js` を実行すると、使用量 API と分析 API の確認を繰り返せる。トークンを引数やリポジトリに書かない。分析の遅延やサンプリングにより、出力は正確なリアルタイム残枠ではない。
