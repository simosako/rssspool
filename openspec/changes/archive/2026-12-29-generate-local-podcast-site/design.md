# Design

## Context

検証用パーサーは各回の画像を必須としている。実際の番組では番組カバーしかない場合もあるため、製品側では画像を任意とする。[対象範囲](../../../../docs/decisions/0001-product-scope.md)と[音源の扱い](../../../../docs/decisions/0006-media-storage.md)に従う。

## Goals / Non-Goals

**Goals:** 開発時は `npm run generate -- <RSS URL>` でサイトを生成し、`dist/index.html` を直接開いて確認できる。将来、同じ生成処理を Cloudflare の Durable Object（DO）から呼び出せるようにする。

**Non-Goals:** サーバー運用、過去回の保存、テーマ設定。今回の出力には現在の RSS に載っている回を含める。

## Decisions

### 実行環境と共通処理

RSS の取得・解析、各回の URL の決定、標準テーマによる HTML 生成を共通化する。共通処理は Node.js 固有の API や Cloudflare のストレージに依存せず、生成したページの相対パスと内容を呼び出し元に渡す。

- **Step 1（開発時）**：`npm run generate` で起動する Node.js 側のコードが、コマンドライン引数を読み、生成した HTML と共通 CSS を `dist/` に書き込む。RSS の取得・解析に成功してから出力を更新する。
- **リリース時の構成案**：Cron で起動した Worker が DO を呼び出す。DO は共通処理を直接呼び出し、メタデータを SQLite に、HTML と CSS を R2 に保存する。定期更新に配信者の PC や npm コマンドの実行は不要となる。[ADR 0003](../../../../docs/decisions/0003-cloudflare-architecture.md) の構成との統合は後続のステップで扱う。

### RSS と標準テーマ

- RSS の取得には Web 標準の `fetch`、RSS 2.0 の解析には既存の fast-xml-parser を使う。
- [ADR 0002](../../../../docs/decisions/0002-language-and-framework.md) の Hono JSX を試し、説明文はテキストとして表示する。画像と音源には HTTP(S) URL のみを使う。ブラウザ標準のプレイヤーで再生する。
- タイトルや掲載順に依存しないよう、GUID（なければ音源 URL）のハッシュを各回のファイル名に使う。ページと CSS は相対リンクで結び、プレビュー用サーバーを不要にする。

## Risks / Trade-offs

- 説明文の装飾は失われる。段落や改行の読みやすさを実例で確認する。
- GUID がなく音源 URL も変更された回は同一と判定できない。永続化を扱う Step 3 で実例に応じて見直す。
