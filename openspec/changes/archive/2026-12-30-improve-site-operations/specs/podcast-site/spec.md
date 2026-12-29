## MODIFIED Requirements

### Requirement: 各回の URL の維持
公開対象である限り、同じ GUID の回は再生成後も同じ URL で参照できるようにする（SHALL）。

#### Scenario: タイトル修正と新着追加
- **WHEN** GUID を維持してタイトルを修正し、別の回を先頭に追加して再生成する
- **THEN** 修正前の URL で新しいタイトルが表示される

## ADDED Requirements

### Requirement: 各回の非公開指定
配信者は rssspool.json の hiddenEpisodes にサイト直下からの相対パスを配列で指定し、指定した回を生成対象から除外できる（SHALL）。省略時と空配列では全回を対象にする。

#### Scenario: 先頭回を除外して再生成する
- **WHEN** 先頭回を非公開にして再生成する
- **THEN** その回の既存ファイルも一覧のリンクも残らず、再生案内は次の公開回を指す

#### Scenario: 全回が非公開
- **WHEN** 全回のパスを指定して生成する
- **THEN** 番組紹介と CSS は残り、各回へのリンクや再生案内は表示されない

#### Scenario: 不正な指定
- **WHEN** 配列以外の値、または episodes/ と小文字の16進数32桁と .html からなるパス以外を指定する
- **THEN** 設定エラーを知らせ、前回の生成物を変更しない
