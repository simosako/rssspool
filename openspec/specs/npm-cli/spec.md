# npm-cli Specification

## Purpose

配信者が開発用リポジトリを取得せず、npm 配布物から独立した番組プロジェクトを作り、Cloudflare の認証なしで公開前の表示を確認できるようにする。

## Requirements

### Requirement: npm から実行できる CLI

Node.js 24 で配布物をインストールすると rssspool コマンドを実行できること（SHALL）。配布ファイルを明示し、ライセンスと第三者通知を含め、秘密情報、開発用資料、テスト、生成物を除外する（MUST）。

#### Scenario: 配布物の確認

- **WHEN** 空の環境で npm pack の出力をインストールして --help と --version を実行する
- **THEN** 外部サービスの認証なしに使用方法とパッケージのバージョンを確認できる

### Requirement: 番組プロジェクトの初期化

rssspool init <directory> は公開 RSS URL を対話入力または --rss で受け取り、指定先に独立したプロジェクトを作成する（SHALL）。既存のファイルを上書きしてはならない（MUST）。

#### Scenario: 新しい番組

- **WHEN** 新しいディレクトリ名と公開用の HTTP または HTTPS URL を渡す
- **THEN** 自身と同じ版の rssspool を依存に持つ非公開 package.json、RSS 設定、rssspool.json、custom.css、.gitignore が作られ、依存導入とプレビューの手順が表示される

#### Scenario: 無効な入力

- **WHEN** 既存の非空ディレクトリ、認証情報を含む URL、不正な URL、非対話での入力不足のいずれかを検出する
- **THEN** 既存データを変更せず、秘密を表示せずに非ゼロで終了する

### Requirement: 利用者の設定でのプレビュー

生成先で依存を導入後、npm run preview は利用者の設定と CSS で静的サイトをローカル生成する（SHALL）。公開やクラウド認証は不要とする。

#### Scenario: 表示の確認

- **WHEN** 正常な RSS でプレビューする
- **THEN** dist/index.html と各回、CSS を生成し、ブラウザで開く場所を案内する

#### Scenario: 再生成失敗

- **WHEN** 設定不正、取得・解析失敗、管理外の既存出力を検出する
- **THEN** 非ゼロで終了し、既存出力と利用者の設定を保つ
