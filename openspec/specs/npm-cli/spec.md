# npm-cli Specification

## Purpose

配信者が開発用リポジトリを取得せず、npm 配布物から独立した番組プロジェクトを作り、Cloudflare の認証なしで公開前の表示を確認できるようにする。公開時は同じプロジェクトから Cloudflare の設定診断、初回構築、再デプロイ、手動同期を行えるようにする。

## Requirements

### Requirement: npm から実行できる CLI

Node.js 24 で配布物をインストールすると rssspool コマンドを実行できること（SHALL）。配布ファイルを明示し、ライセンスと第三者通知を含め、秘密情報、開発用資料、テスト、生成物を除外する（MUST）。

#### Scenario: 配布物の確認

- **WHEN** 空の環境で npm pack の出力をインストールして --help と --version を実行する
- **THEN** 外部サービスの認証なしに使用方法とパッケージのバージョンを確認できる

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

### Requirement: 利用者の設定でのプレビュー

生成先で依存を導入後、npm run preview は利用者の設定と CSS で静的サイトをローカル生成する（SHALL）。公開やクラウド認証は不要とする。

#### Scenario: 表示の確認

- **WHEN** 正常な RSS でプレビューする
- **THEN** dist/index.html と各回、CSS を生成し、ブラウザで開く場所を案内する

#### Scenario: 再生成失敗

- **WHEN** 設定不正、取得・解析失敗、管理外の既存出力を検出する
- **THEN** 非ゼロで終了し、既存出力と利用者の設定を保つ

### Requirement: 番組プロジェクト内での公開操作

初期化した番組プロジェクトは npm install で対応レンジの cf（例: `~1.4.0`）をローカルに導入し、doctor、deploy、sync、upgrade を npm scripts として提供する（SHALL）。グローバルの cf や Wrangler、開発用リポジトリに依存してはならない（MUST）。

#### Scenario: 配布物だけでの導入
- **WHEN** Node.js 24 と npm だけを導入した環境で初期化し、依存をインストールする
- **THEN** 認証なしで preview が動き、doctor・deploy・sync・upgrade のヘルプを確認できる
- **AND** 生成された package.json の cf 依存は単一固定ではなくパッチ追従レンジで指定される

#### Scenario: ローカル依存の欠落
- **WHEN** ローカルの cf がない状態で deploy を実行する
- **THEN** PATH 上の別の cf を実行せず、依存の復旧方法を示して非ゼロで終了する

#### Scenario: 対応レンジ外のローカル cf
- **WHEN** 対応レンジ外の cf が導入された状態で deploy、doctor、または upgrade を実行する
- **THEN** PATH 上の別の cf を実行せず、対応レンジと依存の更新方法を示して非ゼロで終了する

#### Scenario: 対応レンジ内のパッチ更新
- **WHEN** 対応レンジ内の新しいパッチ版（例: 1.4.x）のローカル cf が導入されている状態で doctor・deploy・upgrade を実行する
- **THEN** 互換なローカル cf として認識して処理を続行できる

### Requirement: 公開前の診断と確認

npm run doctor はリソースを変更せず、Node.js 要件、ローカル cf の互換性、設定、認証、対象アカウント、ゾーン、ドメイン、R2 の利用可否と必要な権限、および既存デプロイ済みかつ公開用秘密を取得できる場合は認証付き GET /publish によるクラウド稼働版とスキーマ版について、確認できた事項と未確認事項、対処方法を示す（SHALL）。deploy は変更前に対象、クラウド状態との差分、費用の注意点を示し、明示的な承認を得る（MUST）。

#### Scenario: 診断時の問題
- **WHEN** Node.js 要件不足、cf レンジ不一致、設定不正、未認証、権限不足、R2 未有効化のいずれかを検出する
- **THEN** 該当項目と解決手順を示し、ログインや契約変更を開始せず、非ゼロで終了する

#### Scenario: 既存公開環境の診断
- **WHEN** 公開済みプロジェクトでローカルの公開用秘密が利用可能な状態で doctor を実行する
- **THEN** ローカルの deploy.json のキャッシュに頼らず認証付き GET /publish から稼働中の版・互換日・DO スキーマ版を取得して表示し、クラウド資源を変更しない

#### Scenario: 対話での初回公開
- **WHEN** 未認証の利用者が deploy を開始する
- **THEN** ブラウザ認証へ案内し、対象アカウントと未使用のサブドメインを選択・入力できる
- **AND** アカウント、ホスト名、作成・更新するリソース、無料枠を超える可能性と料金の確認先を示し、承認がなければクラウドに書き込まない

#### Scenario: 自動実行
- **WHEN** 非対話で deploy を実行する
- **THEN** 環境からの CLOUDFLARE_API_TOKEN と CLOUDFLARE_ACCOUNT_ID、明示した公開先、変更承認が揃えばブラウザなしで進む
- **AND** 不足や対象の不一致があれば入力を待たず変更前に非ゼロで終了する

#### Scenario: 公開先の衝突
- **WHEN** ゾーンが対象外、既存 DNS や Worker、バケットが他用途、または対象の帰属を判定できない
- **THEN** 変更承認があっても上書きや削除をせず、競合箇所を示して停止する

### Requirement: 初回構築と再デプロイ

deploy は番組ごとに独自ドメイン、Worker、15 分間隔の Cron、SQLite 付き Publisher、非公開 R2 を構成し、番組プロジェクトの設定で公開を要求する（SHALL）。命名規則と命名入力が変わらない同一版の再実行で保存済みの過去回と既存 URL を維持する（MUST）。

#### Scenario: 初回構築
- **WHEN** 有効な公開 RSS と外観設定で新規サイトをデプロイする
- **THEN** dist がなくてもクラウドで生成され、完了後に指定した HTTPS ドメインで一覧、各回と CSS を取得でき、次の RSS 更新は定期同期で反映される

#### Scenario: 外観変更と再実行
- **WHEN** RSS から過去回が外れた後、CSS を変更して同じ版を同じ対象に繰り返しデプロイする
- **THEN** リソースが重複せず、過去回を元の URL で閲覧でき、変更した CSS と既存設定が反映される
- **AND** deploy は認証付きの読み取り専用確認で Worker と Publisher DO の双方が今回のビルドへ切り替わったことを確かめてから公開を要求し、伝播中の旧 Worker・旧 DO に対して公開成功と誤報してはならない

#### Scenario: 伝播遅延と不一致の拒否
- **WHEN** deploy 直後に Worker、Publisher DO、または更新したシークレットの伝播が完了せず、期限内に新版を確認できない、または公開要求でビルド識別子が一致しない
- **THEN** 公開処理を実行せず成功とも表示せず、POST /publish を無条件に再送せず、待機後に npm run sync を実行するよう案内して非ゼロで終了する

#### Scenario: 途中失敗
- **WHEN** 構築または更新の一部が失敗する
- **THEN** 失敗段階、作成済みの対象、復旧方法を示して非ゼロで終了し、直前の公開成功版を維持する
- **AND** 再実行では帰属を確認したリソースのみを再利用する

### Requirement: 手動同期と結果の通知

npm run sync はデプロイせず公開先の設定で認証付き同期を要求する（SHALL）。deploy と sync は公開要求の結果を区別して通知する（MUST）。

#### Scenario: 完了と受付
- **WHEN** 公開要求が 200 または 202 を返す
- **THEN** 200 なら完了と公開 URL、202 なら処理中と照合用 ID、完了の確認方法を示す

#### Scenario: 競合または失敗
- **WHEN** 409、認証拒否、設定エラー、通信失敗またはその他の失敗が発生する
- **THEN** 競合時は進行中の処理を置き換えず、いずれも成功とは表示せず、確認方法を示して非ゼロで終了する

### Requirement: 公開用の秘密情報の分離

CLI は Cloudflare の資格情報と手動同期用の秘密を分離し、秘密をコマンドライン引数、通常の設定、Git 管理対象、配布物、公開ファイル、ログや診断出力に含めてはならない（MUST）。

#### Scenario: 誤送信の防止
- **WHEN** 未登録の公開先、公開先の変更、または同期先からのリダイレクトを検出する
- **THEN** 未確認の宛先に秘密を送らず停止し、Cloudflare の API トークンを同期用に使用しない

#### Scenario: 秘密の欠落
- **WHEN** sync で公開用の秘密を取得できない
- **THEN** 無認証の公開や暗黙の秘密の再発行を行わず、復旧方法を示して非ゼロで終了する

### Requirement: サイトから独立した CLI 言語

CLI は `--lang`、環境変数 `RSSSPOOL_LANG`、OS ロケール、英語の順に操作言語を決める（SHALL）。操作言語を番組設定に書き込んだり、サイトの表示言語に使用したりしてはならない（MUST）。

#### Scenario: 優先順位
- **WHEN** 日本語の OS で RSSSPOOL_LANG=en とし、preview に --lang ja を渡す
- **THEN** CLI は日本語になり、オプションだけを外すと英語、環境変数も外すと日本語になる
- **AND** 同じ英語番組の出力はすべて同一で、設定ファイルも変わらない

#### Scenario: 未対応ロケール
- **WHEN** 環境変数が未対応で OS が日本語、またはどちらにも対応言語がない
- **THEN** 前者は日本語、後者は英語で操作できる

#### Scenario: 不正な操作言語の指定
- **WHEN** --lang に en と ja 以外の値を明示する
- **THEN** 利用可能な値を案内し、初期化や公開を開始せず非ゼロで終了する

### Requirement: CLI の案内とエラーの翻訳

RssSpool はヘルプ、init、preview、doctor、deploy、sync、upgrade、ci init の案内、対話、確認、結果、エラーと復旧手順を選択した操作言語で表示する（SHALL）。終了コード、コマンド名、設定キー、HTTP ステータス、照合用 ID と秘密情報の保護を維持する（MUST）。

#### Scenario: 初期化と公開操作
- **WHEN** 英語と日本語で初期化、診断、公開、手動同期、アップグレード、CI 設定生成を行う
- **THEN** 入力案内、足場変更内容、費用と対象の確認、スキーマ移行確認、反映待ち、公開完了と受付の区別、CI 設定の登録手順が両言語で伝わり、実行するコマンドや識別子はそのまま使える

#### Scenario: 失敗時の案内
- **WHEN** Node.js 要件不足、cf レンジ不一致、設定不正、RSS 解析失敗、認証エラー、公開先の衝突、ダウングレード拒否、スキーマ移行未承認、または CI 設定の既存ファイル衝突を検出する
- **THEN** 選択言語で原因と対処方法を案内し、どちらの言語でも秘密情報を表示せず非ゼロで終了する

### Requirement: 移行用の対応表と検証

preview はローカルにのみ episodes.csv を生成し、preview と deploy は命名規則と転送設定を検証する（SHALL）。設定ファイルと CSV を配信してはならない（MUST）。

#### Scenario: 既存サイトからの移行
- **WHEN** 認証なしで preview を実行する
- **THEN** RSS 掲載回のタイトル、公開日、非公開用キー、生成パスを CSV で照合でき、クラウドの保存履歴による差があり得る旨を確認できる

#### Scenario: 検証と再公開
- **WHEN** 不正なテンプレートや転送書式を指定する
- **THEN** ローカル出力の置換やクラウド変更の前に非ゼロ終了し、英日 CLI の選択言語で原因を示す
- **WHEN** 転送設定だけを変更して再デプロイする
- **THEN** RSS 未更新でも変更が反映される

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

### Requirement: アップロード前のクラウド状態確認とスキーマ移行ゲート

deploy および upgrade は既存 Worker を更新する前に、ローカルの .rssspool-state/deploy.json に版をキャッシュせず、認証付き GET /publish からクラウドの実状態（稼働版・互換日・DO SQLite の実スキーマ版）を都度取得して検証しなければならない（SHALL）。スキーマ版が上がる場合は不可逆（ロールバック不可）である旨を示してアップロード前に明示確認を取り、ダウングレードを検知した場合は確認フラグの有無にかかわらずアップロード前に拒否しなければならない（MUST）。

#### Scenario: 不可逆なスキーマ移行の確認ゲート
- **WHEN** クラウドの実スキーマ版が新ビルドの目標スキーマ版より古い状態で deploy または upgrade を実行する
- **THEN** Worker のアップロード前にスキーマ版の移行内容とロールバック不可である旨を表示する
- **AND** 対話で拒否された場合、または非対話で --allow-schema-upgrade が未指定（--yes のみ指定を含む）の場合はクラウドに一切書き込まず非ゼロで終了する

#### Scenario: ダウングレードの事前拒否
- **WHEN** クラウドの実スキーマ版が新ビルドの目標スキーマ版より新しい状態で deploy または upgrade を実行する
- **THEN** --yes や --allow-schema-upgrade が指定されていても Worker をアップロードせず、逆マイグレーション非提供である旨と上位版への更新方法を示して非ゼロで終了する

#### Scenario: v1.0.0 既存環境との後方互換
- **WHEN** 拡張バージョン項目を返さない v1.0.0 の Worker に対して deploy または upgrade を実行する
- **THEN** クラウドの実スキーマ版を 1 とみなして正常に判定し、同一スキーマ版なら追加のスキーマ確認を求めずに通常更新へ進める

#### Scenario: クラウド状態を確認できない既存環境
- **WHEN** 既存環境で通信失敗やトークン不一致などにより認証付き GET /publish から実状態を取得できない
- **THEN** クラウドの実版を確認できなかった旨を警告し、新ビルドがスキーマ移行を起こし得る場合は安全側に確認（非対話時は --allow-schema-upgrade なしなら停止）を要求する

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
