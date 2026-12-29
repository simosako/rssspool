# RssSpool

RssSpool は、Podcast の RSS URL から番組の静的サイトを生成し、新しいエピソードや説明文の変更を自動で反映するセルフホスト型のソフトウェアです。配信者自身の Cloudflare アカウントで運用することを想定しています。

**開発状況：ローカル生成、Cloudflare への公開、過去回の保存、外観の変更に対応しています。**

## 手元で試す

Node.js 24 と npm を使い、リポジトリのルートで実行します。例は Rebuild の公開 RSS です。

```sh
npm ci
npm run generate -- 'https://feeds.rebuild.fm/rebuildfm'
```

`dist/index.html` をブラウザで直接開き、一覧から各回を選んで再生できます。URL を自分の番組の公開 RSS 2.0 に置き換えてください。カバーと音源は配信元から読み込むため、閲覧時にもネット接続が必要です。

再生成すると `dist/` 全体が現在の RSS の内容に置き換わります。手作業で編集したファイルは置かないでください。取得・解析に失敗した場合は前回の出力が残ります。ローカル生成では過去回を保存しません。

このコマンドは開発用です。Cloudflare への公開には `dist/` は不要です。

## 番組名と外観を変更する

リポジトリのルートにある `rssspool.json` を編集します。どちらの項目も省略できます。

```json
{
  "title": "夜のラジオ",
  "accentColor": "#245abc"
}
```

`title` はサイトに表示する番組名です。省略すると RSS の番組名を使います。`accentColor` は「PODCAST」ラベルと、一覧・各回のリンクにマウスを重ねたときの色です。`#` に続けて十六進数を 6 桁指定します。

さらに調整する場合は `custom.css` を編集します。次の例ではラベルだけ色を変えます。

```css
small { color: #82349b; }
```

追加 CSS は標準 CSS と指定色の後に公開されます。外部への通信が発生することもあるため、信頼できる CSS だけを使い、秘密情報を含めないでください。`npm run generate` に RSS URL を渡して再生成し、`dist/index.html` と各回で見やすさを確認してください。

## Cloudflare で公開する

初回の同期から番組と各回の情報を Durable Object の SQLite に保存します。以前のバージョンの HTML だけに残る回は取り込めません。**RSS から意図的に削除した回も一覧と既存 URL で公開し続けます。** 個別の非公開設定はありません。GUID がない回は音源 URL が変わると別の回になります。別番組には新しい Worker とバケットを用意してください。

### 導入の準備

Linux の Bash、Git、Node.js 24、npm、curl、[Cloudflare CLI（cf）](https://developers.cloudflare.com/cf/get-started/) を使います。公開権限のある番組の公開 RSS 2.0 と、Cloudflare で管理している未使用のサブドメインを用意します。R2 を有効にし、アカウント全体の使用量と料金を確認してください。

対象アカウントで Worker の作成・更新・削除、Secrets・Cron・Durable Objects の管理、R2 バケットとオブジェクトの読み書き・削除、ログ閲覧ができることを確認します。対象ゾーンの読み取り、Workers Routes の書き込み、撤去時に残った DNS レコードの編集も必要です。これは作業内容の一覧で、最小権限の組み合わせは未検証です。

```bash
git clone https://github.com/simosako/rssspool.git
cd rssspool
npm ci
cf auth whoami
npx wrangler whoami
```

未認証なら `cf auth login` と `npx wrangler login` でそれぞれ認証し、両方の `whoami` で対象アカウントを照合します。API トークンを使う場合は秘密情報管理ツールから `CLOUDFLARE_API_TOKEN` と対象の `CLOUDFLARE_ACCOUNT_ID` を環境に渡します。秘密情報を設定ファイル、コマンド履歴、Git に残さないでください。

### 初回公開

ルートの `wrangler.jsonc` は技術検証用です。番組用のコマンドでは必ず `-c wrangler.site.local.jsonc` を指定してください。

1. `cp wrangler.site.jsonc wrangler.site.local.jsonc` で設定を複製します。コピー側の `name` は新しい Worker 名、`routes[0].pattern` はホスト名、`vars.RSS_URL` は公開 RSS の URL、`r2_buckets[0].bucket_name` は新しい専用バケット名にします。バケットは非公開のまま使います。
2. `npx wrangler deploy -c wrangler.site.local.jsonc --dry-run` で `PUBLISHER`、`SITE` のバケット名、`RSS_URL` を確認します。長い URL は表示が省略されるため、設定ファイルで全文を照合します。実際の権限や接続はデプロイ時に確認します。アカウント、Worker 名、ホスト名、バケット名を撤去用に控えます。
3. 以下の例のバケット名とホスト名を設定に合わせ、Bash で一行ずつ実行します。エラーが出たら中断し、同名の既存リソースは流用しないでください。公開用トークンは Cloudflare API トークンと別に生成します。生成した JSON はパスワード管理ツールなどに安全に保管してください。

```bash
cf r2 buckets create --name rssspool-site
secret_dir=$(mktemp -d)
node -e 'console.log(JSON.stringify({PUBLISH_TOKEN:crypto.randomUUID()}))' > "$secret_dir/token.json"
npx wrangler deploy -c wrangler.site.local.jsonc --secrets-file "$secret_dir/token.json"
```

デプロイ後は初回から15分ごとに RSS を確認します。既存環境では `wrangler.site.local.jsonc` にもテンプレートの `triggers` を追加してください。設定変更の反映には時間がかかる場合があります。

すぐに公開するには次のコマンドを使います。保留中の作業があれば1回分進めます。なければ RSS が未変更でも再生成します。別のシェルでは `secret_dir` に保管した `token.json` のディレクトリを指定します。

```bash
node -e 'console.log("Authorization: Bearer " + require(process.argv[1]).PUBLISH_TOKEN)' "$secret_dir/token.json" |
  curl --fail-with-body -H @- -d '' https://podcast.example.com/publish
```

HTTP 200 の「公開しました。」は完了、HTTP 202 の「公開処理中です。」は継続の受付です。202 なら照合用 ID を控え、Worker のログで同じ `version` の `publication_accepted`（確定件数 `position` / 総数 `total`）と `publication_completed` を確認します。`publication_restarted` が出たら `previous` から新しい `version` を追ってください。初回の途中は 404、更新中は前回のサイトが表示されます。

完了後は独自ドメインの `/` で一覧を開き、各回の説明と音声の再生を確認します。トークンの保管を確認したら `rm "$secret_dir/token.json"` と `rmdir "$secret_dir"` で一時コピーを削除します。

### RSS を更新する

配信サービスで新しい回を公開し、RSS に載ったことを確認します。次の同期から始まった公開の完了後、一覧に新着があり、以前控えた各回の URL も開ければ成功です。配信元が移転した場合は同じ番組の `vars.RSS_URL` を変更し、下記と同じコマンドで再デプロイします。

### 外観を更新する

`rssspool.json` と `custom.css` を編集したら、`npx wrangler deploy -c wrangler.site.local.jsonc` で再デプロイします。RSS が未変更でも次の公開完了時に過去回を含めて反映されます。一覧と掲載外の回を開き直し、表示名と配色を確認してください。すぐ反映する場合は上記の手動公開を使います。標準に戻すには `rssspool.json` を `{}` にし、`custom.css` の内容を空にして再デプロイします。両ファイルは残してください。

### 障害を調べる

Cloudflare ダッシュボードで対象 Worker の独自ドメイン、Cron の登録、実行時刻とログを確認します。定期実行の失敗は `scheduled_publication_failed`、DO 呼び出しの失敗は `publisher_rpc_failed` で検索します。RSS の取得・解析や保存に失敗しても前回の公開版は残ります。

| 症状 | 確認すること |
|---|---|
| DNS エラー・1104 | デプロイ直後は少し待って再試行し、ホスト名と Worker の対応を確認 |
| `/` が 404 | 初回公開前は正常。手動公開の結果と R2 の `current` を確認 |
| 手動公開が 401・503 | 公開用トークンの一致・Worker Secret `PUBLISH_TOKEN` の登録を確認 |
| 409 | 処理中の公開が終わるまで待つ |
| 422 | ログの `invalid_site_settings` で項目を特定し、設定を修正して再デプロイ |
| 502 | `npm run generate` で公開 RSS の取得・解析を試し、Worker の実行上限、DO と R2 の紐付け、利用量を確認 |

受付後に止まったら `publication_failed` の `stage`（取得・統合は sync、一覧は index、CSS は css、各回は episodes、予約は alarm、切り替えは switch）と確定件数を確認します。原因を解消し、次の Cron を待つか、上記の手動公開を1回実行してください。失敗した範囲は同じキーに再保存されます。完了後に繰り返すと別の版の生成が始まります。

### 運用上の注意

[製品版の検証](docs/step6-results.md)では、ローカルと Cloudflare Free の専用環境で合成 RSS 100・1,000・5,000 件の初回公開と更新を確認しました。1回最大20件の設定で、実機の5,000件は初回約15分9秒、更新約16分35秒でした。標準の Cron 間隔を超える場合があります。実際の番組での処理時間や対応件数、無料枠での継続運用は保証できません。

初めて表示設定に対応した版に更新したときは一度再生成します。その後の定期実行では RSS と外観が未変更なら生成を省略し、公開失敗時は次回に再試行します。変更時は掲載外の過去回を含めて1回最大20件ずつ保存し、Alarm で続行します。全 N 件の通常の公開で R2 への書き込みは N + 3 回です。RSS 解析、統合、一覧生成は初回にまとめて行うため、大きな番組では処理上限に達する場合があります。生成中の新着は完了後の次の同期で取り込みます。古い版と中断した版は R2 に残り、保存容量が増えます。閲覧時は通常、ファイルごとに Worker 1 回と R2 読み取り 2 回が発生します。アカウント全体の利用量に注意してください。

### 自動更新を停止する

`wrangler.site.local.jsonc` の `triggers` を `"triggers": { "crons": [] }` に変更し、`npx wrangler deploy -c wrangler.site.local.jsonc` を実行します。ダッシュボードで Cron が空になり、実行中の処理も終了したことを確認します。Cron を空にしても予約済みの Alarm は残り、進行中の版は続行します。最後の照合用 ID の完了ログと公開サイトを確認してください。閲覧と手動公開は引き続き可能です。再開時は `["*/15 * * * *"]` に戻して再デプロイします。

### 分割対応前の版に切り戻す

1. Cron と手動での新規起動を止め、進行中の版を完了させます。完了時には作業行と次回の Alarm は残りません。
2. 完了不能の場合に限り、同じ Worker の一時的な保守用デプロイで `Publisher` の `alarm()` を空にし、`publish()` の処理を以下に置き換えます。Cron は空のまま、同じ認証付き POST を一度実行します。200 はここでは保留処理の解除を意味します。公開済みサイトが変わっていないことを確認してください。

```js
async publish() {
  const storage = this.ctx.storage;
  await storage.deleteAlarm();
  storage.sql.exec("DELETE FROM publication");
  return await storage.getAlarm() === null && !storage.sql.exec("SELECT 1 FROM publication").toArray().length ? 200 : 502;
}
```

3. `feed.pending`、番組と各回、R2 は保持します。同じ DO 名前空間、バケット、Secret を維持し、Cron を空にしたまま旧 Worker を再デプロイします。一括生成の上限が戻るため、手動公開の結果を確認してから Cron を戻します。

### サイトを撤去する

**DO を削除すると RSS から外れた過去回を含む番組情報と同期状態を失います。R2 を空にすると公開中・旧版・生成途中の HTML と CSS をすべて失います。** 現在の RSS だけでは掲載外の回を復元できません。必要な記録を退避し、初回に控えた専用リソースと照合してから進めてください。配信元の RSS と音源は削除されません。

1. 自動更新を停止し、ダッシュボードの対象 Worker の設定から独自ドメインを解除します。DNS に今回の専用レコードが残っていればそのレコードだけを削除します。
2. 対象 Worker を削除し、Durable Objects の一覧でその Worker の `Publisher` 名前空間も消えたことを確認します。
3. R2 の専用バケットで `current` と全バージョンのオブジェクトを削除し、空になったバケットを削除します。
4. Worker、DO、独自ドメイン、DNS、R2 の一覧を再確認します。保管した公開用トークンと一時ファイルを破棄し、この作業専用に発行した API トークンがあれば失効させます。

## v1.0 で目指す使い方

1. 自分の GitHub プライベートリポジトリで RSS URL を設定し、Cloudflare にデプロイする。
2. 番組のカバー、紹介文、エピソード一覧がトップページに表示される。各回のページでは説明文を読み、配信元の音源を再生できる。
3. 普段は配信サービスで番組を更新するだけで、サイトにも変更が反映される。外観は設定ファイルや CSS で変更できる。

一度取得したエピソードの情報は、RSS の掲載範囲から外れても保持する方針です。v1.0 では音源をコピーしないため、配信元から音源が削除されると再生できなくなります。将来は R2 への音源保存を選択できるようにする予定です。保存量などによっては Cloudflare の利用料が発生します。

## 開発資料

- [ロードマップと最初の技術検証](docs/roadmap.md)
- [アーキテクチャと設計判断の一覧](docs/architecture.md)
- [開発ルール](AGENTS.md)
