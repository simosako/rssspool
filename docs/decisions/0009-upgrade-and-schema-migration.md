# ADR 0009: デプロイ済み環境のアップグレードとスキーママイグレーション方針

## Status

Accepted（実機疎通検証完了） — Step 21（`add-upgrade-workflow`）で実装、ローカル・`workerd`・クリーン環境 tarball 検証、および Cloudflare 実機での公開済み `rssspool@1.0.0` → Step 21 tarball アップグレード疎通検証を完了（[検証記録](../step21-verification.md)）。実際の `v1 → v2` スキーマ移行の実機検証は `v2` 未定義のためローカル `workerd` 検証のみ。

## Context

RssSpool v1.0.0 は設定と本体コードを分離し、`npm run deploy` ごとに Worker を再バンドルして Cloudflare へ反映する。しかし長期運用では、Node.js のメジャー更新、Cloudflare CLI（`cf`）や Workers の `compatibility_date` 更新、Durable Object SQLite のスキーマ変更が発生する。

現行 v1.0.0 には次の課題がある。

1. `init` で番組プロジェクトの `package.json` に `"cf": "1.4.0"` を単一固定で書き出しており、`rssspool` だけを npm 更新しても `cf` やプロジェクト足場（`scripts`・`.gitignore`）が追従しない。
2. クラウド上で稼働中の Worker 版・互換日・DO SQLite スキーマ版を確認する手段がなく、不可逆なスキーマ移行を伴う更新や誤ダウングレードをデプロイ前に判定できない。
3. DO SQLite のスキーマ管理が `CREATE TABLE IF NOT EXISTS` ベースであり、複数バージョンを飛び越えた更新（例: `v1 → v2 → v3`）を体系的に扱う仕組みがない。

## Decision

1. **`rssspool upgrade` コマンドの導入**
   - 番組プロジェクト内で Node.js 要件確認、プロジェクト足場（`package.json` の推奨 `cf` レンジ・`scripts`・`.gitignore`）の非破壊同期、必要に応じた依存再導入の案内・実行、事前診断・ビルド確認、クラウドへの再デプロイを一貫して進める `rssspool upgrade`（`npm run upgrade`）を提供する。
2. **`cf` 依存のレンジ管理（方式 2A）**
   - `cf` は引き続き番組プロジェクトの依存として保持し、`rssspool` の直接依存には統合しない（ローカル `preview` 試用時の軽量さを維持するため）。
   - `init` と `upgrade` が書き出す `cf` バージョンは単一固定ではなくパッチ追従レンジ（`~1.4.0`）とし、`rssspool` 内部では「許容レンジ（`1.4.x`）」と「新規導入・更新時の推奨指定（`~1.4.0`）」を分離して外部依存なしに判定する。
3. **クラウド実行状態の正本を認証付き `GET /publish` に統一（ローカルキャッシュなし）**
   - Worker の認証付き `GET /publish` 応答に `workerBuildId`・`publisherBuildId` に加えて `rssspoolVersion`・`compatibilityDate`・`doSchemaVersion`（DO SQLite の `schema_version` テーブルの実スキーマ版）・`targetSchemaVersion`・`r2Format`・`schemaCompatible` を含める。
   - CLI は `doctor`・`deploy`・`upgrade` の都度、認証付き `GET /publish` からクラウドの実状態を取得する。ローカルの `.rssspool-state/deploy.json` に `compatibilityDate` や `doSchemaVersion` をキャッシュせず、二重管理によるズレを防ぐ。
   - v1.0.0 の既存 Worker（拡張フィールド未返却）に対しては、`doSchemaVersion = 1`・旧版扱いとして後方互換に解釈する。`GET /publish` に到達できない既存環境（通信障害・トークン再発行中など）では、不可逆なスキーマ移行があり得る前提で安全側に確認または停止する。
4. **DO SQLite の専用 1 行テーブル `schema_version` による順方向ステップマイグレーションと 2 段階制御**
   - Cloudflare Durable Objects の SQLite には外部から直接 SQL 接続できないため、マイグレーションの SQL 実行本体は DO 側（Worker バンドル内）に置き、事前確認と制御を CLI 側が担う。
   - 実 `workerd` 検証において、Cloudflare Durable Objects の SQLite ランタイムでは `PRAGMA user_version` が SQLite authorizer により `Error: not authorized: SQLITE_AUTH` となる制約を確認したため、既存の `feed` / `published_style` と統一感のある専用 1 行テーブル `schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL)` でスキーマ版を管理する（現行 v1.0.0 互換スキーマを `1` と定義し、テーブル未存在時は `0` 扱い）。
   - 起動時の `ctx.blockConcurrencyWhile()` 内で `currentVersion -> currentVersion + 1 -> ... -> targetSchemaVersion` を 1 ステップずつ `storage.transactionSync()` で原子的・冪等に適用し、パラメータバインド付き `INSERT OR REPLACE INTO schema_version VALUES (1, ?)` で更新する。
   - `deploy` および `upgrade` は Worker をアップロードする前にクラウドの実 `doSchemaVersion` と新ビルドの `targetSchemaVersion` を比較し、スキーマ版が上がる場合は不可逆（ロールバック不可）である旨を明示して確認を求める（非対話実行では `--allow-schema-upgrade` なしに実行せず、`--yes` のみでも停止する）。
5. **逆マイグレーション非提供とダウングレード保護（フェイルクローズ）**
   - 逆マイグレーション（`v2 → v1`）は提供しない。
   - CLI はクラウドの実 `doSchemaVersion` が新ビルドの `targetSchemaVersion` より新しい場合、`--yes` や `--allow-schema-upgrade` の有無にかかわらずアップロード前にエラーで停止する。
   - DO 側でも起動時・RPC 実行時の読み取り専用チェック（`sqlite_master` で `schema_version` 存在確認後に参照）で `version > targetSchemaVersion` を検知した場合は、SQLite へ一切書き込まずすべての書き込み・公開処理を拒否（HTTP 426、構造化ログ `schema_downgrade_rejected`）する。R2 からの静的サイト配信（`serve`）は DO に依存しないため、公開中のサイト閲覧は継続する。

## Alternatives Considered

- **`PRAGMA user_version` でスキーマ版を管理する案**: 実 `workerd` 検証で Cloudflare DO SQLite が `Error: not authorized: SQLITE_AUTH` で拒否することを確認したため不採用とし、専用 1 行テーブル `schema_version` 方式を採用した。
- **`cf` を `rssspool` の直接依存に含める（方式 2B）**: `npm install rssspool@latest` だけで `cf` も揃うが、ローカル `preview` のみを試す利用者にも `cf`（`workerd` 含む約 226 MB）が入るため見送る。
- **R2 に `deploy.json` 相当のバージョンメタを置く／ローカル `deploy.json` にキャッシュする**: DO SQLite の実状態との二重管理になり整合が崩れやすい。`GET /publish` の都度取得は 1 操作 1 リクエストであり無料枠への影響は無視できるため、認証付き `GET /publish` を唯一の正本とする。
- **デプロイ後に CLI から明示的 `POST /migrate` を叩く方式**: 途中失敗時に「新 Worker コード・旧 DB スキーマ」の中途半端な状態が本番に残り、15 分 Cron との競合防止ガードが全処理に波及して複雑になるため見送る。
- **マイグレーション専用の別 Worker に一時差し替える方式**: 差し替え中の本番停止リスクと DO バインディング誤操作リスクが大きいため採用しない。
- **GitHub Actions 自動デプロイを先行実装する**: CI 自動化では「不可逆なスキーマ移行を伴う更新を自動デプロイせず安全に止める契約」が前提となるため、アップグレード基盤を先行し、GitHub Actions 運用オプションは後続のバックログとする。

## Consequences

- v1.0.0 の利用者は既存データを保持したまま v1.1 以降へ無停止で移行でき、将来のスキーマ変更やランタイム更新でも安全な事前確認とダウングレード防止が機能する。
- 新規 DO 作成時は `schema_version` が現行版で初期化され、既存 v1.0.0 DO（`schema_version` 未存在かつ既存テーブルあり）は初回起動時に安全に `version = 1` へ正規化される。
- `upgrade` でプロジェクトの `package.json` と `.gitignore` を更新するため、利用者の独自フィールドや独自スクリプトを壊さない非破壊なマージと、`--dry-run` による差分確認を提供する。

## Verification

- ローカル単体・結合テスト: `npm test` 104 件通過（実 `workerd` バンドルでの認証付き `GET /publish`・`cf` レンジ判定・クラウド状態取得・スキーマ移行ゲート・`rssspool upgrade`・英日辞書整合を含む）。
- Workers / DO SQLite 実動作検証: `npm run test:workers` 83 件通過（`schema_version` 未存在の v1.0.0 正規化、`v1 → v2 → v3` 多段移行と途中失敗ロールバック・再起動冪等性、誤ダウングレード時の無書き込み・HTTP 426・`schema_downgrade_rejected` ログおよび R2 静的配信継続を含む）、`npm run pagination:verify` 1 件通過。
- 配布物・クリーン環境検証: `npm pack --dry-run`（18 ファイル構成、新規外部依存なし）およびリポジトリ外の `/tmp` クリーン環境で v1.0.0 形式プロジェクトに対する `upgrade --dry-run`・足場同期・`doctor`・`deploy --dry-run` を確認。
- Cloudflare 実機検証: 公開済み `rssspool@1.0.0`（npm レジストリ版）から Step 21 tarball（`a4c760a`）へのアップグレード疎通を実施し、v1.0.0 からの後方互換 `GET /publish` 読み取り、`upgrade --dry-run` 無変更、`upgrade --yes` 後の `cf: "~1.4.0"`・独自スクリプト保持・拡張 `GET /publish`（`doSchemaVersion: 1` / `targetSchemaVersion: 1` / `r2Format: 2` / `schemaCompatible: true`）・`.rssspool-state/deploy.json` 非キャッシュ・過去回保持・`npm run sync`・Cron 維持・完全撤去を確認した（[検証記録](../step21-verification.md)）。
- 未検証範囲: 現行スキーマ版が `1` のため、実際の `v1 → v2` スキーマ移行および HTTP 426 ダウングレード拒否はローカル `workerd` 検証のみ。macOS / Windows、OAuth 対話ログイン、レジストリ公開済み Step 21 以降パッケージ経由の直接更新は未検証。
