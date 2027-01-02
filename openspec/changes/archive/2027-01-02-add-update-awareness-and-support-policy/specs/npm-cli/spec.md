# Spec Delta

## ADDED Requirements

### Requirement: doctor による更新・互換性の気づき案内

npm run doctor はリソースやファイルを変更せず、ローカルの RssSpool 版・互換日・目標スキーマ版・プロジェクト足場（package.json および .gitignore）とクラウド稼働状態との差分、npm レジストリ上の最新安定版の有無、および稼働可能な最小 Node.js ライン使用時の注意を警告・案内として示さなければならない（SHALL）。npm レジストリへの最新版確認は短いタイムアウトかつ非致命とし、通信失敗・リダイレクト・不正応答で診断を失敗させてはならず（MUST）、CI 環境・環境変数・コマンドラインオプションで確実に抑止できなければならない（MUST）。preview・deploy・sync・upgrade は npm レジストリへ自動問い合わせを行ってはならない（MUST）。

#### Scenario: クラウド未反映更新と足場ズレの検知

- **WHEN** 公開済みプロジェクトでクラウド稼働版がローカル版より古い（または v1.0.0 旧版）、compatibilityDate がローカルビルドと異なる、未適用の DO スキーマ移行がある、または package.json・.gitignore の足場に更新余地がある状態で doctor を実行する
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
