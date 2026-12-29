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

公開権限のある番組と、Cloudflare で管理している未使用のサブドメインを用意します。R2 を有効にし、`cf` とプロジェクトの Wrangler で同じアカウントを使えるようにしてください。以下は `npm ci` 実行後の手順です。

1. `cp wrangler.site.jsonc wrangler.site.local.jsonc` で設定を複製します。コピー側の `name` は新しい Worker 名、`routes[0].pattern` はホスト名、`vars.RSS_URL` は公開 RSS の URL、`r2_buckets[0].bucket_name` は新しい専用バケット名にします。バケットは非公開のまま使います。
2. 以下の例のバケット名とホスト名を設定に合わせ、Bash で実行します。公開用トークンは Cloudflare API トークンと別に生成します。生成した JSON はパスワード管理ツールなどに安全に保管してください。

```bash
cf r2 buckets create --name rssspool-site
secret_dir=$(mktemp -d)
node -e 'console.log(JSON.stringify({PUBLISH_TOKEN:crypto.randomUUID()}))' > "$secret_dir/token.json"
npx wrangler deploy -c wrangler.site.local.jsonc --secrets-file "$secret_dir/token.json"
```

3. デプロイ後は初回から15分ごとに RSS を確認します。既存環境では `wrangler.site.local.jsonc` にもテンプレートの `triggers` を追加してください。停止するには `"triggers": { "crons": [] }` にして再デプロイします。設定変更の反映には時間がかかる場合があります。

すぐに公開するには次のコマンドを使います。手動公開では RSS が未変更でも再生成します。別のシェルでは `secret_dir` に保管した `token.json` のディレクトリを指定します。

```bash
node -e 'console.log("Authorization: Bearer " + require(process.argv[1]).PUBLISH_TOKEN)' "$secret_dir/token.json" |
  curl --fail-with-body -H @- -d '' https://podcast.example.com/publish
```

成功すると `/` から閲覧できます。初回公開前は 404、認証失敗は 401、処理中の再要求は 409、生成・保存失敗は 502 です。RSS の取得・解析や書き込みが途中で失敗した場合は前回のサイトが残ります。

### 外観を更新する

`rssspool.json` と `custom.css` を編集したら、`npx wrangler deploy -c wrangler.site.local.jsonc` で再デプロイします。RSS が未変更でも次の正常な定期実行で過去回を含めて反映されます。すぐ反映する場合は上記の手動公開を使います。標準に戻すには `rssspool.json` を `{}` にし、`custom.css` の内容を空にして再デプロイします。両ファイルは残してください。

設定値が不正な場合は前回の公開版が残ります。手動公開は 422 を返します。Worker のログで `invalid_site_settings` を検索し、問題の項目を修正して再デプロイしてください。

### 運用上の注意

初めて表示設定に対応した版に更新したときは一度再生成します。その後の定期実行では RSS と外観が未変更なら生成を省略し、公開失敗時は次回に再試行します。変更時は過去回を含めて一括生成するため、大きな番組では処理上限に達する場合があります。古い版と中断した版は R2 に残り、保存容量が増えます。閲覧時は通常、ファイルごとに Worker 1 回と R2 読み取り 2 回が発生します。アカウント全体の利用量に注意してください。

## v1.0 で目指す使い方

1. 自分の GitHub プライベートリポジトリで RSS URL を設定し、Cloudflare にデプロイする。
2. 番組のカバー、紹介文、エピソード一覧がトップページに表示される。各回のページでは説明文を読み、配信元の音源を再生できる。
3. 普段は配信サービスで番組を更新するだけで、サイトにも変更が反映される。外観は設定ファイルや CSS で変更できる。

一度取得したエピソードの情報は、RSS の掲載範囲から外れても保持する方針です。v1.0 では音源をコピーしないため、配信元から音源が削除されると再生できなくなります。将来は R2 への音源保存を選択できるようにする予定です。保存量などによっては Cloudflare の利用料が発生します。

## 開発資料

- [ロードマップと最初の技術検証](docs/roadmap.md)
- [アーキテクチャと設計判断の一覧](docs/architecture.md)
- [開発ルール](AGENTS.md)
