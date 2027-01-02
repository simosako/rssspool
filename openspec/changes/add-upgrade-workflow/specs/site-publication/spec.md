# Spec Delta

## ADDED Requirements

### Requirement: 認証付き公開状態での実行版とスキーマ版の返却

認証付き GET /publish は、ビルド識別子（workerBuildId、publisherBuildId）に加えて、現在稼働中の rssspoolVersion、compatibilityDate、r2Format、targetSchemaVersion、および Durable Object SQLite の実スキーマ版（doSchemaVersion）と互換状態（schemaCompatible）を JSON で返さなければならない（SHALL）。無認証の要求に対してこれらの内部情報を開示してはならない（MUST）。

#### Scenario: 認証付き状態取得
- **WHEN** 正しい PUBLISH_TOKEN を付与して GET /publish を要求する
- **THEN** HTTP 200 と JSON が返り、workerBuildId・publisherBuildId・rssspoolVersion・compatibilityDate・r2Format・doSchemaVersion・targetSchemaVersion・schemaCompatible を取得できる

#### Scenario: 無認証の要求
- **WHEN** 認証ヘッダなし、または誤ったトークンで GET /publish を要求する
- **THEN** 実行版やスキーマ版の情報を返さず、無認証時は通常配信経路（404）、誤トークン時は 401 で拒否する

### Requirement: Durable Object SQLite の順方向スキーマ移行とダウングレード拒否

Publisher Durable Object は SQLite の専用 1 行テーブル `schema_version` でスキーマ版を管理し（v1.0.0 互換スキーマを 1 とし、テーブル未存在時は 0 扱いとする）、起動時の排他初期化（blockConcurrencyWhile）内で現在版から目標版まで 1 版ずつ順方向に原子的・冪等にマイグレーションを実行しなければならない（SHALL）。逆マイグレーションは提供してはならない（MUST）。実スキーマ版がコードの目標スキーマ版より新しい場合（誤ダウングレード）、Durable Object は SQLite へ一切書き込まずすべての書き込み・公開処理を拒否してエラーを返さなければならず、その間も R2 に公開済みの静的サイト配信を継続しなければならない（MUST）。

#### Scenario: v1.0.0 既存データからの初回正規化
- **WHEN** `schema_version` テーブルが存在せず既存テーブルと保存済みエピソードを持つ v1.0.0 の Durable Object に新版 Worker を起動する
- **THEN** 既存のエピソード・URL 割当・同期履歴を保持したまま `schema_version` が 1 に設定され、通常どおり公開と定期同期を継続できる

#### Scenario: 複数版をまたぐ順方向ステップ移行と途中失敗からの復旧
- **WHEN** 実スキーマ版 1 の Durable Object を目標スキーマ版 3 のコードで起動する
- **THEN** v1→v2、v2→v3 の順に各ステップが個別のトランザクションで適用され、完了後に `schema_version` が 3 になる
- **AND** 途中のステップで例外が発生した場合はそのステップの変更がロールバックされて前の版に留まり、原因解消後の再起動で残りのステップから冪等に続行できる

#### Scenario: 誤ダウングレード時の書き込み拒否と公開サイト継続
- **WHEN** `schema_version` がコードの目標スキーマ版より大きい Durable Object に対して手動公開または定期同期を実行する
- **THEN** SQLite への書き込みや R2 の公開切り替えを一切行わずに拒否し、認証付き GET /publish では schemaCompatible=false と実スキーマ版を確認できる
- **AND** 公開済みサイトへの GET および HEAD 要求は R2 から引き続き正常に応答する
