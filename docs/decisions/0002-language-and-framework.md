# ADR 0002: JavaScript と Hono JSX

## Status

Proposed — 開発言語は JavaScript。Hono JSX は Step 0 で適合性を検証する。

Step 0 の[結果](../step0-results.md)では合成入力から Hono JSX で 5,000 件のページ生成を確認したが、実 RSS の安全性や CPU・メモリの十分な評価は未完了のため Proposed を維持する。

## Context

RSS 取得、同期、静的 HTML 生成を同じ実行環境で扱いたい。標準テーマを部品単位で保守し、ブラウザに送る JavaScript を小さくしたい。

## Decision

JavaScript で実装し、DO 内で Hono JSX を使って HTML を生成する案を検証する。標準テーマは共通レイアウト、一覧、各回、プレイヤーを分ける。CSS カスタムプロパティと通常の CSS を使い、再生にはブラウザ標準の音声プレイヤーを優先する。

## Alternatives Considered

- TypeScript：型検査は有用だが、開発言語には JavaScript を選択した。
- Go / Rust：単体 CLI の配布には向く。DO と同じ環境で生成処理を共有する際のビルドや連携が増える。
- Astro：静的ページ生成に適しているが、外部ビルド環境へのデータ受け渡しが必要になる。
- 軽量テンプレートエンジン：JSX の負荷やビルド要件が合わない場合の候補。

## Consequences

JSX の変換と実行環境の互換性を確認する。RSS 由来の HTML は安全な要素と URL を選別し、通常のテキストと区別して扱う。

## Open Questions

ページごとの CPU 使用量、依存パッケージのサイズ、ローカルでのプレビュー方法を検証する。

## References

- [Hono JSX](https://hono.dev/docs/guides/jsx)
- [ADR 0005: 静的サイト生成](0005-static-site-generation.md)
