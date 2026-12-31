# Spec Delta

## ADDED Requirements

### Requirement: 共有用の公開サイト URL

配信者は rssspool.json の任意項目 siteUrl に公開サイトの HTTPS オリジンを指定できる（SHALL）。ローカルと Cloudflare で同じ検証を行う（MUST）。

#### Scenario: 公開先を指定する
- **WHEN** siteUrl に https://podcast.example.com を末尾スラッシュの有無を問わず指定する
- **THEN** og:url はトップで https://podcast.example.com/ 、各回で同じオリジンと既存の各回パスからなる絶対 URL になる

#### Scenario: 未設定・変更・解除
- **WHEN** siteUrl を省略する
- **THEN** og:url だけを省略し、RSS URL や仮のホスト名で補わない
- **WHEN** RSS が未変更で siteUrl を変更または解除して再デプロイする
- **THEN** 次の公開完了時に全公開ページの og:url を一括更新または除去し、既存のサイト内リンクと各回パスは変わらない

#### Scenario: 不正な公開先
- **WHEN** 文字列以外、空文字、HTTPS 以外、認証情報、ルート以外のパス、クエリ、フラグメントを含む値を指定する
- **THEN** siteUrl の設定エラーを知らせ、前回の生成物と公開版を維持する
