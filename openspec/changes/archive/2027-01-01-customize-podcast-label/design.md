# Design

## Context

トップの `home` は番組名の前に固定の small 要素を置き、標準 CSS が `small::before` で「●」を描く。設定変更の検出はテーマ全体、公開ファイルの再利用はファイル別の描画入力指紋で判定している。

## Goals / Non-Goals

- ひとつの設定で文言の変更と非表示に対応し、設定のない既存サイトは表示を維持する。
- 番組名、各回、OGP・X カード、ページ分割、装飾記号の個別設定は対象外。

## Decisions

1. [ADR 0007](../../../docs/decisions/0007-deployment-and-configuration.md) に沿って共通の appearance で文字列を検証し、前後の空白を除く。省略と明示的な PODCAST は同じ既定値に正規化する。非表示は空文字で表し、表示フラグとの組み合わせによる矛盾を避ける。
2. indexPage から home へ表示値を渡す。空文字なら small 要素全体を省き、表示時は JSX のテキストとして描画する。CSS や番組データを変更しない。
3. [ADR 0005](../../../docs/decisions/0005-static-site-generation.md) の差分公開を使う。既定表示では新しい項目をテーマの直列化と一覧の指紋入力に追加せず、旧版と互換にする。既定と異なる場合だけ空文字も含めてテーマと indexFingerprint に反映する。各回・CSS の指紋、共通の htmlFormat、RSS の解析形式は変えない。

## Risks / Trade-offs

- 空文字を偽値として既定値に置き換えると非表示にできない。省略と空文字を分けて描画・差分判定をテストする。
- 独自 CSS は折り返しや余白を変更できる。狭い画面の検証は標準 CSS で行う。
