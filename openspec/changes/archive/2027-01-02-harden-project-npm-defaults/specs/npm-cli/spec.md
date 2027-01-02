# Spec Delta

## MODIFIED Requirements

### Requirement: 番組プロジェクトの初期化

rssspool init <directory> は公開 RSS URL を対話入力または --rss で受け取り、指定先に独立したプロジェクトを作成する（SHALL）。生成する package.json には、通常の optionalDependencies で動作する esbuild と workerd のインストールスクリプトを明示拒否する allowScripts 設定、および miniflare 配下の脆弱な ws 範囲のみを修正版へ上書きする overrides 設定を含めなければならない（SHALL）。任意の --ci github を指定した場合は GitHub Actions 運用設定もあわせて生成する（SHALL）。既存のファイルを上書きしてはならない（MUST）。

#### Scenario: 新しい番組

- **WHEN** 新しいディレクトリ名と公開用の HTTP または HTTPS URL を渡す
- **THEN** 自身と同じ版の rssspool と推奨 cf レンジを依存に持ち、esbuild・workerd を false とする allowScripts および miniflare 配下の脆弱な ws 範囲のみを修正版へ上書きする overrides を備えた非公開 package.json、RSS 設定、rssspool.json、custom.css、.gitignore が作られ、依存導入とプレビューの手順が表示される

#### Scenario: クリーン環境での安全な依存導入

- **WHEN** 初期化した番組プロジェクトで npm install（npm 11.16+ の --strict-allow-scripts を含む）および npm audit を実行する
- **THEN** esbuild と workerd に対する allowScripts 未設定警告やブロックを発生させず、miniflare 経由の ws 脆弱性（8.0.0 - 8.23.3）を解消した状態で依存を導入でき、preview と deploy --dry-run が動作する

#### Scenario: GitHub Actions 設定付きでの初期化

- **WHEN** 新しいディレクトリ名、公開用の HTTP または HTTPS URL、および --ci github を渡す
- **THEN** 標準プロジェクト一式に加えて .github/workflows/rssspool.yml、.github/dependabot.yml、および .rssspool-state/deploy.json のみ追跡を許可する .gitignore 設定が生成される
- **AND** 未デプロイ状態であることを案内し、初回ローカル公開後にクラウド対象先を反映する手順が表示される

#### Scenario: 無効な入力

- **WHEN** 既存の非空ディレクトリ、認証情報を含む URL、不正な URL、未対応の --ci 値、非対話での入力不足のいずれかを検出する
- **THEN** 既存データを変更せず、秘密を表示せずに非ゼロで終了する

### Requirement: 番組プロジェクトとクラウド環境のアップグレード

rssspool upgrade（プロジェクト内では npm run upgrade）は、Node.js 要件を検査し、番組プロジェクトの package.json（推奨 cf レンジ、標準 scripts、未設定の標準 allowScripts、未設定の標準 overrides）および .gitignore を利用者の独自設定・独自スクリプト・既存の allowScripts / overrides 指定・CSS・転送設定・状態ファイルを壊さずに同期したうえで、既存デプロイ済み環境への安全な再デプロイを一貫して提供しなければならない（SHALL）。`--dry-run` 指定時はローカルファイルおよびクラウド資源を一切変更してはならない（MUST）。

#### Scenario: 旧版プロジェクトからのアップグレード

- **WHEN** v1.0.0〜v1.3.0 形式で初期化された既存公開プロジェクト（cf が単一固定、upgrade スクリプト未定義、または allowScripts / overrides 未設定で独自スクリプトあり）で rssspool upgrade を実行する
- **THEN** 利用者の独自フィールド・独自スクリプト・設定ファイルを保ったまま package.json の cf 指定を推奨レンジへ更新し、欠落した標準 scripts・標準 allowScripts・標準 overrides と .gitignore 項目を追記する
- **AND** ローカル cf が対応レンジ内であればクラウド状態の事前確認と承認を経て再デプロイを完了する
- **AND** overrides を新たに追記し自動 npm install を実行しなかった場合は、依存反映のため npm install の実行を選択言語で案内する

#### Scenario: 利用者による既存の allowScripts や overrides 指定の尊重

- **WHEN** 利用者が既に esbuild や workerd に対する allowScripts エントリ（例: esbuild@0.28.2: true や esbuild: true）または ws に対する overrides（ルートまたは miniflare 配下）を設定済みのプロジェクトで rssspool upgrade または doctor を実行する
- **THEN** 既存の指定を上書きしたり競合する false エントリを追加したりせず、利用者の明示設定を尊重する

#### Scenario: 変更予定の事前確認（dry-run）

- **WHEN** rssspool upgrade --dry-run を実行する
- **THEN** Node.js 要件、package.json（cf・scripts・allowScripts・overrides）と .gitignore の変更予定、およびクラウド再デプロイ計画を表示し、どのファイルにも書き込まずクラウド変更も行わずに終了する

#### Scenario: 未デプロイプロジェクトまたは --skip-deploy

- **WHEN** まだ Cloudflare へデプロイしていないプロジェクト、または --skip-deploy 指定で rssspool upgrade を実行する
- **THEN** ローカルの足場同期と依存確認のみを行い、クラウドへの新規構築は開始せず次の手順を案内する

### Requirement: doctor による更新・互換性の気づき案内

npm run doctor はリソースやファイルを変更せず、ローカルの RssSpool 版・互換日・目標スキーマ版・プロジェクト足場（package.json の cf レンジ・標準 scripts・標準 allowScripts・標準 overrides および .gitignore）とクラウド稼働状態との差分、npm レジストリ上の最新安定版の有無、および稼働可能な最小 Node.js ライン使用時の注意を警告・案内として示さなければならない（SHALL）。npm レジストリへの最新版確認は短いタイムアウトかつ非致命とし、通信失敗・リダイレクト・不正応答で診断を失敗させてはならず（MUST）、CI 環境・環境変数・コマンドラインオプションで確実に抑止できなければならない（MUST）。preview・deploy・sync・upgrade は npm レジストリへ自動問い合わせを行ってはならない（MUST）。

#### Scenario: クラウド未反映更新と足場ズレの検知

- **WHEN** 公開済みプロジェクトでクラウド稼働版がローカル版より古い（または v1.0.0 旧版）、compatibilityDate がローカルビルドと異なる、未適用の DO スキーマ移行がある、または package.json（cf・scripts・allowScripts・overrides）・.gitignore の足場に更新余地がある状態で doctor を実行する
- **THEN** ローカルファイルやクラウド資源を一切変更せず、該当する差分を警告として表示し、npm run upgrade や変更履歴の確認を案内する

#### Scenario: npm 最新版の通知（パッチ／マイナー更新とメジャー更新の区別）

- **WHEN** 抑止されていない状態で doctor を実行し、npm レジストリからローカル版より新しい安定版を取得できる
- **THEN** パッチまたはマイナー更新であれば npm install rssspool@latest と npx rssspool upgrade を案内し、メジャー更新であれば破壊的変更と変更履歴・移行手順の確認を案内する
- **AND** プレリリース版やローカル版以下のバージョンは更新通知として表示しない

#### Scenario: npm 最新版確認の非致命失敗と抑止

- **WHEN** npm レジストリへの問い合わせが通信失敗・タイムアウト・リダイレクト・不正応答となる、または CI 環境・RSSSPOOL_NO_UPDATE_CHECK=1・NO_UPDATE_NOTIFIER=1・--no-update-check のいずれかが指定されている
- **THEN** 抑止時は npm レジストリへ通信せず、失敗時も doctor の終了コードを非ゼロに変えず他の診断結果を表示する

#### Scenario: 未認証時のローカル気づき導線の維持

- **WHEN** Cloudflare 未認証またはローカル cf 未導入の状態で doctor を実行する
- **THEN** ログインを開始せず非ゼロで終了しつつも、ローカルで判定できる Node.js 状況、プロジェクト足場ズレ、および抑止されていない npm 最新版チェックの結果を表示する

#### Scenario: 稼働可能な最小 Node.js ライン使用時の警告

- **WHEN** 実行中の Node.js が最小対応要件（engines.node）は満たすが推奨下限未満（稼働可能な最小ライン）である状態で doctor を実行する
- **THEN** Node.js 要件チェック自体は失敗とせず、将来の RssSpool 更新に備えて推奨 Node.js 以上への更新を促す警告を選択言語で表示する
