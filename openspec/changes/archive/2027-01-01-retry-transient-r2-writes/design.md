# Design

## Context

[ADR 0005](../../../../docs/decisions/0005-static-site-generation.md) の版別保存と切り替え順序を維持する。

## Goals / Non-Goals

公開中の一時的な書き込み失敗を吸収する。読み取り、削除、RSS 取得、レート制限、認証失敗は対象外。

## Decisions

[公式エラー表](https://developers.cloudflare.com/r2/api/error-codes/)に従い、Workers の例外の末尾にある (10001) を厳密に判定する。書き込み単位で同じ引数を再利用し、台帳記録やバッチ全体の再実行を避ける。current も同じ版を再送し、既存の切り替え確認を維持する。再試行ログは許可した項目だけを出す。

## Risks / Trade-offs

1 操作当たり最大 1.7 秒の追加待機と 3 回の追加 PUT がある。継続障害時は従来の再開経路に戻す。実機の再測定は修正版の候補を固定して行う。
