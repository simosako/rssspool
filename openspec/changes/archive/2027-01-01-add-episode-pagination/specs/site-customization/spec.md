# Spec Delta

## ADDED Requirements

### Requirement: 一覧の表示件数の設定
配信者は `rssspool.json` の任意項目 `episodesPerPage` に正の安全な整数を指定して一覧を分割できる（SHALL）。ローカル生成と Cloudflare 公開で同じ検証を行う（MUST）。

#### Scenario: 省略と指定
- **WHEN** episodesPerPage を省略する
- **THEN** 従来の全件表示を維持する
- **WHEN** 25 を指定する
- **THEN** 各一覧の公開回は最大 25 件になる

#### Scenario: 変更と解除
- **WHEN** RSS が 304 を返し、件数の指定、変更または解除を行う
- **THEN** 次の公開完了時に新しい件数または全件表示を反映し、各回の URL と HTML を維持する

#### Scenario: 不正な件数
- **WHEN** 0、負数、小数、安全な整数の範囲外、文字列、真偽値、null、配列またはオブジェクトを指定する
- **THEN** episodesPerPage の設定エラーを知らせ、前回の生成物と公開版を維持する
