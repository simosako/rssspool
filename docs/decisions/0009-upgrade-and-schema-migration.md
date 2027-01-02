# ADR 0009: デプロイ済み環境のアップグレードとスキーママイグレーション方針

## Status

Proposed — Step 21（`add-upgrade-workflow`）で設計・検証予定。

## Context

RssSpool v1.0.0 は設定と本体コードを分離し、`npm run deploy` ごとに Worker を再バンドルして Cloudflare へ反映する。しかし長期運用では、Node.js のメジャー更新、Cloudflare CLI（`cf`）や Workers の `compatibility_date` 更新、Durable Object SQLite のスキーマ変更が発生する。

現行 v1.0.0 には次の課題がある。

1. `init` で番組プロジェクトの `package.json` に `"cf": "1.4.0"` を単一固定で書き出しており、`rssspool` だけを npm 更新しても `cf` やプロジェクト足場（`scripts`・`.gitignore`）が追従しない。
2. クラウド上で稼働中の Worker 版・互換日・DO SQLite スキーマ版を確認する手段がなく、不可逆なスキーマ移行を伴う更新や誤ダウングレードをデプロイ前に判定できない。
3. DO SQLite のスキーマ管理が `CREATE TABLE IF NOT EXISTS` ベースであり、複数バージョンを飛び越えた更新（例: `v1 → v2 → v3`）を体系的に扱う仕組みがない。

## Decision

1. **`rssspool upgrade` コマンドの導入**
   - 番組プロジェクト内で Node.js 要件確認、プロジェクト足場（`package.json` の推奨 `cf` レンジ・`scripts`・`.gitignore`）の同期、必要に応じた依存再導入の案内・実行、事前診断・ビルド確認、クラウドへの再デプロイを一貫して進める `rssspool upgrade`（`npm run upgrade`）を提供する。
2. **`cf` 依存のレンジ管理（方式 2A）**
   - `cf` は引き続き番組プロジェクトの依存として保持し、`rssspool` の直接依存には統合しない（ローカル `preview` 試用時の軽量さを維持するため）。
   - `init` と `upgrade` が書き出す `cf` バージョンは単一固定ではなくパッチ追従レンジ（例: `~1.4.0`）とし、`rssspool` 内部では「許容レンジ」と「新規導入・更新時の推奨指定」を分離して外部依存なしに判定する。
3. **クラウド実行状態の正本を認証付き `GET /publish` に統一（ローカルキャッシュなし）**
   - Worker の認証付き `GET /publish` 応答に `workerBuildId`・`publisherBuildId` に加えて `rssspoolVersion`・`compatibilityDate`・`doSchemaVersion`（DO SQLite の実 `PRAGMA user_version`）・`targetSchemaVersion`・`r2Format` を含める。
   - CLI は `doctor`・`deploy`・`upgrade` の都度、認証付き `GET /publish` からクラウドの実状態を取得する。ローカルの `.rssspool-state/deploy.json` に `compatibilityDate` や `doSchemaVersion` をキャッシュせず、二重管理によるズレを防ぐ。
   - v1.0.0 の既存 Worker（拡張フィールド未返却）に対しては、`doSchemaVersion = 1`・旧版扱いとして後方互換に解釈する。`GET /publish` に到達できない既存環境（通信障害・トークン再発行中など）では、不可逆なスキーマ移行があり得る前提で安全側に確認または停止する。
4. **DO SQLite の順方向ステップマイグレーションと 2 段階制御**
   - Cloudflare Durable Objects の SQLite には外部から直接 SQL 接続できないため、マイグレーションの SQL 実行本体は DO 側（Worker バンドル内）に置き、事前確認と制御を CLI 側が担う。
   - DO SQLite は `PRAGMA user_version` でスキーマ版を管理し（現行 v1.0.0 互換スキーマを `1` と定義）、起動時の `ctx.blockConcurrencyWhile()` 内で `currentVersion -> currentVersion + 1 -> ... -> targetSchemaVersion` を 1 ステップずつ `transactionSync` で原子的・冪等に適用する。
   - `deploy` および `upgrade` は Worker をアップロードする前にクラウドの実 `doSchemaVersion` と新ビルドの `targetSchemaVersion` を比較し、スキーマ版が上がる場合は不可逆（ロールバック不可）である旨を明示して確認を求める（非対話実行では明示的な許可フラグなしに実行しない）。
5. **逆マイグレーション非提供とダウングレード保護（フェイルクローズ）**
   - 逆マイグレーション（`v2 → v1`）は提供しない。
   - CLI はクラウドの実 `doSchemaVersion` が新ビルドの `targetSchemaVersion` より新しい場合、アップロード前にエラーで停止する。
   - DO 側でも起動時・RPC 実行時に `PRAGMA user_version > targetSchemaVersion` を検知した場合はすべての書き込み・公開処理を拒否してエラーを返す（フェイルクローズ）。R2 からの静的サイト配信（`serve`）は DO に依存しないため、公開中のサイト閲覧は継続する。

## Alternatives Considered

- **`cf` を `rssspool` の直接依存に含める（方式 2B）**: `npm install rssspool@latest` だけで `cf` も揃うが、ローカル `preview` のみを試す利用者にも `cf`（`workerd` 含む約 226 MB）が入るため見送る。
- **R2 に `deploy.json` 相当のバージョンメタを置く／ローカル `deploy.json` にキャッシュする**: DO SQLite の実状態との二重管理になり整合が崩れやすい。`GET /publish` の都度取得は 1 操作 1 リクエストであり無料枠への影響は無視できるため、認証付き `GET /publish` を唯一の正本とする。
- **デプロイ後に CLI から明示的 `POST /migrate` を叩く方式**: 途中失敗時に「新 Worker コード・旧 DB スキーマ」の中途半端な状態が本番に残り、15 分 Cron との競合防止ガードが全処理に波及して複雑になるため見送る。
- **マイグレーション専用の別 Worker に一時差し替える方式**: 差し替え中の本番停止リスクと DO バインディング誤操作リスクが大きいため採用しない。
- **GitHub Actions 自動デプロイを先行実装する**: CI 自動化では「不可逆なスキーマ移行を伴う更新を自動デプロイせず安全に止める契約」が前提となるため、アップグレード基盤を先行し、GitHub Actions 運用オプションは後続のバックログとする。

## Consequences

- v1.0.0 の利用者は既存データを保持したまま v1.1 以降へ無停止で移行でき、将来のスキーマ変更やランタイム更新でも安全な事前確認とダウングレード防止が機能する。
- 新規 DO 作成時は `PRAGMA user_version` が現行版で初期化され、既存 v1.0.0 DO（`user_version === 0` かつ既存テーブルあり）は初回起動時に安全に `user_version = 1` へ正規化される。
- `upgrade` でプロジェクトの `package.json` を更新するため、利用者の独自フィールドや独自スクリプトを壊さない非破壊なマージと、`--dry-run` による差分確認が必要になる。
