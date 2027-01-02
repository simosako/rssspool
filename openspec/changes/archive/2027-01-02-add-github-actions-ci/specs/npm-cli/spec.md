# Spec Delta

## MODIFIED Requirements

### Requirement: 番組プロジェクトの初期化

rssspool init <directory> は公開 RSS URL を対話入力または --rss で受け取り、指定先に独立したプロジェクトを作成する（SHALL）。任意の --ci github を指定した場合は GitHub Actions 運用設定もあわせて生成する（SHALL）。既存のファイルを上書きしてはならない（MUST）。

#### Scenario: 新しい番組

- **WHEN** 新しいディレクトリ名と公開用の HTTP または HTTPS URL を渡す
- **THEN** 自身と同じ版の rssspool を依存に持つ非公開 package.json、RSS 設定、rssspool.json、custom.css、.gitignore が作られ、依存導入とプレビューの手順が表示される

#### Scenario: GitHub Actions 設定付きでの初期化

- **WHEN** 新しいディレクトリ名、公開用の HTTP または HTTPS URL、および --ci github を渡す
- **THEN** 標準プロジェクト一式に加えて .github/workflows/rssspool.yml、.github/dependabot.yml、および .rssspool-state/deploy.json のみ追跡を許可する .gitignore 設定が生成される
- **AND** 未デプロイ状態であることを案内し、初回ローカル公開後にクラウド対象先を反映する手順が表示される

#### Scenario: 無効な入力

- **WHEN** 既存の非空ディレクトリ、認証情報を含む URL、不正な URL、未対応の --ci 値、非対話での入力不足のいずれかを検出する
- **THEN** 既存データを変更せず、秘密を表示せずに非ゼロで終了する

### Requirement: CLI の案内とエラーの翻訳

RssSpool はヘルプ、init、preview、doctor、deploy、sync、upgrade、ci init の案内、対話、確認、結果、エラーと復旧手順を選択した操作言語で表示する（SHALL）。終了コード、コマンド名、設定キー、HTTP ステータス、照合用 ID と秘密情報の保護を維持する（MUST）。

#### Scenario: 初期化と公開操作
- **WHEN** 英語と日本語で初期化、診断、公開、手動同期、アップグレード、CI 設定生成を行う
- **THEN** 入力案内、足場変更内容、費用と対象の確認、スキーマ移行確認、反映待ち、公開完了と受付の区別、CI 設定の登録手順が両言語で伝わり、実行するコマンドや識別子はそのまま使える

#### Scenario: 失敗時の案内
- **WHEN** Node.js 要件不足、cf レンジ不一致、設定不正、RSS 解析失敗、認証エラー、公開先の衝突、ダウングレード拒否、スキーマ移行未承認、または CI 設定の既存ファイル衝突を検出する
- **THEN** 選択言語で原因と対処方法を案内し、どちらの言語でも秘密情報を表示せず非ゼロで終了する

## ADDED Requirements

### Requirement: GitHub Actions 運用設定の生成

rssspool ci init [--force] [--dry-run] は、既存のローカル単独運用に影響を与えずに、プライベートリポジトリ前提の自己完結ワークフロー（.github/workflows/rssspool.yml）、Dependabot 設定（.github/dependabot.yml）、および .rssspool-state/deploy.json のみ追跡を許可する .gitignore 設定を生成しなければならない（SHALL）。--force 未指定時は既存 CI ファイルを上書きしてはならず、--dry-run 指定時はどのファイルにも書き込んではならない（MUST）。

#### Scenario: 初回デプロイ済みプロジェクトへの CI 設定追加
- **WHEN** 初回ローカルデプロイ済みの番組プロジェクトで rssspool ci init を実行する
- **THEN** .rssspool-state/deploy.json から hostname と accountId を読み取って .github/workflows/rssspool.yml の env へ転記し、.github/dependabot.yml を生成し、.gitignore に .rssspool-state/deploy.json のみ追跡許可する例外を非破壊追記する
- **AND** 手動登録が必要な GitHub Secrets（CLOUDFLARE_API_TOKEN と RSSSPOOL_PUBLISH_TOKEN の 2 件）とブラウザ手順・任意の gh 手順を秘密値を出力せずに案内する

#### Scenario: 既存 CI ファイルの保護と上書き・事前確認
- **WHEN** 既に .github/workflows/rssspool.yml または .github/dependabot.yml が存在する状態で --force なしで rssspool ci init を実行する
- **THEN** 既存ファイルを変更せず --force の案内を示して非ゼロで終了する
- **WHEN** --dry-run を指定して rssspool ci init を実行する
- **THEN** 作成・更新予定の内容を表示し、どのファイルにも書き込まずに終了する

#### Scenario: 生成ワークフローの安全ガードと運用動作
- **WHEN** 生成された .github/workflows/rssspool.yml と .gitignore を検査する
- **THEN** 公開リポジトリでの実行拒否ガード、最小権限（contents: read）、排他制御（concurrency）、Secrets 不要の PR 事前検証、main push 時の自動デプロイ（不可逆スキーマ移行時は安全停止）、および workflow_dispatch の action・allow_schema_upgrade 入力を備えている
- **AND** .rssspool-state/deploy.json は Git 追跡対象になり、.rssspool-build-*・.rssspool-secrets-*・.rssspool-state 内の他ファイルおよび .rssspool/ は引き続き Git 除外される
