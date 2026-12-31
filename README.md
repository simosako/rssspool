# RssSpool

RssSpool は、Podcast の RSS URL から番組の静的サイトを生成し、新しいエピソードや説明文の変更を自動で反映するセルフホスト型のソフトウェアです。配信者自身の Cloudflare アカウントで運用することを想定しています。

**開発状況：ローカル生成、Cloudflare への公開、過去回の保存、外観の変更、個別非公開、差分公開、旧版の自動削除に対応しています。**

## 手元で試す

Node.js 24 と npm を使い、リポジトリのルートで実行します。例は Rebuild の公開 RSS です。

```sh
npm ci
npm run generate -- 'https://feeds.rebuild.fm/rebuildfm'
```

`dist/index.html` をブラウザで直接開き、一覧から各回を選んで再生できます。URL を自分の番組の公開 RSS 2.0 に置き換えてください。カバーと音源は配信元から読み込むため、閲覧時にもネット接続が必要です。

再生成すると `dist/` 全体が現在の RSS の内容に置き換わります。手作業で編集したファイルは置かないでください。取得・解析に失敗した場合は前回の出力が残ります。ローカル生成では過去回を保存しません。

このコマンドは開発用です。Cloudflare への公開には `dist/` は不要です。

## 各回の概要欄のリンク

ローカル生成と Cloudflare 公開のどちらでも、各回の説明にある URL と「参考資料」などの文言付きリンクを開けます。対象は認証情報を含まない HTTP・HTTPS の絶対 URL です。相対パスや未対応の宛先は文言だけを表示します。RSS の装飾やイベント属性は引き継ぎません。番組紹介文は従来どおりテキストで表示します。

旧版から更新すると、最初の同期で RSS を条件なしで再取得し、掲載外の回を含めてページを再生成します。RSS から外れた回では保存済みの本文に残る URL だけがリンクになります。旧版で失われた文言付きリンクの宛先は復元できません。

## 共有時のプレビュー（Open Graph / X）

トップと各回の静的 HTML の `<head>` に、Open Graph（`og:type`・`og:site_name`・`og:title`・`og:description`・`og:image`・`og:url`）と X の `summary` カード（`twitter:card`・`twitter:title`・`twitter:description`・`twitter:image`）を出力します。説明は空白と改行をまとめて先頭 200 Unicode コードポイントに収め、空の場合は説明タグを省略します。各回の説明にはその回の本文とリンクの表示文言を使い、空でも番組紹介文では補いません。

共有画像（`og:image`・`twitter:image`）の優先順は次のとおりです。

- **トップ**: 有効な番組カバーを使います。
- **各回**: その回の RSS `<item>` 直下にある有効な `itunes:image`（認証情報を含まない HTTP・HTTPS の絶対 URL）を優先し、未指定・無効なら番組カバーに切り替えます。どちらも使えない場合は画像タグを省略します。ページ本体とナビゲーションのカバー画像は番組カバーのまま変わりません。

旧版から更新すると、最初の同期で条件付き取得を外して RSS を再取得し、掲載中の各回の `itunes:image` を取り込みます。古い応答の除外は維持し、取得失敗や古い応答では移行完了にせず、採用できる本文を保存後に条件付き取得へ戻します。掲載外の公開回は保存済みの個別画像があれば保持し、なければ番組カバーに切り替えます。

`siteUrl` を未設定にすると `og:url` だけを省略します（RSS URL や仮のホスト名では補いません）。完全な共有情報を出したい場合は、`rssspool.json` の `siteUrl` に実際の公開ドメインと一致する HTTPS オリジンを指定してください。なお、画像の到達性確認や R2 への画像複製は行わず、実際の X や SNS 上での表示は各サービスの取得結果とキャッシュに依存します。

## 番組名・外観・公開範囲を変更する

リポジトリのルートにある `rssspool.json` を編集します。すべての項目は省略できます。

```json
{
  "title": "夜のラジオ",
  "podcastLabel": "RADIO",
  "accentColor": "#245abc",
  "siteUrl": "https://podcast.example.com",
  "hiddenEpisodes": [
    "episodes/0123456789abcdef0123456789abcdef.html"
  ]
}
```

`title` はサイトに表示する番組名です。省略すると RSS の番組名を使います。`podcastLabel` はトップの番組名の上に表示するラベルです。省略すると「PODCAST」を表示し、前後の空白を取り除いた文字列（大文字小文字は維持）をテキストとして安全に表示します。空文字または空白だけの文字列を指定すると、ラベル要素と標準 CSS の「●」装飾・ラベル用の空行をまとめて非表示にします。省略から明示的な `"PODCAST"` に変えた場合や前後の空白だけを変えた場合は同じ表示とみなします。文字列以外を指定すると設定エラーとなり、前回の生成物・公開版を維持します。`accentColor` はトップのラベル（既定では「PODCAST」）と、一覧・各回のリンクにマウスを重ねたときの色です。`#` に続けて十六進数を 6 桁指定します。

`siteUrl` は公開サイトの HTTPS オリジンです（末尾スラッシュは自動で取り除きます）。パス、クエリ、フラグメント、認証情報、HTTP は指定できません。指定すると、トップの `og:url` が `https://podcast.example.com/`、各回の `og:url` が `https://podcast.example.com/episodes/<32桁>.html` になります。形式が不正な場合は設定エラーとなり、前回の生成物・公開版を維持します。

再生成の範囲は次のとおりです。

- 表示名（`title`）、番組カバー、公開先（`siteUrl`）の変更・解除、共有プレビューの初回適用では、公開対象の全 HTML（トップと公開中の各回）を再生成し、`style.css` は再利用します。
- ラベル（`podcastLabel`）の変更・非表示・設定解除（既定表示への復帰）では、トップの HTML（`index.html`）だけを再生成し、各回の HTML と `style.css` を再利用します。同じ表示になる変更では公開版を切り替えず、HTML と CSS を書き直しません。
- 色（`accentColor`）や追加 CSS だけを変えた場合、定期更新ではトップと各回の HTML を再利用します。
- 移行後、1 つの回の説明だけ、または個別画像（`itunes:image`）の追加・変更・削除だけで共有情報が変わる場合は、その回の HTML だけを再生成します。

`hiddenEpisodes` はサイトから非公開にする各回の相対パス（`episodes/` と小文字の 16 進数 32 桁と `.html`）の配列です。公開ページの URL から対象回のパスを取り出して指定します。省略または空配列では全回を公開対象にします。重複と順序は自動で正規化され、まだ配信されていない有効なパスを先に指定することもできます。形式が不正な場合は設定エラーとなり、前回の生成物・公開版を維持します。

非公開に指定しても SQLite に保存済みの過去回は削除されません。`hiddenEpisodes` からパスを外して再デプロイすると、次の公開完了時に同じ URL で再公開されます。非公開指定が反映されるのは次の正常な公開切り替え完了時であり、更新失敗時や公開完了までは前回の版が残ります。また、配信元サーバー上の音源ファイルは削除・停止されません。

さらに調整する場合は `custom.css` を編集します。次の例ではラベルだけ色を変えます。

```css
small { color: #82349b; }
```

追加 CSS は標準 CSS と指定色の後に公開されます。外部への通信が発生することもあるため、信頼できる CSS だけを使い、秘密情報を含めないでください。`npm run generate` に RSS URL を渡して再生成し、`dist/index.html` と各回で見やすさを確認してください。

## Cloudflare で公開する

初回の同期から番組と各回の情報を Durable Object の SQLite に保存します。以前のバージョンの HTML だけに残る回は取り込めません。RSS の掲載範囲から外れた回は自動では非公開にならないため、公開を取りやめたい回は `rssspool.json` の `hiddenEpisodes` に指定して再デプロイします。GUID がない回は音源 URL が変わると別の回になります。別番組には新しい Worker とバケットを用意してください。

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

一覧は RSS の掲載順に並び、RSS から外れた保存済みの回は末尾に続きます。手動公開と定期更新では、同じ設定 RSS URL で最後に取り込んだ有効な `channel/lastBuildDate`（タイムゾーン付きで取得時刻の 15 分先まで）を基準とし、それより古い更新日時の応答を取り込みません。古い応答を受けても保存済みの番組・各回・取得条件（ETag 等）・基準日時を保ったまま、未反映の外観・非公開設定の適用や公開失敗後の再試行を進めます。ETag、HTTP `Last-Modified`、各回の `pubDate` では版の新旧を判定しません。

`channel/lastBuildDate` が欠落・不正・取得時刻より 15 分を超えて未来の場合、または保存済みの基準と同時刻の場合は通常どおり内容を比較するため、古い応答を判別できません（同じ URL の有効な基準日時は保持します）。更新日時が正しく進まない配信元では正当な更新を無視する可能性があり、新しい更新日時での差し戻しは受け入れます。`vars.RSS_URL` を変更した場合は旧 URL の基準日時を引き継がず、新 URL の初回応答から判定します。履歴を持たないローカル生成（`npm run generate`）には適用されません。新着が先頭にないときは、一覧の末尾と各回の URL も確認してください。

### 外観・非公開設定を更新する

`rssspool.json`（`title`・`podcastLabel`・`accentColor`・`siteUrl`・`hiddenEpisodes`）と `custom.css` を編集したら、`npx wrangler deploy -c wrangler.site.local.jsonc` で再デプロイします。RSS が未変更（HTTP 304）でも次の定期更新または手動公開の完了時に反映されます。非公開にした回は公開完了後に一覧から外れ、直接アクセス（GET・HEAD）も HTTP 404 になります。解除する場合は `hiddenEpisodes` から対象パスを外して再デプロイします。標準の外観に戻すには `rssspool.json` を `{}` にし、`custom.css` の内容を空にして再デプロイします。両ファイルは残してください。

### 障害を調べる

Cloudflare ダッシュボードで対象 Worker の独自ドメイン、Cron の登録、実行時刻とログを確認します。定期実行の失敗は `scheduled_publication_failed`、DO 呼び出しの失敗は `publisher_rpc_failed`、旧版削除の失敗は `gc_failed`、削除完了は `gc_completed` で検索します。RSS の取得・解析や保存に失敗しても前回の公開版は残ります。旧版削除に失敗しても公開成功は取り消されず、次回の定期実行で再開します。

| 症状 | 確認すること |
|---|---|
| DNS エラー・1104 | デプロイ直後は少し待って再試行し、ホスト名と Worker の対応を確認 |
| `/` が 404 | 初回公開前は正常。手動公開の結果と R2 の `current`・対応表を確認 |
| 非公開回がまだ表示される | 次の公開切り替え完了までは旧版が残る。再デプロイ後に公開完了ログを確認 |
| 手動公開が 401・503 | 公開用トークンの一致・Worker Secret `PUBLISH_TOKEN` の登録を確認 |
| 409 | 処理中の公開が終わるまで待つ |
| 422 | ログの `invalid_site_settings` で項目（`title`・`podcastLabel`・`accentColor`・`siteUrl`・`hiddenEpisodes` 等）を特定し、設定を修正して再デプロイ |
| 502 | `npm run generate` で公開 RSS の取得・解析を試し、Worker の実行上限、DO と R2 の紐付け、利用量を確認 |

`publisher_rpc_failed` があり、同じ時刻に `publication_failed` が見つからない場合は、Worker の `PUBLISHER` と `Publisher` 名前空間の紐付け、Cron の実行結果も確認します。502 だけでは RSS 取得の失敗とは判断できません。

DO のログに `Exceeded allowed rows written in Durable Objects free tier.` が出たら、アカウント全体の SQLite 書き込み行数を確認してください。[Step 8 の検証](docs/step8-results.md#日次境界後の初回公開)では日次境界（日本時間 9 時）直後の Cron も失敗し、9 時 15 分の Cron で自動復旧しました。再試行を繰り返す前に、次の定期実行で公開が完了したかを確認してください。

受付後に止まったら `publication_failed` の `stage`（移行は migrate、取得・統合は sync、一覧は index、CSS は css、各回は episodes、対応表は manifest、予約は alarm、切り替えは switch）と確定件数を確認します。原因を解消し、次の Cron を待つか、上記の手動公開を1回実行してください。失敗した範囲は同じキーに再保存されます。

### 運用上の注意と利用量の目安

[Step 7 の検証](docs/step7-results.md)では、ローカルと Cloudflare Free の専用環境で合成 RSS 100・1,000・5,000 件の初回公開、少数変更（新着 1 件 + 説明修正 1 件）、全件変更、旧版自動削除を確認しました。実機の 5,000 件では初回約 16 分 50 秒（5,004 PUT）、全件変更約 15 分 51 秒（5,004 PUT）に対し、**少数変更は約 1.9 秒（5 PUT）**で完了しました。実際の番組での処理時間や対応件数、無料枠での継続運用は保証できません。

- **差分公開**: 移行後の通常更新では、最後の公開成功版と描画入力を比較し、内容が変わるファイルだけを生成・保存します。未変更の HTML・CSS は再利用され、版ごとの対応表（`${version}/manifest.json`）と `current` で一括切り替えします。
- **旧版・中断版の自動削除**: 公開中の版・直前の成功版・作業中の版が参照するファイルは保護し、それ以外の所有済みキーを定期実行ごとに最大 500 件ずつ自動削除します（RSS 未変更時も継続）。台帳にない管理外キーは削除しません。
- **閲覧時の読み取り**: 対応表の参照により、閲覧時は通常ファイルごとに Worker 1 回と R2 読み取り 3 回（`current`・対応表・実体ファイル）が発生します。
- **無料枠の試算例（2026-12-29 確認、詳細は[利用量試算ガイド](docs/usage-estimation.md)）**: 15 分間隔 Cron・1 回あたり HTML 4 KB 仮定・他用途なしの条件で、100 件（週 1 更新・日 300 PV・ピーク 1,500 PV）はピーク日 Workers 3,096 回・月間 R2 Class A 124 回・Class B 64,080 回、5,000 件（毎日更新・月 1 回全件変更・日 5,000 PV・ピーク 25,000 PV）はピーク日 Workers 50,096 回・SQLite 書き込み約 20,540 行・月間 R2 Class A 5,154 回・Class B 1,022,880 回でいずれも無料枠内です。一方、**ピーク日に約 50,000 PV 以上が集中すると Workers の日次 10 万リクエスト枠を超過**し、5,000 件で同日に全件変更を 6 回以上繰り返すと SQLite 日次 10 万行書き込み枠を超過し得ます。アカウント内の他用途や再試行も含めて確認してください。

### 旧版（Step 6）からの移行

旧形式の公開版（`current` が版 ID 文字列）が稼働中の環境へそのままデプロイできます。デプロイ直後は旧形式のまま配信を継続し、次の更新時に初回相当の生成を行って新形式（対応表方式）へ切り替えます。切り替えまで旧版は保護され、切り替え後も直前版として保護された後に自動削除の対象になります。移行前から存在する所有不明のキーは削除されません。

### 自動更新を停止する

`wrangler.site.local.jsonc` の `triggers` を `"triggers": { "crons": [] }` に変更し、`npx wrangler deploy -c wrangler.site.local.jsonc` を実行します。ダッシュボードで Cron が空になり、実行中の処理も終了したことを確認します。Cron を空にしても予約済みの Alarm は残り、進行中の版は続行します。最後の照合用 ID の完了ログと公開サイトを確認してください。閲覧と手動公開は引き続き可能です。再開時は `["*/15 * * * *"]` に戻して再デプロイします。

### 旧版（Step 6）に切り戻す

**注意：`hiddenEpisodes` を設定している場合、Step 6 以前の実装は非公開指定を解釈できません。** 非公開指定を維持したまま定期更新・手動公開を継続したい場合は切り戻しを中止し、現行版での配信を維持してください。旧版へ切り戻す場合は、静的配信のみ（Cron を空にし、Step 6 で再同期・手動公開を行わない）または `hiddenEpisodes` が空の場合に限ります。

1. 自動更新を停止し、進行中の公開・削除を完了させます。
2. 現在の新形式 `current` の対応表（`${version}/manifest.json`）に含まれる公開対象ファイル（`index.html`、`style.css`、公開対象の各回）だけを新しい版 ID の配下へ複製し、全ファイルの一致と非公開回が含まれないことを照合します。
3. 同じ Worker の一時的な保守処理で Alarm を削除し、`publication` テーブルを削除（旧版との列数差異を解消）、`versions`・`published_files` を空にした上で、`current` を手順 2 の新しい版 ID 文字列（旧形式）へ切り替えます。`episodes`・`feed` は保持します。
4. 同じ DO 名前空間、バケット、Secret を維持し、`triggers` の `crons` を空にしたまま Step 6 の Worker を再デプロイします。非公開回が HTTP 404 のままであることと公開対象ページの表示を確認します。`hiddenEpisodes` を使用している場合は Cron を再開しないでください。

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
- [Cloudflare 利用量の試算ガイド](docs/usage-estimation.md)
- [開発ルール](AGENTS.md)
