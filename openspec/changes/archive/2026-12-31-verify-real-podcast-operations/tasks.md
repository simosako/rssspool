# Tasks

## 1. 事前確認と新規導入

- [x] 1.1 `node benchmark/check-usage.js` で開始前の Cloudflare 利用量（R2 請求集計・当日 Workers/DO 分析）を取得して時刻と値を控え、検証用の専用リソース名（Worker 名、未使用サブドメイン、専用 R2 バケット名）と既存リソース一覧を撤去照合用に記録する。完了条件：開始前ベースラインと撤去対象一覧が記録されていること。
- [x] 1.2 公開リポジトリの最新コミットを別の一時ディレクトリへ新規クローンし、[README.md](../../../../README.md#cloudflare-で公開する) の手順どおり `npm ci`、`wrangler.site.local.jsonc` 作成（`RSS_URL` は `https://anchor.fm/s/f95e6290/podcast/rss`）、`--dry-run`、専用 R2 バケット作成、公開用 Secret 登録付きデプロイを実行する。手順で迷った点やコマンド差分があれば都度メモする。完了条件：デプロイが成功し、認証なし `POST /publish` が HTTP 401 になること。
- [x] 1.3 初回公開（手動 `POST /publish` または初回 Cron）で 36 件が 2 バッチ（初回 + Alarm）で公開完了するまでを Worker ログ（`publication_accepted`・`publication_completed`）と R2 オブジェクト一覧（`current`・`manifest.json`・`index.html`・`style.css`・36 件 = 計 40 キー想定）で確認し、独自ドメインの `/` と複数エピソードページが HTTP 200 で返ることを検証する。完了条件：全 36 件が公開され、初回公開前 404 → 完了後 200 の遷移と R2 キー数が確認されていること。
- [x] 1.4 スマートフォン（実機および幅 360 px 相当のブラウザ）で公開サイトを開き、トップ一覧・番組カバー画像・各回詳細（最新回・最古回を含む複数回）・説明文の可読性・配信元音声の再生と停止・一覧への復帰を確認する。完了条件：レイアウト崩れや再生不能がなく、観測した端末・ブラウザ条件と結果が記録されていること。

## 2. 外観変更・個別非公開と旧版整理

- [x] 2.1 外観を 2 段階で変更する。まず `rssspool.json` の `title` だけを変更し、次にその表示名を保って `accentColor` と `custom.css` を変更する。各段階で再デプロイし、手動公開せず次の 15 分間隔 Cron による反映を幅 360 px の Chromium（モバイル表示）と HTTP 応答で確認する。完了条件：RSS が同じ条件で R2 一覧と各版の `manifest.json` を照合し、表示名変更で全 36 件の HTML が再生成され、色・CSS 変更で全 36 件が再利用されること、各段階で外観が反映され既存 URL と音声再生が維持されること。
- [x] 2.2 公開中の任意 1 回の相対パスを `rssspool.json` の `hiddenEpisodes` に追加して再デプロイし、次回 Cron の公開完了後にトップ一覧から対象回が除外され、対象 URL への GET・HEAD がともに HTTP 404 となること、および他の公開回が正常閲覧できることを確認する。完了条件：非公開回の 404（GET/HEAD）と一覧除外、他回の 200 が確認されていること。
- [x] 2.3 `hiddenEpisodes` から対象パスを外して再デプロイし、次回 Cron の公開完了後に同じ URL が HTTP 200 で再公開され一覧にも復帰することを確認する。あわせて、これまでの版送りで不要になった旧版オブジェクトが定期実行の GC（`gc_completed`）で自動削除され、R2 キー数が公開中 + 直前版 + `current` へ収束することを確認する。完了条件：再公開の 200 復帰、同一 URL 維持、および GC 後の R2 キー数収束が確認されていること。

## 3. 標準復帰後 24 時間の継続自動更新と利用量比較

- [x] 3.1 外観・非公開設定を標準状態（`rssspool.json` は `{}`、`custom.css` は空）へ戻して再デプロイ後、既定の 15 分間隔 Cron のまま日次境界（00:00 UTC）を跨いで継続稼働させ、標準設定の公開完了から 24 時間の自動更新を観測する。Worker ログでエラー（`scheduled_publication_failed`・`publisher_rpc_failed`・`gc_failed`）の有無と、実配信元からの応答傾向（304 または 200 時の差分なし判定）を記録し、期間中に実 RSS 更新があればその反映も記録する。完了条件：標準復帰後 24 時間の稼働期間とログ観測結果、実 RSS 更新の有無が記録されていること。
- [x] 3.2 検証終了前に `node benchmark/check-usage.js` で終了時利用量を採取し、開始前との差分および観測 PV・更新回数に基づく [benchmark/usage-estimation.js](../../../../benchmark/usage-estimation.js) の試算値を比較する。実測値、アカウント他用途との合算前提、未取得項目（SQLite 課金行数・DO 実課金 GB-s 等）を区別して整理する。完了条件：開始前・終了時の利用量と試算比較表が記録されていること。

## 4. 撤去とドキュメント反映

- [x] 4.1 [README.md](../../../../README.md#自動更新を停止する) および [サイトを撤去する](../../../../README.md#サイトを撤去する) の手順どおりに Cron 停止、独自ドメイン解除、専用 DNS レコード削除、Worker 削除（DO 名前空間消滅確認）、R2 全オブジェクト・専用バケット削除、一時クローン・一時トークン削除を実施する。完了条件：Cloudflare の Worker・DO・独自ドメイン・DNS・R2 一覧で今回の検証用リソースがすべて 0 件であることが確認されていること。
- [x] 4.2 検証結果・実測と試算の比較・実配信元（Anchor）特有の挙動・手順改善点・残存制約を `docs/step8-results.md` にまとめ、発見した手順の不足や分かりにくい箇所を [README.md](../../../../README.md) へ反映し、[docs/roadmap.md](../../../../docs/roadmap.md)（および必要に応じ関連 ADR・[docs/usage-estimation.md](../../../../docs/usage-estimation.md)）を更新する。完了条件：`docs/step8-results.md` が作成され、`README.md` と `docs/roadmap.md` が更新されていること。
- [x] 4.3 `npm test`、`npm run test:workers`、`openspec validate --all --strict` を実行し、公開差分に検証用ホスト名・アカウント ID・トークン・端末固有パスが含まれないことを確認する。完了条件：全テスト・検証コマンドが成功し、機微情報の混入がないこと。

## Workflow follow-up

- Step 8 の完了後、本変更をアーカイブしてコミットし、Step 9（v1.0 リリース判断）へ進む。
