# Spec Delta

## ADDED Requirements

### Requirement: トップと各回の共有用メタデータ

ローカル生成と Cloudflare 公開で、各公開ページの静的 HTML の head にページ固有の Open Graph と X 向けのカード情報を重複なく出力する（MUST）。

#### Scenario: 番組トップの共有
- **WHEN** 表示名、番組紹介文、番組カバーがあるトップを生成する
- **THEN** og:title と og:site_name は表示名、og:type は website、og:description は紹介文の要約、og:image は番組カバーの URL になる
- **AND** twitter:card は summary となり、twitter:title、twitter:description、twitter:image は対応する Open Graph の値と一致する

#### Scenario: 各回の共有
- **WHEN** 概要欄に文言付きリンクと改行がある回を生成する
- **THEN** 共有タイトルは「各回のタイトル | 表示用の番組名」、og:site_name は表示用の番組名、og:type は article となる
- **AND** 両形式の説明にはその回の本文とリンクの表示文言を使い、空白と改行をまとめて最大 200 Unicode コードポイントに収める。本文や再生リンクは変えない

#### Scenario: 各回の共有画像の選択
- **WHEN** 各回の RSS item に有効な `itunes:image` の href がある
- **THEN** 番組カバーの有無にかかわらず、その URL を og:image と twitter:image に使い、トップと各回の本文・ナビゲーションの画像は変更しない
- **WHEN** 各回の画像が未指定、または認証情報を含まない HTTP・HTTPS の絶対 URL として無効である
- **THEN** 両方のタグに有効な番組カバーを使い、番組カバーも使えない場合は両方の画像タグを省略する

#### Scenario: 欠落した情報と信頼できない入力
- **WHEN** 説明が空で、利用可能なカバーがなく、タイトルに引用符やタグに見える文字列がある
- **THEN** 両形式の説明と画像の項目を省略し、タイトルは属性値として安全に出力する。新しい要素やイベント属性を作らない

#### Scenario: 既存サイトへの適用と更新
- **WHEN** 個別画像を保存していない旧版から更新し、RSS の内容が変わっていない
- **THEN** RSS 本文を再取得して掲載中の各回の画像を反映する。掲載外の公開回は保存済みの個別画像があれば保持し、なければ番組カバーに切り替える。非公開回は公開されない
- **AND** 以後、一つの回の説明だけ、または個別画像の追加・変更・削除だけで共有情報が変われば、その回の HTML だけを再生成する。削除時は番組カバーに戻し、利用できなければ画像タグを省略する
