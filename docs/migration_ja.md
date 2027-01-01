# 既存サイトからの移行ガイド

[英語版](migration.md)

このガイドでは、既存のポッドキャストサイトを RssSpool に移行しながら、旧エピソードへのリンクを維持する手順を説明します。`episodeUrlPattern` と `redirects.txt` の詳細は[設定ガイド](configuration_ja.md)を参照してください。

## 1. 認証なしで URL の予定を確認する

プロジェクトディレクトリで `npm run preview` を実行します。公開前に次の 2 つで URL を確認できます。

- **`dist/`** — 新しい各回パスで生成された静的サイト。
- **`.rssspool/episodes.csv`** — RSS 掲載回のローカル専用対応表。列は `title`、`pubDate`、`hiddenKey`（`hiddenEpisodes` に使う `id:`＋32桁16進のキー）、生成された `path`。

注意:

- CSV は自分のマシンにしか存在しません（管理対象の `.rssspool/` ディレクトリ内）。アップロードされず、Worker に同梱されず、サイトで公開されず、npm 配布物にも含まれません。`.rssspool/` に RssSpool が作成していないファイルがある場合、上書きせずに生成を停止します。
- CSV は表計算ソフトで安全に開ける形式です: フィールドは引用符で囲まれ、改行を含む値は保持され、数式と解釈され得る値（`=`、`+`、`-`、`@` で始まる）には `'` を前置します。
- CSV は現在 RSS に掲載されている回だけを示します。RSS から外れた already 公開中の過去回は Cloudflare 側の割当を維持するため、ローカルのパスが実際の公開 URL と異なることがあります（手順 3 参照）。
- `=`、`+`、`-`、`@` で始まる題名には、数式注入を防ぐため `'` が前置されます。

## 2. 各回 URL の規則を選ぶ

`rssspool.json` の `episodeUrlPattern` を設定します（[設定ガイド](configuration_ja.md#episodeurlpattern)参照）。

```json
{ "episodeUrlPattern": "/{year}/{month}/ep{episode}.html" }
```

- 使う値が用意できない回は `/{id}.html` に代替されるため、すべての回が URL を持ちます。
- 規則の変更（や番号の訂正）は改名を伴い、全 HTML を再生成します。旧 URL は転送しない限り消えます（手順 4）。

## 3. 公開して実 URL を確認する

`npm run deploy` を実行します。Cloudflare 側は SQLite に全過去回の履歴を保持しているため（RSS から外れた回を含む）、実際の公開 URL はこちらが正です。デプロイ後に次を確認します。

1. 一覧ページを開き、各回へのリンクを確認する。
2. CSV を使う場合は `npm run preview` を再実行して照合します。CSV は常に現在の RSS を反映し、クラウドの履歴は反映しません。実 URL はサイトで直接確認してください。

## 4. 旧 URL の転送を追加する

プロジェクトディレクトリに `redirects.txt` を作成します。

```text
# 旧 URL -> 新 URL
/old/show/ep8.html -> /2024/11/ep8.html
/episodes/0123456789abcdef0123456789abcdef.html -> /ep8.html
```

- `GET`/`HEAD` のパス完全一致のみが HTTP 301 で転送され、クエリ文字列は保持されます（`?ref=blog` は Location に引き継がれる）。
- 書式不正、重複、連鎖、循環、サイト外宛先、管理用パスへの指定、生成ページと衝突する転送元があると公開は失敗し、前の公開版が配信され続けます。
- `redirects.txt` だけを変更して再デプロイした場合、RSS が HTTP 304 を返しても変更は反映されます。
- 記述を削除すると、その旧パスは HTTP 404 に戻ります。
- **計画時に注意:** HTTP 301 はブラウザやプロキシにキャッシュされます。将来の回が生成するパスを転送元にはできません（上書きせず公開が拒否されます）。

## 5. 既存サイトからドメインを切り替える

### ケースA: 既存サイトが `www.example.com`、ポッドキャストも同じ場所

1. Cloudflare DNS で `www.example.com`（`rssspool deploy --domain` に指定する名前）を Worker に向けます。`deploy` がカスタムドメインを作成します。
2. `www.example.com` のポッドキャスト以外のパスは既存サーバーで配信を続けます。Cloudflare は Worker のカスタムドメイン宛の通信だけを処理します。それ以外のパスは既存の構成（別サブドメインや Cloudflare のルールなど）で処理してください。切り替え前に経路を確認します。

### ケースB: ホスト名の切り替え（例: `old.example.com` → `podcast.example.com`）

1. まず新しいホスト名で `npm run deploy -- --domain podcast.example.com` を実行し、サイトを確認します。
2. `redirects.txt` に重要な旧パスから新 URL への転送を追加します。
3. ゾーンを管理できる場合は、前日までに旧ホスト名の DNS TTL を下げます。
4. 準備ができたら旧ホスト名の DNS（CNAME 等）を同じ Worker カスタムドメインに向けるか、旧ホスト名を Worker の 2 つ目のカスタムドメインとして追加します。RssSpool はデプロイするカスタムドメイン以外の DNS レコードを変更しません。

### ネイキッドドメイン（`example.com`）から `www.example.com` への転送

RssSpool はネイキッドドメインやホスト名間の転送を管理しません。Cloudflare の Redirect Rule（または既存サーバー）で `https://example.com/...` を `https://www.example.com/...`（301）へ転送してください。ステータスは 301 を維持し、`http://` と `https://` の両方で動作を確認します。

## 6. 切り戻し

- **RssSpool のレベル:** 更新に失敗している間は直前の公開版が配信され続けます。完了した公開を取り消すには、前の構成を再デプロイします。旧 `rssspool.json`（旧 `episodeUrlPattern` を含む）と旧 `redirects.txt` を戻して `npm run deploy` を実行します。履歴は保持されているため、命名入力が変わっていない回は旧規則で同じ URL に戻ります。切り戻し時は旧→新の転送は削除します。
- **DNS のレベル:** ホスト名を以前のサイトへ戻します。RssSpool はカスタムドメイン上の Worker をデプロイするため、カスタムドメイン（または DNS ルート）を解除すれば R2 のデータを消さずにポッドキャストサイトを切り離せます。後で再接続できます。
- **切り戻しで行わないこと:** 過去回の履歴の削除、外部キャッシュや検索エンジン索引の消去、外部で 301 としてキャッシュ済みの転送の取り消しは行いません。

## チェックリスト

- [ ] `npm run preview` が成功し、`.rssspool/episodes.csv` が期待する URL と一致する
- [ ] `rssspool.json` に意図した `episodeUrlPattern` を設定した（既定のままなら省略）
- [ ] `redirects.txt` に維持したいすべての旧 URL の転送を書いた
- [ ] 最初の `npm run deploy` で一覧・各回ページ・CSS・音声再生を確認した
- [ ] 旧 URL がクエリを保持した 301 を返し、非公開回は 404 を返す
- [ ] アクセスの少ない時間帯に DNS 切替を行い、切り戻し手順を準備した
