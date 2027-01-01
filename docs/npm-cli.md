# npm 配布物と CLI の検証手順

Step 15（`add-npm-cli`）で追加した単一パッケージの CLI（`rssspool`）と配布物の構成、リポジトリ外の一時ディレクトリでの再現検証手順をまとめる。

## 対象範囲

- 動作環境：Node.js 24 以上、npm
- 対象機能：`rssspool --help`、`rssspool --version`、`rssspool init <directory> [--rss <url>]`、`rssspool preview [--rss <url>]`
- 対象外：npm レジストリ公開（Step 20）、Cloudflare へのデプロイと Worker 設定分離（Step 16）、CLI・サイトの多言語化（Step 17）
- 誤公開を防ぐため、Step 15 時点では `package.json` の `"private": true` を維持する。既存のソース導入と `npm run generate` も維持する。

## 配布ファイル

`package.json` の `bin` に `src/cli.js` を指定し、`files` で配布対象を限定している。`npm pack --dry-run` で確認できる構成は次の 11 ファイル。

- `LICENSE`
- `README.md`（npm の既定仕様で同梱）
- `THIRD_PARTY_NOTICES.md`
- `package.json`
- `src/cli.js`
- `src/commands.js`
- `src/description.js`
- `src/feed.js`
- `src/generate.js`
- `src/site.js`
- `src/style.css`

テスト（`test/`、`workers/`）、開発・検証用ファイル（`docs/`、`openspec/`、`benchmark/`、`.github/`、`wrangler.site.jsonc`、`src/worker.js`）、ルート設定（`rssspool.json`、`custom.css`）、生成物（`dist/`）、シークレット（`.env*`、`.dev.vars*`）は含まない。

## 初期化で作成されるプロジェクト構成

`rssspool init <directory>` は、指定したディレクトリが存在しないか空である場合に限り次の 5 ファイルを作成する。通信や `npm install` は自動実行せず、次の実行手順を表示する。

- `package.json`：`private: true`、`dependencies.rssspool` に CLI と同じ版、`scripts.preview` に `"rssspool preview"` を記載（URL をシェルコマンドへ埋め込まない）
- `rssspool.feed.json`：公開 RSS URL を `{"rssUrl": "..."}` として保存し、外観設定と分離
- `rssspool.json`：空の外観設定（`{}`）
- `custom.css`：空の追加スタイルシート
- `.gitignore`：`node_modules/`、`/dist/`、`/.rssspool-*/`、`.wrangler/`、`/.dev.vars*`、`/.env*`

## リポジトリ外での再現検証手順

以下の手順は Cloudflare 認証や npm 公開なしで、実際の tarball から導入・初期化・プレビュー・失敗時保持までを検証する。作業後は一時ディレクトリを削除する。

### 1. 一時ディレクトリの作成と tarball 生成

リポジトリ直下で実行し、tarball をリポジトリ外へ出力する。

```bash
WORK_DIR="$(mktemp -d)"
TARBALL_NAME="$(npm pack --pack-destination "$WORK_DIR" | tail -n 1)"
TARBALL="$WORK_DIR/$TARBALL_NAME"
tar -tzf "$TARBALL" | sort
```

期待結果：前節の 11 ファイルのみが含まれ、テスト・開発用資料・シークレット・生成物が含まれない。

### 2. 空の環境での CLI 導入と基本確認

```bash
mkdir "$WORK_DIR/runner"
printf '{"name":"runner","private":true}\n' > "$WORK_DIR/runner/package.json"
(cd "$WORK_DIR/runner" && npm install "$TARBALL")
(cd "$WORK_DIR/runner" && npx --no-install rssspool --help)
(cd "$WORK_DIR/runner" && npx --no-install rssspool --version)
```

期待結果：外部認証なしで英語の使用方法と `package.json` と同じバージョンが表示される。

### 3. 合成 RSS サーバーの起動

別ターミナル（またはバックグラウンド）で、ローカル専用の合成 RSS を返す簡易 HTTP サーバーを起動する。

```bash
node -e '
import { createServer } from "node:http";
const xml = `<rss version="2.0"><channel><title>Sample Show</title><description>Synthetic feed.</description><item><guid>ep-1</guid><title>Episode 1</title><description>First notes.</description><pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate><enclosure url="https://example.org/1.mp3"/></item><item><guid>ep-2</guid><title>Episode 2</title><description>Second notes.</description><pubDate>Fri, 02 Jan 2026 00:00:00 GMT</pubDate><enclosure url="https://example.org/2.mp3"/></item></channel></rss>`;
const server = createServer((_, res) => { res.statusCode = 200; res.end(xml); });
server.listen(18765, "127.0.0.1", () => console.log("http://127.0.0.1:18765/feed.xml"));
'
```

### 4. 番組プロジェクトの初期化と上書き防止確認

```bash
(cd "$WORK_DIR/runner" && npx --no-install rssspool init "$WORK_DIR/demo-show" --rss "http://127.0.0.1:18765/feed.xml")
ls -la "$WORK_DIR/demo-show"
```

期待結果：`package.json`、`rssspool.feed.json`、`rssspool.json`、`custom.css`、`.gitignore` が作成され、`cd`・`npm install`・`npm run preview` の案内が表示される。同じディレクトリへ再度 `init` を実行すると非ゼロで終了し、既存ファイルは変更されない。

### 5. 依存導入とプレビュー生成・設定反映・失敗時保持

公開前はレジストリに当該版が存在しないため、`--no-save` 付きで tarball を導入して `npm run preview` を実行する。

```bash
(cd "$WORK_DIR/demo-show" && npm install --no-save "$TARBALL")
(cd "$WORK_DIR/demo-show" && npm run preview)
ls -la "$WORK_DIR/demo-show/dist"
```

期待結果：`dist/index.html`、`dist/episodes/*.html`、`dist/style.css`、`dist/.rssspool` が生成され、ブラウザで開く場所が案内される。

続けて設定と CSS の反映を確認する。

```bash
printf '{"title":"Custom Title","accentColor":"#245abc","podcastLabel":"DEMO","episodesPerPage":1}\n' > "$WORK_DIR/demo-show/rssspool.json"
printf 'h1 { letter-spacing: 0.02em; }\n' > "$WORK_DIR/demo-show/custom.css"
(cd "$WORK_DIR/demo-show" && npm run preview)
ls -la "$WORK_DIR/demo-show/dist"
```

期待結果：`dist/index.html` と `dist/page-2.html` が生成され、表示名・ラベル・アクセント色・追加 CSS が反映される。

続けて不正設定時の出力保持を確認する。

```bash
cp "$WORK_DIR/demo-show/dist/index.html" "$WORK_DIR/before-index.html"
printf '{"accentColor":"invalid"}\n' > "$WORK_DIR/demo-show/rssspool.json"
(cd "$WORK_DIR/demo-show" && npm run preview) || true
cmp "$WORK_DIR/before-index.html" "$WORK_DIR/demo-show/dist/index.html"
```

期待結果：`npm run preview` は非ゼロで終了し、既存の `dist/index.html` はバイト単位で保持される。

### 6. 後片付け

合成 RSS サーバーを停止し、一時ディレクトリを削除する。

```bash
rm -rf "$WORK_DIR"
```

## 検証記録（Step 15）

- 検証環境：Node.js 24.24.0 / npm 11.21.3（Linux）
- tarball：`rssspool-1.0.0.tgz`（11 ファイル、検証時のコミット `3ef7631`）
- 実 tarball をリポジトリ外の一時ディレクトリに展開・導入し、`--help`、`--version`、`init`、既存ディレクトリ上書き拒否、`npm run preview`、`rssspool.json`・`custom.css` 反映、不正設定および HTTP 500 時の既存 `dist/` 保持、一時ディレクトリ削除までを確認した。
- 自動テスト：`npm test`（49 件）、`npm run test:workers`（67 件：ベンチマーク 2 件＋サイト 65 件）、`npm run pagination:verify`（1 件）、`openspec validate --all --strict`（6 件）がすべて成功した。
- 統合後、Linux の疑似端末から Ctrl+D と Ctrl+C を個別に送り、いずれも終了コード 1 で停止し、初期化先が残らないことを確認した。正常な URL の入力では終了コード 0 で番組プロジェクトが作成された。
