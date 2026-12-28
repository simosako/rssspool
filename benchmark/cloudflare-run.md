# Cloudflare Free 検証

## 事前確認

- 対象プランは利用者から Free と申告された。2026-12-28 の権限追加後、アカウントの契約一覧では R2 Paid と Teams Free Base が返った。R2 の契約は従量課金であり、無料枠を超えた場合の課金可能性がある。Workers のプランはこの一覧では確認できていない。
- 利用者の確認では Worker 3、Pages 2、DO 1、DO リクエスト約 900。DO リクエストの集計期間は未確認。
- 2026-12-27 時点の利用者提示画面では、R2 は 12 月 23 日〜1 月 23 日のクラス A 約 2,600、クラス B 約 6,250、ストレージ 3 GB。`cf r2 buckets metrics list` では Standard の保存済みデータは約 3.0 GB、Infrequent Access は 0 と確認した。容量時点値と GB-month は異なる。
- 以前記録した `events.workersInvocations` の `SUM(sampleInterval)` 約 1,145 は、SQL API が集計時にサンプリング重みを自動適用することを考慮していなかったため撤回する。課金上のリクエスト数や残枠として使用しない。
- [R2 料金表](https://developers.cloudflare.com/r2/pricing/)では Standard の無料枠は月 10 GB-month、クラス A 100 万回、クラス B 1,000 万回。[Workers の制限](https://developers.cloudflare.com/workers/platform/limits/)では Free は 1 日 100,000 リクエスト。対象プラン上の実測結果ではない。
- 2026-12-28 の契約一覧は `r2_paid` と `teams_free` の 2 件で、Workers Paid の契約は含まれなかった。利用者の Free 申告と一致するが、Workers プランを直接返す API での確認ではない。Cloudflare の料金資料では Workers Free が既定である。
- 同日の事前確認では、既存 Worker 3 件それぞれの schedules API を読み、Cron 設定は合計 0 件だった。これは確認時点の値であり、後からの変更を排除しない。専用 Worker の追加試験は Cron 設定なしで実行した。
- [DO の料金表](https://developers.cloudflare.com/durable-objects/platform/pricing/)では Free の DO リクエストは 10 万/日、SQLite は読み取り 500 万行/日、書き込み 10 万行/日、保存 5 GB。DO と Worker の枠は区別し、DO の現在の SQLite 消費量と正確な残枠は未取得とする。
- 2026-12-28 10:45 UTC の R2 メトリクスは Standard の公開済みデータ約 3.0 GB、Infrequent Access 0。分析 API の当日 Worker 86 件、DO 1 件は適応サンプリングと反映遅延を伴う値で、課金値ではない。DO の分析値は今回のライブテールで観測した RPC 件数より少なく、残枠の正確なカウンターとはみなせない。

## 検証専用リソース

以下を検証用に新規作成し、既存の Worker やバケットは再利用しなかった。作成前に同名リソースがないことを確認した。

| 種別 | 名前 | 状態 |
|---|---|---|
| Worker と SQLite 付き DO | `rssspool-feasibility-20261227-4ab7` | 削除済み、一覧に残存なし |
| R2 Standard バケット | `rssspool-feasibility-20261227-4ab7` | 削除済み、一覧に残存なし |
| Cron | 毎分、検証完了後に停止 | 空配列をデプロイし API で設定なしを確認、Worker も削除済み |
| R2 カスタムドメイン | なし | 未作成 |

Worker は秘密値が未設定なら 503、認証失敗なら 401 を返し、認証済みの応答にも `no-store` を付ける。秘密値は Cloudflare の Secret と、ローカルの非公開一時ファイルにのみ置き、リポジトリ、URL、ログには書かない。バケットの直接公開は有効化しない。この構成は Worker 経由での試験に限り、R2 カスタムドメインでのキャッシュ比較を代替しない。

2026-12-27 に検証用 Worker と R2 Standard バケットの作成に成功した。秘密値の設定前後に未認証アクセスは 503 / 401 を返し、R2 の管理ドメインは無効と確認した。Worker の参照一覧では、他の Worker やドメインからの参照はなかった。

## 後始末

Cron と Alarm を停止し、対象 Worker が検証専用であり他の Worker から参照されていないことを確認する。対象バケットの全キーを `cf r2 objects list --bucket-name rssspool-feasibility-20261227-4ab7` で列挙し、確認したキーだけを `cf r2 objects bulk-delete` で削除する。バケットが空であることを再確認して `cf r2 buckets delete`、Worker を `cf workers delete` で削除し、一覧で残存がないことを確認する。削除の前には各コマンドの dry-run を確認し、他のリソースを対象にしない。

## 未確認

Workers の正確な日次残枠、他の Cron を含む残枠、直接配信とキャッシュの挙動は未確認。製品別の分析値と R2 の請求使用量は後述の API から取得できるが、反映遅延や分析値と課金値の違いに注意する。専用 Worker・DO・R2 の作成、Cron 設定と対象リソースの削除は実行できた。

## Access と DNS の権限確認

2026-12-27 UTC に以下を確認した。読み取りの成功は書き込み権限の証明ではなく、`cf --dry-run` は API リクエストを送らないため、権限やサービス側の入力検証も証明しない。

| 操作 | 結果 |
|---|---|
| アカウントの Access アプリとサービス・トークンの一覧 | 成功 |
| 未使用ホスト名への検証専用 Access アプリの作成・削除 | 成功。削除後、検証専用アプリの残存 0 件 |
| 短命のサービス・トークン作成 | アカウント単位は 403（コード 1010）、2 ゾーン単位も 403。作成された検証用トークンは 0 件 |
| DNS レコードの読み取り | 1 ゾーンは成功、別の 1 ゾーンは 403 |
| 前者の未使用ホスト名に検証用 TXT を作成 | 403。作成後の再読取で対象レコード 0 件 |
| Access アプリ・サービス・トークン・Service Auth ポリシー・DNS・無効の R2 カスタムドメインの作成 dry-run | リクエスト形式を確認。実際の権限確認ではない |
| アカウント所有 API トークンのポリシー詳細 | 403。個々の権限の全一覧は未取得 |

検証用 Access アプリは既存 DNS レコードとワイルドカードがない名前で一時作成し、削除した。TXT は秘密情報を含まない値で試し、403 で作成されなかった。既存アプリや DNS レコードは変更していない。R2 バケット、カスタムドメイン、サービス・トークンも新規作成していない。

2026-12-28 に権限追加後、利用者が許可したゾーンで再確認した。アカウント単位の短命サービス・トークンと、一意なホスト名の TXT レコードはいずれも実際に作成・削除できた。削除後の一覧で検証用トークンと対象 TXT の残存がないことを確認した。既存リソースは変更していない。

非公開の直接配信を再開する場合は、[R2 の Access 保護手順](https://developers.cloudflare.com/r2/tutorials/cloudflare-access/)に従い、まず限定ポリシーを持つ Access アプリを作る。サービス認証には [Access: Service Tokens Write](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) が必要で、取得したトークン ID を Service Auth ポリシーに指定する。保護を検証してから専用バケットのカスタムドメインを接続する。Service Auth ポリシーと R2 カスタムドメインの実際の作成権限、および保護と配信は未検証である。

### 直接配信比較の準備

以下は公式資料に基づく実施計画であり、実測結果ではない。

1. 実行直前に Workers、DO、R2 の利用量と共有残枠を確認する。使用量 API と製品別分析 API を使用し、取得時刻、集計期間、遅延と推定の有無を記録する。判定に必要な情報を取得できない場合は実機試験を保留する。
2. 既存の DNS や Access アプリと重複しない専用ホスト名を使用する。サービス・トークンに限定した Access アプリを先に設定し、未認証アクセスが拒否されることを確認する。`r2.dev` は無効のままにする。
3. 検証用の合成データのみを専用バケットに置き、Access が有効な状態でカスタムドメインを接続する。初回と繰り返しの同一 URL について HTTP ステータス、`CF-Cache-Status`、内容を記録する。`HIT` が観測されなければキャッシュ成功とは扱わない。
4. 配信経路ごとの版切り替え、旧 HTML と CSS、存在しない URL、上書きや追加後の挙動を記録する。R2 の直接配信は単一の公開版ポインターを解決すると仮定しない。Worker 実行数は取得できる呼び出し単位を明記し、測定不能なら未取得とする。
5. 接続解除後も保護を維持し、試験した URL に限定してキャッシュを削除する。削除 API の成功だけでキャッシュ除去を確認済みとしない。除去を確認できるまで Access ポリシーを削除・緩和しない。Cache Purge 権限や除去確認ができなければその時点で停止する。既存サイト全体のキャッシュは削除しない。

[R2 の整合性](https://developers.cloudflare.com/r2/reference/consistency/)によると、カスタムドメインのキャッシュは削除済み・上書き済みオブジェクトや 404 を保持し得る。[R2 公開バケットのアクセス制御](https://developers.cloudflare.com/r2/buckets/public-buckets/#access-control)では、Access ポリシー削除後にキャッシュされた応答が読まれる可能性も説明されている。

請求 API の読み取りには [Account の Billing Read](https://developers.cloudflare.com/billing/understand/billing-permissions/) が必要。権限追加後は請求履歴と契約一覧を取得できたが、使用量 API `get-account-usage-v2` は引き続き 403（コード 1171、`billable-usage.api.resource.insufficient_permissions`）だった。この API は Alpha・Restricted と表示されており、拒否された理由は特定できていない。

同日、別の `cf billing usage get-v1` と `cf billing usage get-info-v1` は成功した。V1 は Alpha と表示される。現在の請求期間の開始、終了済み日ごとの使用量と集計済みの最終日を確認できるが、当日の未反映分がゼロとは限らない。2026-12-28 10:07 UTC 頃の取得では、12 月 23 日開始の期間で 12 月 28 日 00:00 UTC までに反映された R2 Standard の合計はクラス A 15,014 回、クラス B 16,511 回、保存容量 0.369 GB-month だった。

同時に GraphQL Analytics API の `workersInvocationsAdaptive`、`durableObjectsInvocationsAdaptiveGroups`、`r2OperationsAdaptiveGroups` の読み取りも成功した。Workers と DO は当日 00:00 UTC から取得でき、R2 は課金期間の操作種別ごとに取得できる。分析値にはサンプリングや反映遅延の可能性があり、請求 API の確定値やリアルタイムの正確な残枠とは区別する。R2 の現在容量 GB と期間全体の GB-month も区別する。両 API の取得結果、試験の最大操作数、余裕幅を合わせて確認し、最新のデータが欠ける場合にその影響を評価する。

追加試験の専用リソースは一意な `rssspool-direct-` 接頭辞を用いた。Worker とその DO、Cron なしの設定、Standard バケット、アクセス制限付きカスタムドメイン、サービス・トークン、Service Auth ポリシー、Access アプリと専用 DNS レコードである。Worker・DO・バケット・アプリ・ポリシー・トークン・DNS の各一覧で接頭辞に該当するものが 0 件であることを、最後の試験後に再確認した。

再実行時の停止・削除は対象名と専用バケットを確認し、Cron を設定した場合は `crons: []` をデプロイして設定 API で空を確認し、Alarm と未完了作業も停止・確認する。専用 Worker は参照がないことを確認して削除し、専用バケットのキーだけを列挙・削除する。保護を維持したまま試験対象 URL だけをパージし、少なくとも試験地点で削除済みオブジェクトの `404 MISS` を確認して再パージする。専用カスタムドメインと空のバケットを削除できた後に Access アプリ・ポリシー・トークンを削除し、専用 DNS を含む一覧で残存を確認する。対象ドメインの削除やパージ確認が失敗した場合は Access 保護を解除せず停止する。全ゾーンのパージや、既存リソースの変更はしない。

Cron 設定の反映には[最大 15 分](https://developers.cloudflare.com/workers/configuration/cron-triggers/)かかる場合がある。設定から `triggers` を省略しただけでは実際には削除されず、`crons: []` のデプロイ後、設定 API で `schedules: []` を確認した。削除後もしばらく旧設定の Cron イベントが届いたため、伝播中の可能性がある。Worker の完了済み作業は Cron の再実行で公開ポインターを再書き込みしない。

検証用 DO の 2 件の Alarm は未予約、未完了の作業は 0 と確認した。専用バケットの 12,592 オブジェクトをキー単位で削除して空を確認した後、専用 Worker とバケットを削除した。再取得した一覧では専用 Worker・DO 名前空間・バケットは残っておらず、既存の Worker 3 件、DO 名前空間 1 件、バケット 2 件が残っていた。ローカルの一時 Secret ファイルも削除した。削除時に Container アプリ一覧が権限不足 403 で確認できないという CLI の警告が出たが、今回の構成には Container アプリを作成・設定していない。

## 実環境での実行記録

専用 Worker とバケットを用意し、Secret と保護を確認後、`BENCHMARK_TOKEN_FILE` にローカルの Secret ファイルを指定して以下のランナーを実行した。`<WORKER_URL>` は専用 Worker の HTTPS URL である。

```sh
node benchmark/run-publication.js 100 <WORKER_URL> --remote
node benchmark/run-publication.js 1000 <WORKER_URL> --remote
node benchmark/run-publication.js 5000 <WORKER_URL> --remote
node benchmark/run-one-shot.js 100 <WORKER_URL>
node benchmark/run-one-shot.js 1000 <WORKER_URL>
node benchmark/run-one-shot.js 5000 <WORKER_URL>
node benchmark/run-update.js <WORKER_URL> --remote
node benchmark/run-recovery.js <WORKER_URL> --remote
```

Secret はコマンド引数に含めない。結果は [`results/`](results/) と[結果表](../docs/step0-results.md)を参照。一括 1,000 / 5,000 件は失敗が期待される再現試験であり、途中成果物を作る。実行前には専用バケットの残量と削除手順を再確認する。実行後は検証専用リソースを片付ける。

2026-12-27 の Workers Logs のライブ観測で、Worker の `scheduled` と DO の `jsrpc`、別試験で DO の `alarm` がそれぞれ成功した。Alarm の 5 秒間隔は試験専用である。認証付き Worker 経由ではトップを 2 回取得して各 200、存在しないページは 404 で、いずれも `Cache-Control: no-store`。この時点では CDN と R2 直接配信を検証していない。

## 使用量確認と直接配信の追加検証

`CLOUDFLARE_API_TOKEN` を設定して `node benchmark/check-usage.js` を実行すると、`cf` の認証、R2 契約期間、請求使用量 V1 と GraphQL 分析値を取得する。複数アカウントが見える場合は `CLOUDFLARE_ACCOUNT_ID` で明示する。トークンとアカウント ID は出力しない。請求明細が当該期間にない場合や API エラー時は失敗し、欠落した指標をゼロとみなさない。出力値は自動的な残枠の保証や実行許可ではない。

2026-12-28 に専用の Access サービス・トークン、Service Auth ポリシー、アプリ、Standard バケットと独自ホスト名を作成した。アプリを先に設定し、`r2.dev` 無効を確認後にカスタムドメインを有効化した。接続直後は DNS 解決に失敗し、その後の認証付き通信も一時的に Cloudflare 1014 となった。ドメイン所有権と証明書が pending と表示され、約 1 分後に認証付きで合成 HTML を取得できた。認証なしは 403 だったが、403 の応答のみではどの機構による拒否かを断定しない。検証クライアントの既定 User-Agent では別途 Cloudflare 1010 が出たため、アプリを識別する User-Agent を設定した。既存ゾーンのセキュリティ設定は変更していない。

[`results/cloudflare-direct-delivery.json`](results/cloudflare-direct-delivery.json) のとおり、CSS は 200 `MISS` の後 200 `HIT`、同一キーの上書き後も `HIT` で旧内容が返った。存在しない CSS は 404 `MISS` の後 404 `HIT`、HTML は 200 `DYNAMIC`、ルートと未作成のディレクトリは 404 `DYNAMIC` だった。削除と専用 URL のパージ後は CSS が 404 `MISS` になった。対象オブジェクトとパージ対象を限定し、その後専用ドメイン、バケット、アプリ、ポリシー、トークンを削除した。一覧でそれらと専用 DNS の残存がないことを確認した。

続いて同一の専用バケットと既存の `benchmark/recovery-worker.js` を使用して配信経路を比較した。[結果](results/cloudflare-route-comparison.json)では、中断した書き込みの再試行前に Worker は旧版を返し、公開後は新版と新版 CSS を返した。Worker は同一ページの再取得も `no-store` で、存在しない URL は 404。直接配信では版別の旧・新 HTML と CSS を取得でき、各 CSS は `MISS` → `HIT`、切り替え後も旧版 CSS は `HIT` だった。直接の `current.json` は新版を示したが、Worker の安定 URL は直接配信では 404 であり、R2 がポインターを解決して同じ URL を切り替えるわけではない。

その試行では Worker に 20 リクエストを送信し、ライブテールで通常 Worker の HTTP イベントを 20 件、DO RPC イベントを 11 件観測した。直接 R2 への要求も同じ試験中に行い、専用 Worker の HTTP イベントはこれら 20 件だった。ライブテールは配信・サンプリングの制約があり、DO イベントの完全性や課金値を保証しない。Worker を削除後の GraphQL 集計は対象名で空だったため、空を実行 0 件と解釈しない。

別試行では直接配信に一時的な 403 / 500 が混在して比較に失敗した。別の試行では、パージ後の検証応答が 403 だったにもかかわらず削除処理が保護を解除し、パージを `MISS` で検証できなかった。対象は一意な専用ホストの合成データのみで、対象 URL のパージ要求は受理され、DNS・ドメインとバケットは削除済みである。後の試行では `404 MISS` を確認してから再度パージし、保護を解除した。この一連の比較は 1 クライアント・1 地点の小規模な故障注入であり、一般的なキャッシュ伝播や統合された製品版同期を保証しない。

### 経路比較の再現手順

この比較は複数の API 操作を組み合わせた手動手順であり、ワンコマンドのランナーは用意していない。許可されたゾーンの未使用ホスト名と、他用途と共有しないバケット・Worker を毎回用意する。操作と結果は本番データでなく合成データに限る。

1. `benchmark/wrangler.remote.jsonc` を基に専用 Worker とバケットの設定を用意し、Cron を空にしてデプロイする。`BENCHMARK_TOKEN` は Worker Secret に設定する。`benchmark/remote-worker.js` の認証設定前にアクセスが拒否されることを確認する。
2. `cf zero-trust access service-tokens create` で短命のトークンを作り、その ID のみを許す `non_identity` ポリシーと専用ホストの Access アプリを作る。トークンの秘密値は非公開の一時ファイルに保管する。`r2.dev` が無効な専用バケットにのみカスタムドメインを接続する。匿名で合成 HTML を取得できず、有効なサービス・トークンでは取得できることを確かめる。証明書と所有権の反映には時間がかかり、準備中の応答を試験結果と混同しない。
3. 一意な `run` を指定し、Worker の `POST /start?run=<run>&version=old`、`POST /step?run=<run>` を 4 回、`POST /publish?run=<run>` の順に実行する。各 Worker リクエストには認証ヘッダーを付け、Secret を URL やコマンド引数に書かない。旧版のページは `/site/<run>/`、CSS は `/site/<run>/v/old/style.css` にある。
4. `POST /start?run=<run>&version=new` の後、`POST /step?run=<run>&fail=after-write` で中断を注入する。旧ページを確認してから通常の `step` を 4 回実行して再試行し、`publish` 後に新ページと `/site/<run>/v/new/style.css` を確認する。各操作の結果と `Cache-Control` を記録する。
5. 同じバケットを Access 経由で直接読み、`/<run>/versions/old/index.html`、`/<run>/versions/old/style.css`、`/<run>/versions/new/index.html`、`/<run>/versions/new/style.css`、`/<run>/current.json` を確認する。各 CSS は同一 URL を繰り返し、`CF-Cache-Status` と旧・新の内容を記録する。Worker の `/site/<run>/` と同じパスを直接取得した場合、欠落 URL、ルートもそれぞれ比較する。別の合成 CSS を同一キーで上書きしてキャッシュが旧内容を返すかも記録する。
6. Worker のライブテールを試験前から有効にし、通常 Worker の HTTP イベントと DO RPC を分けて数える。送信リクエスト数、ライブイベント数、課金値を混同しない。最後に前述の専用リソース停止・削除手順を実行する。
