# 運用・トラブルシューティング・撤去ガイド

[English (Original)](operations.md)

このガイドでは、CLI コマンド一覧、通常運用、障害対応、秘密情報の保護、非対話 API トークン運用、一時停止、手動撤去手順を説明します。

## CLI コマンド一覧

`rssspool --help` および各サブコマンドの `--help`（英語・日本語）と照合済みです。

| コマンド | 用途 |
| --- | --- |
| `rssspool init <directory> [--rss <url>]` | ローカル確認と Cloudflare 公開スクリプトを含む独立した番組サイトプロジェクトを作成 |
| `rssspool preview [--rss <url>]` | `rssspool.json`、`custom.css`、`rssspool.feed.json` を使って `dist/` に静的サイトを生成（`--rss` で一時上書き） |
| `rssspool doctor [--domain <hostname>]` | ローカル設定、ローカル `cf` CLI、Cloudflare 認証、ゾーン、R2、既存リソース衝突を読み取り専用で診断（ログインは開始しない） |
| `rssspool deploy [--domain <hostname>] [--yes] [--dry-run] [--rotate-publish-token]` | プロジェクト内の `cf` CLI を使ってビルドし、Cloudflare へ公開 |
| `rssspool sync [--domain <hostname>]` | 再デプロイせずに、公開済みサイトへ認証付きの手動更新を要求 |

共通オプション:

- `--lang <en|ja>` — CLI 操作言語を指定（`RSSSPOOL_LANG` と OS ロケールより優先。サブコマンド前後および `--lang=ja` 形式に対応）。
- `-h`、`--help` — ヘルプを表示（`rssspool help <command>` も可）。
- `-v`、`--version` — パッケージのバージョンを表示。

初期化済みの番組プロジェクト内では npm スクリプト経由で実行します（例: `npm run preview`、`npm run doctor -- --domain podcast.example.com`、`npm run deploy -- --domain podcast.example.com`、`npm run sync`）。

## 通常運用

### 15 分間隔の自動 RSS 確認

公開済みの Worker には `*/15 * * * *`（15 分間隔）の Cron トリガーが登録されます。実行ごとに SQLite 付き Durable Object `Publisher` が次を行います。

1. 条件付きヘッダー（`If-None-Match` / `If-Modified-Since`）が使える場合は付与して RSS を確認します。
2. 同じ設定 `rssUrl` に対して `channel/lastBuildDate` による巻き戻り防止を行います。タイムゾーン付きで取得時刻の 15 分先までの有効な `lastBuildDate` が保存済み基準より古い応答は取り込みません（未反映の設定・CSS 変更や公開失敗の再試行は継続）。欠落・不正・15 分超の未来・同時刻の応答は通常どおり内容を比較します。`rssUrl` を変更すると基準はリセットされます。
3. 新着・修正と保存済みの過去回を統合し、描画入力指紋が変わったファイルだけを生成・保存（Alarm で最大 20 件ずつ分割保存）して `manifest.json` と `current` を切り替えます。その後、公開中・直前版・作業中版で参照されていない所有済み R2 キーを 1 Cron あたり最大 500 キーずつ自動削除します。

### 過去回の保持（Cloudflare 版とローカル生成の差）

- **Cloudflare 版:** RSS から外れた回も Durable Object の SQLite に保持され、既存 URL のまま閲覧できます。ただし、初回同期より**前**に RSS から外れた回は復元できません。`<guid>` がない回は音源 URL が変わると別 URL になります。
- **ローカル `npm run preview`:** 履歴データベースを持たず、`dist/` を現在の RSS のみで置き換えます。`channel/lastBuildDate` による巻き戻り防止も適用されません。各回の URL は現在の命名規則から新たに割り当てられるため、履歴がある場合は Cloudflare の公開 URL と異なることがあります。`.rssspool/episodes.csv`（題名・公開日・非公開キー・パス）は URL 確認用のローカル専用ファイルです（[既存サイトからの移行](migration_ja.md)参照）。
- v1.0 では音声ファイルとカバー画像は常に配信元サーバーから読み込みます。

### 各回 URL と訂正

各回の URL は `episodeUrlPattern` に従います（[設定ガイド](configuration_ja.md#episodeurlpattern)参照）。既定では番号を優先し（`/ep8.html`、`/s2-ep8.html`）、番号がない回は短縮 ID に代替します。割当は SQLite に保存され、同期や再起動をまたいで維持されます。番号の訂正（および命名規則が使う値の訂正）を行うと対象回は改名され、全 HTML が再生成されます。旧 URL は `redirects.txt` に明記しない限り消失します。規則の変更は、RSS 掲載外の回も保存済み履歴で改名します。改名中の公開失敗では前の公開版が配信され続け、再試行は重複なく再開します。

### 旧 URL の転送

`redirects.txt` は旧パスから新パスへの転送を `GET`/`HEAD` の HTTP 301（クエリ保持）で実現します。書式は[設定ガイド](configuration_ja.md#redirectstxt-省略可)、手順は[既存サイトからの移行](migration_ja.md)を参照してください。不正な転送設定があると公開は失敗し、前の公開版が使われ続けます。構造化ログには失敗した項目（`redirects.txt`）が記録されます。

### 設定・CSS の変更

`rssspool.json` または `custom.css` を編集し、必要に応じて `npm run preview` で確認後、再デプロイします。

```sh
npm run deploy
```

変更内容は Worker にバンドルされ、RSS が未変更（HTTP 304）でも反映されます。`deploy` は公開要求の前に認証付き `GET /publish` と `x-rssspool-build-id` でエッジ Worker と `Publisher` Durable Object の両方が新しいビルドになったことを照合し、伝播中の旧版への誤公開を防ぎます。

### 手動同期

再デプロイせずに即時更新を要求します。

```sh
npm run sync
```

プロジェクト外の信頼記録がない環境（CI など）で `RSSSPOOL_PUBLISH_TOKEN` を使う場合は、`--domain <hostname>` の明示が必須です。

```sh
npm run sync -- --domain podcast.example.com
```

### RssSpool 本体の更新

> **公開前の注意:** npm からの更新コマンドは v1.0.0 の npm レジストリ公開後に利用できます。

公開後は、`rssspool.feed.json`、`rssspool.json`、`custom.css`、`.rssspool-state/deploy.json` を残したまま番組プロジェクト内で更新します。

```sh
npm install rssspool@<新しいバージョン>
npm run preview
npm run deploy
```

破壊的変更や依存関係の注意事項がないか、事前に [CHANGELOG](../CHANGELOG_ja.md) を確認してください。

### HTTP 200 と HTTP 202 の区別

`deploy` または `sync` で公開要求（`POST /publish`）を送った際の応答です。

- **HTTP 200（公開完了）:** 1 回の要求で公開が完了しました。`https://<ドメイン>/` を確認してください。
- **HTTP 202（公開処理を受付・継続中）:** 分割公開（目安として変更ファイルが 20 件超）が Durable Object Alarm で進行中です。表示された**照合用 ID**を控え、Cloudflare Worker ログで同じ `version` のイベントを確認します。
  - `publication_accepted` — 分割進捗（`stage`、`position`、`total`）
  - `publication_completed` — 公開完了・切り替え済み
  - `publication_restarted` — 公開処理のやり直し（`previous`、`reason`）
  - `publication_failed` — 停止（`stage`）。直前の公開版は維持
  - `publication_retry` — R2 一時エラー `10001` の再試行（`stage`、`retries`）

初回公開の完了前は HTTP 404 になります。2 回目以降の更新中は直前の公開版が表示され続けます。

### 緊急でエピソードを非公開にする手順

1. 対象回の非公開キー（`id:`＋小文字16進数32桁）を控えます。最容易な方法は `npm run preview` で生成される `.rssspool/episodes.csv` の `hiddenKey` 列です。従来形式の `episodes/<小文字16進数32桁>.html`（現在の URL のパス）も指定できます。
2. `rssspool.json` の `hiddenEpisodes` にそのキーを追加します。
3. `npm run deploy` を実行します（HTTP 202 の場合は `publication_completed` まで待機）。
4. 対象 URL が **HTTP 404** を返すこと、および `index.html`・`page-N.html` から消えたことを確認します。非公開化により転送元からも除外されるため、旧リンクは転送先を開示せず 404 になります。

非公開指定の限界:

- Durable Object の SQLite に保存されたメタデータは削除されません。
- 配信元サーバー上の音声・画像は削除・停止されません。
- 外部キャッシュ、Podcast アプリ、SNS 共有プレビューのキャッシュは削除されません。
- R2 上では直前版の保護が外れるまで旧 HTML が残り、その後 Cron の旧版整理（最大 500 キー/回）で削除されます。R2 バケットは必ず非公開のまま運用してください。

## 障害対応

Cloudflare ダッシュボードの Worker ログで `scheduled_publication_failed`、`publisher_rpc_failed`、`invalid_site_settings`、`publication_failed`、`publication_retry`、`gc_failed`、`gc_completed` を検索します。

| 症状 | 主な原因 | 確認先と復旧方法 |
| --- | --- | --- |
| 未認証・認証切れ | OAuth プロファイルまたは `CLOUDFLARE_API_TOKEN` の不足・期限切れ | 対話端末で `npm run deploy` を実行して `cf auth login` するか、`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` を更新します（`doctor` はログインを開始しません）。 |
| 権限不足（403 / forbidden） | アカウントまたはゾーン権限の不足 | OAuth で再認証するか、下記の API トークン権限目安を確認します。 |
| 対象衝突（`worker_conflict`、`dns_conflict`、`r2_conflict`、`do_conflict`、信頼記録不一致） | 既存 Worker・独自ドメイン・DNS・R2（`creation_date` 不一致や公開設定有効）・非 SQLite DO・`.rssspool-state/deploy.json` の改変 | ダッシュボードで既存リソースを確認します。RssSpool は未検証の既存リソースを上書き・引き継ぎません。未使用サブドメインを選ぶ、R2 の `r2.dev`/独自ドメインを無効化する、初回中断の残骸を手動削除するなどで解消します。 |
| DNS エラー・Cloudflare 1104・TLS タイムアウト | 初回デプロイ直後の伝播待ち | 数分待ってダッシュボードの独自ドメイン状態を確認し、`npm run sync` を再実行します。 |
| 新版反映待ちタイムアウト / HTTP 412 | 新 Worker または `Publisher` DO の反映が完了していない | しばらく待ってから `npm run sync` を実行します。旧版に対する公開は実行されていません。 |
| `/publish` が HTTP 401 / 403 / 503 | デプロイ直後の秘密・Worker 伝播待ち、または `PUBLISH_TOKEN` 不一致・未登録 | デプロイ直後なら少し待って `npm run sync` を再試行します。解消しない場合は `RSSSPOOL_PUBLISH_TOKEN` や秘密保存先を確認してから、`npm run deploy -- --rotate-publish-token` で再発行します。 |
| HTTP 409 | 別の公開処理が進行中 | 現在の処理が終わるのを待ち、ログを確認してから `npm run sync` を実行します。 |
| HTTP 422 | `rssspool.json` の設定不正 | ログの `invalid_site_settings`（`field`）を確認し、`rssspool.json` を修正 → `npm run preview` → `npm run deploy`。前回の公開版は維持されています。 |
| HTTP 502 / RSS 取得失敗 | RSS 到達不可・XML 不正・実行上限・DO/R2 紐付け異常 | `npm run preview` で RSS を試し、ログの `publisher_rpc_failed` / `publication_failed`（`stage`）と利用量を確認します。502 だけでは RSS 失敗とは断定できません。 |
| 途中で停止（`stage`: `migrate`、`sync`、`lists`、`css`、`episodes`、`manifest`、`alarm`、`switch`） | バッチ処理中の中断や一時エラー | 原因を解消し、次の 15 分 Cron を待つか `npm run sync` を 1 回実行します。保存済みの括り（最大 20 件）から再開します。 |
| `Exceeded allowed rows written in Durable Objects free tier.` | アカウント全体の DO SQLite 日次書き込み枠超過（00:00 UTC リセット） | 繰り返し再試行せず、日次リセット後の次回 Cron で自動復旧するか確認します。 |
| R2 内部エラー `10001` | R2 書き込みの一時エラー | 失敗した書き込みだけを 200 ms・500 ms・1,000 ms 待って自動再試行します（最大 3 回再試行＝計 4 回、`publication_retry` に記録）。上限到達で `publication_failed` になった場合は次回 Cron または `npm run sync` を実行します。 |
| 公開済みページが突然 404 | `hiddenEpisodes` 追加・ページ分割変更・R2 キー欠損 | まず設定を確認します。`npm run sync` は欠損した R2 オブジェクトを自動修復しません。誤削除時は更新を止め、バックアップから同じキーを復元します。 |
| ログに `gc_failed` | 旧版整理で `current` 確認または削除に失敗 | 公開成功は取り消されず、次回成功時の Cron で再試行します。ログと R2 状態を確認します。 |

### 再試行と `PUBLISH_TOKEN` 再発行の使い分け

- TLS/DNS 遅延、反映待ち、HTTP 409、HTTP 502、R2 `10001`、デプロイ直後の一時的な HTTP 401/503 は、まず **`npm run sync` で再試行**してください。
- **`npm run deploy -- --rotate-publish-token` による再発行**は、トークン漏えいの疑い、ローカル秘密の紛失、反映完了後も認証エラーが解消しない場合だけに使用します。Worker のアップロードに失敗した場合は以前のトークンを保持します。アップロード後に `deploy_triggers` で失敗した場合は新しいトークンが保存済みです。原因を解消し、再発行せずに `npm run deploy` を実行してください。

## ローカル状態・秘密情報の保護と端末移行

- **`.rssspool-state/deploy.json`:** 秘密ではないリソース識別子（`projectId`、`accountId`、`zoneId`、`hostname`、`workerName`、`bucketName`、`workerId`、`r2CreationDate`、`customDomainId`、`buildId`、`stage`）を記録します。公開リポジトリに置かずバックアップしてください。紛失すると既存リソースの所有権を証明できなくなります。
- **プロジェクト外の利用者専用秘密保存先:**
  - 既定: `${XDG_STATE_HOME:-${XDG_CONFIG_HOME:-~/.config}}/rssspool/secrets/`（`RSSSPOOL_SECRET_DIR` で変更可能）。
  - `<projectId>.json`（`PUBLISH_TOKEN`）と `targets/<projectId>.json`（信頼対象記録）をディレクトリ権限 `0700`・ファイル権限 `0600` で保存します。
- **`RSSSPOOL_PUBLISH_TOKEN`:** CI 等の非対話実行用の環境変数です。空白なしの 16 文字以上かつ `CLOUDFLARE_API_TOKEN` とは別の値が必要で、ディスクには保存されません。
- **端末変更・紛失時の制約:** `rssspool.feed.json`、`rssspool.json`、`custom.css`、`.rssspool-state/deploy.json`、および秘密・信頼記録ファイルを安全な場所にバックアップしてください。完全な `deploy.json` がない場合、RssSpool は既存クラウド資源を自動引き継ぎしません。`deploy.json` が残り秘密ファイルだけ紛失した場合は、`--domain` 付きで `RSSSPOOL_PUBLISH_TOKEN` を渡すか、所有権確認後に再発行してください。

## 非対話・CI 実行（API トークン）

自動化やヘッドレス環境では、秘密管理ツールから `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を渡し、`--domain` と `--yes` を指定します。

```sh
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
  npm run deploy -- --domain podcast.example.com --yes
```

API トークン権限の目安（対象アカウント・対象ゾーンのみ）:

- **アカウント:** `Workers Scripts: Edit`、`Workers R2 Storage: Edit`（`doctor` のみなら `Read`）、`Account Settings: Read`
- **対象ゾーン:** `Zone: Read`、`DNS: Read`、`Workers Routes: Edit`

**未検証の範囲:** 上記は呼び出し内容に基づく目安です。厳密な最小権限の組み合わせ、実デスクトップでの OAuth ブラウザログイン、Linux 以外の OS（macOS / Windows）での通し検証は未完了です。

## 一時停止と手動撤去

RssSpool v1.0 には自動一時停止コマンドや自動撤去コマンドは**ありません**。

### 自動更新を一時停止する（サイトは公開継続）

1. Cloudflare ダッシュボードで対象 Worker（`.rssspool-state/deploy.json` の `workerName`）→ **Settings** → **Triggers** を開き、`*/15 * * * *` の Cron トリガーを削除します。
2. 進行中の Alarm があれば完了するまで待ちます（Cron 削除だけでは予約済み Alarm は止まりません）。
3. サイトの閲覧と手動 `npm run sync` は引き続き利用できます。
4. 再開するときは `*/15 * * * *` を戻すか、`npm run deploy` を実行します。

### 手動で完全撤去する

> **警告:** Durable Object を削除すると、RSS から外れた過去回を含む全エピソード履歴と同期状態を永久に失います。R2 バケットを空にすると公開中・旧版・作業中の全 HTML / CSS を失います。配信元の RSS と音源は削除されません。必要なデータは事前にバックアップしてください。

他の無関係なリソースに触れないよう、必ず `.rssspool-state/deploy.json` の `workerName`、`bucketName`、`hostname`、`projectId` を照合してください。

1. **Cron 削除・独自ドメイン解除:** ダッシュボードで Cron トリガーを削除し、Worker から独自ドメイン（`hostname`）を外します。専用の DNS レコードが残っている場合はそのレコードだけを削除します。
2. **Worker 削除:** Workers & Pages から `workerName` を削除し、紐付いていた `Publisher` Durable Object 名前空間も消えたことを確認します。
3. **R2 バケット空化・削除:** `bucketName` 内の全オブジェクト（`current` と全版プレフィックス）を削除してから、空のバケットを削除します。
4. **残存確認:** Workers、Durable Objects、Custom Domains、DNS レコード、R2 バケットに残りがないことを再確認します。
5. **ローカル情報・トークン整理:** 秘密保存先の `<projectId>.json` と `targets/<projectId>.json`、`.rssspool-state/` を削除し、このサイト専用に発行した API トークンがあれば失効させます。
