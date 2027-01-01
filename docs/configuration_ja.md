# 設定ガイド

[English (Original)](configuration.md)

各番組プロジェクトには、利用者が編集できる 4 つの設定ファイルがあります。

- `rssspool.feed.json` — 公開 RSS 2.0 フィード URL。
- `rssspool.json` — サイト設定（全 8 項目とも省略可能）。
- `custom.css` — 標準 CSS とアクセント色の後に追加される CSS。
- `redirects.txt` — 旧 URL の転送設定（省略可、下記参照）。

`rssspool.json` が `{}`、`custom.css` が空であっても、最初の 3 ファイルは削除せずにプロジェクト直下に残してください。`rssspool.json` や `custom.css` を変更したら、`npm run preview` で手元確認し、`npm run deploy` で Cloudflare へ反映します。

> **秘密情報を書かないでください。** API トークン、`PUBLISH_TOKEN`、非公開フィード URL、署名付き URL を `rssspool.feed.json`、`rssspool.json`、`custom.css` に含めないでください。

## `rssspool.feed.json`

`preview`、`doctor`、`deploy` が参照する RSS URL を定義します。許可される項目は `rssUrl` のみで、未知の項目は検証エラーになります。

```json
{
  "rssUrl": "https://example.com/feed.xml"
}
```

- 認証情報（`user:pass@`）を含まない公開 `http://` または `https://` URL を指定します。
- フィード取得先は Worker のログやトレースに残る場合があるため、公開してよい URL だけを使ってください。
- 配信元が移転した場合は `rssUrl` を変更して `npm run deploy` を実行します。新しい URL では `channel/lastBuildDate` の比較基準がリセットされます。

## `rssspool.json`

全項目が省略可能です。未知の項目や不正な値があると検証エラーとなり、前回の `dist/` または Cloudflare 上の公開版が維持されます。

### 全項目の例

```json
{
  "title": "Harbor Notes",
  "podcastLabel": "RADIO",
  "accentColor": "#245abc",
  "siteUrl": "https://podcast.example.com",
  "episodesPerPage": 25,
  "episodeUrlPattern": "/{year}/{month}/ep{episode}.html",
  "hiddenEpisodes": [
    "id:0123456789abcdef0123456789abcdef"
  ],
  "language": "en"
}
```

### 項目一覧

| 項目 | 型 | 既定値（省略時） | 解除・標準復帰の方法 |
| --- | --- | --- | --- |
| `title` | 空でない文字列 | RSS の `<channel><title>` | `title` を省略 |
| `podcastLabel` | 文字列 | `"PODCAST"` | 省略で既定表示、`""`（または空白のみ）で非表示 |
| `accentColor` | `#RRGGBB` 形式 | `#a53a18`（標準 CSS） | `accentColor` を省略 |
| `siteUrl` | HTTPS オリジン文字列 | 未設定（`og:url` を省略） | `siteUrl` を省略 |
| `episodesPerPage` | 正の安全な整数 | 全件を `index.html` に表示 | `episodesPerPage` を省略 |
| `episodeUrlPattern` | サイト内 `.html` パスのテンプレート | 番号による命名（`/ep8.html`、`/s2-ep8.html`） | `episodeUrlPattern` を省略 |
| `hiddenEpisodes` | 非公開キー（`id:`＋32桁16進）または従来パスの配列 | `[]`（非公開なし） | 省略または `[]` |
| `language` | `"en"` または `"ja"` | RSS の `channel/language`、なければ `"en"` | `language` を省略 |

すべての設定を標準に戻すには、`rssspool.json` を `{}`、`custom.css` を空にして再デプロイします。

### `title`

ヘッダー、HTML `<title>`、共有タグ（`og:site_name`、`og:title`、`twitter:title`）に表示する番組名を上書きします。指定する場合は空でない文字列にしてください。

### `podcastLabel`

`index.html` の番組名の上に表示されるラベルを制御します。

- **省略または `"PODCAST"`:** 既定ラベル（標準 CSS で `● PODCAST`）を表示します。前後の空白は除去され、大文字・小文字は維持されます。省略と `"PODCAST"` の相互変更や前後空白だけの変更では再生成しません。
- **独自文字列:** プレーンテキストとして安全に表示されます（HTML 特殊文字はエスケープ）。
- **非表示:** `""`（または空白だけの文字列）を指定すると、`<small>` 要素、`●` 装飾、ラベル用の空行ごと除去されます。
- 文字列以外は検証エラーになります。

```json
{
  "podcastLabel": ""
}
```

### `accentColor`

生成 CSS の `--accent` を指定します（`#` に続けて 16 進数 6 桁、大文字・小文字不問）。トップのラベル、一覧・ナビゲーションのホバー色、各回の概要欄リンクの色に使われます。

### `siteUrl`

公開サイトの HTTPS オリジンです（例: `https://podcast.example.com`）。末尾のスラッシュは自動で正規化されます。

- パス、クエリ、フラグメント、認証情報、`http://` は指定できません。
- 指定すると、トップの `og:url` は `https://podcast.example.com/`、追加一覧は `https://podcast.example.com/page-N.html`、各回は生成パスに応じて `https://podcast.example.com/ep56.html` など になります。
- 省略すると `og:url` だけを省略し、RSS URL や仮のホスト名で補うことはしません。

### `episodesPerPage`

`hiddenEpisodes` を除いた公開回（RSS 掲載順、掲載外の保存済み過去回は末尾）を、クライアント側 JavaScript 不要の静的ページへ分割します。

- 1 ページ目: `index.html`
- 2 ページ目以降: `page-2.html`、`page-3.html`、…、`page-N.html`
- 省略時、または公開回数が指定件数以下の場合は `index.html` のみとなり、ページ移動要素も出力しません。

制約と挙動:

- 正の安全な整数（`1`〜`2^53 - 1`）を指定します。0、負数、小数、文字列、真偽値、`null`、配列、オブジェクトはエラーになります。
- 分割設定を変えても各回の URL は変わりません。
- ページ番号は掲載順の位置を表すため、先頭に新着が追加されると後続のすべてのページがずれて再生成対象になります（[料金ガイド](costs_ja.md#ページ分割と再試行の影響)参照）。大規模番組での極端に小さい値（例: `1`）は推奨しません。
- 件数の増加・解除によって不要になった `page-N.html` は、次の公開完了後に HTTP 404 になります。

### `episodeUrlPattern`

各回の公開 URL を制御します。`/` で始まり `.html` で終わるサイト内のパスで、次の変数を組み合わせて指定します。

| 変数 | 値 | 値がないとき |
| --- | --- | --- |
| `{id}` | GUID（なければ音源 URL）から導いた 12 桁の16進数 | 常に存在 |
| `{episode}` | `itunes:episode` を先頭ゼロなしの十進整数に正規化した値 | `{id}` に代替 |
| `{season}` | `itunes:season` を同じ方法で正規化した値 | `{id}` に代替 |
| `{year}`、`{month}`、`{day}` | `pubDate` を UTC に変換した値（年4桁、月日2桁） | `{id}` に代替 |
| `{slug}` | 題名を NFKC 正規化・小文字化し、文字と数字以外の連続を `-` に置き換えて両端を整え、80 文字に抑えた値 | `{id}` に代替 |

```json
{ "episodeUrlPattern": "/{year}/{month}/ep{episode}.html" }
```

- テンプレートが使う値のどれかが欠けている回は `/{id}.html` に代替されるため、すべての回が必ず一意な URL を持ちます。
- **省略時の既定:** 番号があれば `/ep8.html`、シーズン2 なら `/s2-ep8.html`。番号がない回は `ep8` の部分が短縮 ID になります（`/s2-4f2a839c12b7.html`）。RSS の並び順を番号の代わりには使いません。
- **割当の維持:** 命名規則とその規則が使う値が変わらない限り、各回の URL は変わりません。テンプレートが使わない値の訂正（例: `{slug}` テンプレート中の番号訂正）では改名しません。
- **重複:** 同じ候補パスが競合したときは既存の割当を優先し、もう一方の回は拡張子の直前に `-<短縮 ID>` を付けて割り当てます（例: `/s2-ep56-4f2a839c12b7.html`）。それでも重複する場合は上書きせずに公開を中止します。
- **規則の変更は改名を伴います。** 全 HTML を再生成し、旧 URL は `redirects.txt` に明記しない限り消えます（[既存サイトからの移行](migration_ja.md)参照）。番号の訂正も同じ改名動作になります。
- **予約名**（`index.html`、`page-N.html`、`style.css`、`manifest.json`、`redirects.txt`、`current`、`publish`）や危険な値（`.`、`..`、`%`、`\`、制御文字、`?`、`#`、未知の変数、外部 URL）は出力変更の前に拒否されます。
- 相対リンク（CSS、一覧へ戻るリンク）はパスの深さから生成されるため、`/{year}/{month}/ep{episode}.html` のような階層付きテンプレートもローカル preview と Cloudflare の両方で機能します。

### `hiddenEpisodes`

`id:`＋小文字16進数32桁の安定した非公開キー、または従来の `episodes/<小文字16進数32桁>.html` パスの配列です。両形式は同じ回を表し、内部的に同じキーに正規化されるため、改名や規則変更で非公開が解除されることはありません。キーは preview の CSV（[既存サイトからの移行](migration_ja.md)参照）の `hiddenKey` 列からコピーできます。

- 重複排除とソートは自動で行われます。
- まだ配信されていない回のキーを先に指定しておくこともできます。
- 公開完了後、一覧と転送元から除外され、直接アクセス（GET / HEAD）は HTTP 404 になります。
- **SQLite 内の過去回メタデータは削除されません。** キーを外して再デプロイすると、その回の現在の URL で再公開されます。
- 非公開指定しても、配信元サーバー上の音声・画像や外部サービス・SNS のキャッシュは削除されません。

### `language`

静的サイトの固定文言（HTML の `lang` 属性、見出し、再生ボタン、ページ移動と `aria-label`、一覧へ戻るリンク、音源なしの案内）の表示言語を明示指定します。

- 指定できる値は厳密に `"en"` または `"ja"` のみです（`"ja-JP"` や `"EN"` などはエラー）。
- 省略すると RSS の `channel/language`（なければ `"en"`）に従います。

## 言語設定

サイトの表示言語と CLI の操作言語は**完全に独立**しています。

### サイト表示言語の優先順位

1. `rssspool.json` の `language`（`"en"` または `"ja"`）。
2. RSS の `<channel><language>` の BCP 47 主言語（大文字・小文字不問。例: `ja-JP` や `JA-jp` → `"ja"`、`en-US` → `"en"`）。
3. 欠落・不正・未対応時の既定値: **`"en"`（英語）**。

### CLI 操作言語の優先順位

1. `--lang <en|ja>`（サブコマンド前後および `--lang=ja` 形式に対応）。不正な値を明示指定した場合は処理を開始せず即座にエラー終了します。
2. 環境変数 `RSSSPOOL_LANG`（未対応の値は次候補へフォールバック）。
3. `LC_ALL`、`LC_MESSAGES`、`LANG` のうち最初に設定されている非空値（`C` / `POSIX` や未対応ロケールは `"en"`）。
4. 端末の `Intl` ロケール（上記 3 つの環境変数が**すべて未設定**のときのみ参照）。
5. 既定値: **`"en"`（英語）**。

`rssspool init` は端末の言語を `rssspool.json` に書き込みません。

### 例: 日本語 CLI で英語サイトを運用する

CLI の案内や診断を日本語で表示しつつ、生成される番組サイトは明示的に英語で運用する例です。

```sh
RSSSPOOL_LANG=ja npm run doctor -- --domain podcast.example.com
```

`rssspool.json` の例:

```json
{
  "language": "en"
}
```

単発のコマンドで言語を指定することもできます。

```sh
npx rssspool --lang ja preview
```

### 翻訳されない内容

RssSpool が切り替えるのは固定 UI 文言だけです。以下は**翻訳されません**。

- RSS の番組名、作者名、番組紹介文
- 各回のタイトル、概要欄本文
- `title`、`podcastLabel` に設定した独自文字列
- URL、スラッグ、ファイルパス

## `custom.css`

標準 CSS と `accentColor` のルールの後ろに連結されます。

```css
small { color: #82349b; }
```

- 空であってもプロジェクト直下に残してください。
- CSS から外部通信（Web フォントや背景画像など）が発生し得るため、信頼できる CSS だけを使い、秘密情報を含めないでください。

## `redirects.txt`（省略可）

旧 URL からの転送を1行1件で記述する UTF-8 テキストファイルです（省略可）。

```text
# 旧パス -> 新パス（どちらもサイト内の絶対パス）
/old/show/ep8.html -> /2024/11/ep8.html
/legacy -> /
```

- 転送は `GET` と `HEAD` のみで、クエリを保持した HTTP 301 で応答します（`/old/show/ep8.html?ref=blog` → `/2024/11/ep8.html?ref=blog`）。似たパスは転送されません。
- 空行と `#` で始まる行は無視され、行の前後の空白は除去されます。
- 両側ともサイト内の絶対パス（`/...`）で指定します。転送先の `/` はトップページを表します。外部宛先、連鎖や循環、転送元の重複、管理用パス、生成ページとの転送元衝突は公開前に拒否されます。
- 生成ページが常に優先されます。生成ページと同じ転送元は設定エラーとして拒否されます。
- 転送先が存在しないか非公開になった場合、転送元も転送先を開示せず HTTP 404 を返します。
- 記述を削除（またはファイル削除）して再デプロイすると、その旧パスは HTTP 404 に戻ります。転送設定は版ごとに保存されるため、失敗した更新の間は前の版の転送が使われ続けます。
- このファイルは `preview` で読み込まれ、`deploy` で Worker に同梱されます。サイトのファイルとして公開・配信されることはなく、`/redirects.txt` への要求は HTTP 404 になります。

## Cloudflare での再生成範囲

初回移行後の通常更新では、描画入力が変わったファイルだけを再生成します。

| 変更内容 | 再生成対象 | 再利用 |
| --- | --- | --- |
| `title`、番組カバー、`siteUrl`（追加・変更・解除） | 全一覧 HTML と公開中の全各回 HTML | `style.css` |
| 解決後のサイト表示言語の変更 | 全一覧 HTML と公開中の全各回 HTML | `style.css` |
| `podcastLabel`（変更・非表示・既定復帰） | `index.html` のみ | `page-N.html`、各回 HTML、`style.css` |
| `episodesPerPage`（追加・変更・解除） | 一覧ページ（`index.html`、`page-N.html`）のみ | 各回 HTML、`style.css` |
| ページ分割中の先頭への新着追加 | ずれた全一覧ページ + 新着各回 HTML | 未変更の各回 HTML、`style.css` |
| `accentColor` または `custom.css` のみ | `style.css` のみ | 全 HTML |
| 単一回の概要欄・個別 `itunes:image` の変更 | 対象回 HTML のみ（題名・日付変更時は含まれる一覧も） | その他の全 HTML、`style.css` |
| `episodeUrlPattern` の変更や改名（番号訂正を含む） | 全 HTML | 未変更なら `style.css` |
| `redirects.txt` の変更 | `manifest.json` のみ | 全 HTML、`style.css` |

## 概要欄リンクと共有プレビュー

### 概要欄リンク

各回の概要欄では、認証情報を含まない絶対 `http://` / `https://` URL と文言付きリンクを開けます。相対パスや未対応スキームは文言だけを残します。RSS 内の装飾タグやイベント属性は除去されます。番組トップの紹介文はプレーンテキストで表示されます。

### Open Graph と X の `summary` カード

各ページの `<head>` に Open Graph（`og:type`、`og:site_name`、`og:title`、`og:description`、`og:image`、`og:url`）と X の `summary` カード（`twitter:card`、`twitter:title`、`twitter:description`、`twitter:image`）を出力します。

- **説明文:** 空白と改行を集約し、先頭 200 Unicode コードポイントに収めます。空なら説明タグを省略します（各回で番組紹介文へはフォールバックしません）。
- **共有画像:** トップと追加一覧は番組カバーを使います。各回は `<item>` 直下の有効な `itunes:image`（認証情報を含まない絶対 HTTP/HTTPS URL）を優先し、未指定・無効なら番組カバーを使います。どちらも無効なら画像タグを省略します。本文やナビゲーションの画像は常に番組カバーです。
- **URL:** `og:url` は `siteUrl` 設定時のみ出力します。
- 実際の X や SNS 上での表示は各サービスの取得結果とキャッシュに依存します（実サービス上での表示は未検証です）。
