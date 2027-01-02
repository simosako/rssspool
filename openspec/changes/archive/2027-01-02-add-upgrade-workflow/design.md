# Design

## Context

See [proposal.md](proposal.md) for motivation and scope. 関連する設計判断は [ADR 0009](../../../docs/decisions/0009-upgrade-and-schema-migration.md) および [ADR 0007](../../../docs/decisions/0007-deployment-and-configuration.md) に記録している。

現行 v1.0.0 の前提と制約：
- `initProject`（[src/commands.js](../../../src/commands.js)）は番組プロジェクトの `package.json` に `"cf": "1.4.0"`（単一固定）と `preview` / `doctor` / `deploy` / `sync` の 4 スクリプトを書き出す。
- `resolveLocalCf`（[src/cloudflare.js](../../../src/cloudflare.js)）はローカルの `node_modules/cf` の存在とバージョンを読むが、互換レンジ比較を行っていない。
- `buildWorkerBundle`（[src/worker-build.js](../../../src/worker-build.js)）は `workerCompatibilityDate` と `buildId` を持つが、`rssspoolVersion` や `compatibilityDate` を Worker ランタイムへ渡していない。
- `GET /publish`（[src/worker-core.js](../../../src/worker-core.js)）は認証後に `{ workerBuildId, publisherBuildId }` のみを返す。
- `Publisher` Durable Object のコンストラクタは `CREATE TABLE IF NOT EXISTS` のみでスキーマ初期化しており、スキーマ版管理テーブルを持たない。
- Cloudflare Durable Objects の SQLite は外部プロセスから直接接続できないため、マイグレーション SQL の実行本体は DO 側に置く必要がある。

## Goals / Non-Goals

**Goals:**
- v1.0.0 既存の Cloudflare 環境（Worker・DO SQLite・R2）と番組プロジェクトを壊さずに、将来の Node.js・`cf`・Workers 互換日・DO スキーマ変更へ安全に追従できる基盤を整える。
- クラウド稼働版の正本を認証付き `GET /publish` に統一し、ローカル `.rssspool-state/deploy.json` との二重管理・キャッシュ不整合を排除する。
- v1 のままの現時点でも、複数ステップ移行（`v1 → v2 → v3`）・途中失敗ロールバック・誤ダウングレード拒否が確実に機能することを自動テスト（テスト用マイグレーション注入）で証明する。
- 新規外部依存パッケージを追加しない（YAGNI）。

**Non-Goals:**
- 逆マイグレーション（`v2 → v1`）の提供。
- 今回の Change での実テーブルスキーマ変更（v1.0.0 互換スキーマを `version = 1` として基盤化する）。
- GitHub Actions ワークフロー雛形の提供（ロードマップ後続バックログ）。
- 外部 npm レジストリや Cloudflare 公式 API への最新版照会（アイデア 5、ロードマップ後続バックログ）。

## Decisions

### 1. `cf` のバージョンレンジ指定と軽量比較（`src/cloudflare.js`）
- `pinnedCfVersion` を置き換える（互換エクスポートが必要なら維持）形で、以下を定義する：
  - `recommendedCfRange = "~1.4.0"`（`init`・`upgrade` が `package.json` に書き込む指定）
  - `supportedCfConstraint = { major: 1, minor: 4, minPatch: 0 }`（`1.4.x` を互換として許容）
- 外部の `semver` パッケージを追加せず、`<major>.<minor>.<patch>` を解析する軽量関数 `parseSemver` / `checkCfVersionCompatibility` を実装する。
  - `major !== 1` または `minor < 4` または (`minor === 4 && patch < 0`) → **非互換エラー**（復旧手順を提示して停止）。
  - `major === 1 && minor > 4` → **未検証の上位マイナー**として警告を出しつつ、明示的な破壊が判明するまでは許容するかレンジ外とするか：安全性を優先し、`~1.4.0` と整合する **`major === 1 && minor === 4` のみを互換**（それ以外は非互換として `npm install cf@~1.4.0` または `npm run upgrade` を案内）とする。
- `node_modules/cf/package.json` の実バージョンを正とし、`package.json` の宣言レンジは `upgrade` 時の足場同期対象とする。
- **Alternatives**: `^1.4.0`（1.x マイナー全許容）は `cf` CLI の出力・フラグ仕様変化リスクが残るため `~1.4.0` を採用。`cf` の `rssspool` 直接依存化（2B）は `preview` 単体試用の導入サイズを 200 MB 超増やすため見送り。

### 2. 認証付き `GET /publish` によるクラウド状態の自己申告（`src/worker-build.js`, `src/worker-core.js`, `src/deploy.js`）
- `buildWorkerBundle` が生成するエントリから、`createPublisher` と `createWorker` に `rssspoolVersion`（`version`）と `compatibilityDate`（`workerCompatibilityDate`）を渡す。
- `Publisher` に `getStatus()` RPC を追加（既存の `getBuildId()` は v1.0.0 互換のため維持）し、次を返す：
  ```json
  {
    "buildId": "...",
    "rssspoolVersion": "1.1.0",
    "compatibilityDate": "2026-12-28",
    "doSchemaVersion": 1,
    "targetSchemaVersion": 1,
    "r2Format": 2,
    "schemaCompatible": true
  }
  ```
- `GET /publish`（認証成功時）の応答 JSON は既存フィールド `workerBuildId`, `publisherBuildId` を保ちつつ上記フィールドを統合する：
  ```json
  {
    "workerBuildId": "...",
    "publisherBuildId": "...",
    "rssspoolVersion": "1.1.0",
    "compatibilityDate": "2026-12-28",
    "doSchemaVersion": 1,
    "targetSchemaVersion": 1,
    "r2Format": 2,
    "schemaCompatible": true
  }
  ```
- CLI 側（`fetchRemotePublishStatus`）の解釈：
  - `doSchemaVersion` が正整数で返った場合はその値を使用。
  - 200 応答だが `doSchemaVersion` が欠落している場合（v1.0.0 の Worker）は `{ doSchemaVersion: 1, legacyStatus: true, schemaCompatible: true }` として後方互換に解釈。
  - ローカルの `.rssspool-state/deploy.json` には `compatibilityDate` や `doSchemaVersion` を保存しない（Single Source of Truth）。
- **Alternatives**: R2 にメタ JSON を置く案や `deploy.json` にキャッシュする案は、別 PC・CI 実行や途中失敗で実状態とズレるため不採用。`GET /publish` は手動操作あたり 1 回のみであり Free 枠（100,000 req/day）への影響は 0.01% 未満。

### 3. DO SQLite の `schema_version` テーブルによるステップマイグレーションとダウングレード拒否（`src/worker-core.js`）
- Cloudflare Durable Objects の SQLite ランタイム（`workerd`）では `PRAGMA user_version` が SQLite authorizer により `Error: not authorized: SQLITE_AUTH` で禁止されているため、既存の `feed` / `published_style` と統一感のある専用 1 行テーブル `schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL)` でスキーマ版を管理する。
- `export const currentDoSchemaVersion = 1;` とし、`createPublisher` の引数にテスト・将来拡張用の `targetSchemaVersion = currentDoSchemaVersion`、`schemaMigrations = defaultSchemaMigrations` を受け取れるようにする（既定値は本番の `v1` 定義）。
- `constructor(ctx, env)` 内で `ctx.blockConcurrencyWhile(() => this.#initializeSchema())` を実行する。
- `#initializeSchema()` の状態遷移：
  1. `sqlite_master` で `schema_version` テーブルの存在を確認する（読み取り専用）。未存在なら現在版 `current = 0`、存在すれば `SELECT version FROM schema_version WHERE id = 1` の整数値 `current` を取得する。
  2. `current > targetSchemaVersion`:
     - SQLite に一切書き込まず、`this.#schemaError = { current, target: targetSchemaVersion }` を保持して構造化ログ `schema_downgrade_rejected` を出力する。
     - 以後の `publish()`・`alarm()` は即座に拒否（`publish` RPC が `409` や未認証 `503` と混同されないよう専用エラー応答 `426` かつ構造化ログ `schema_downgrade_rejected` とする。`GET /publish` の `getStatus()` は `200` で `schemaCompatible: false`, `doSchemaVersion: current`, `targetSchemaVersion` を返し、CLI が正確に原因を判定できるようにする）。
     - R2 配信 (`serve`) は DO を呼ばないため、既存公開サイトは継続配信される。
  3. `current === 0`:
     - 既存の v1 テーブル群（`episodes`, `episode_paths`, `feed`, `published_style`, `versions`, `published_files`, `owned_keys`, `publication`＋旧 `legacy_publication` 退避）を `transactionSync` 内で `CREATE TABLE IF NOT EXISTS` し、最後に `schema_version` テーブルを作成してパラメータバインド付き `INSERT OR REPLACE INTO schema_version VALUES (1, ?)` で `1` を設定する。これにより新規 DO と既存 v1.0.0 DO（`schema_version` 未存在＝`0`）の両方がデータ無損失で `version = 1` になる。
  4. `current < targetSchemaVersion`:
     - `for (let next = current + 1; next <= targetSchemaVersion; next++)` で `schemaMigrations[next]` を取得（未定義なら即例外）。
     - 各ステップを個別の `storage.transactionSync(() => { step(sql); setSchemaVersion(sql, next); })` で実行。途中失敗時はそのステップのみ自動ロールバックされ、完了済みステップの `schema_version` は保持されるため、再起動時に残りのステップから冪等に再開できる。
  5. `setSchemaVersion(sql, version)` は `Number.isSafeInteger(version) && version >= 1` を厳格検証してから `CREATE TABLE IF NOT EXISTS schema_version ...` とパラメータバインド付き `INSERT OR REPLACE INTO schema_version VALUES (1, ?)` を実行する。
- **Alternatives**: `PRAGMA user_version` を使う案は実 `workerd` 検証で `SQLITE_AUTH` となる Cloudflare DO SQLite の制約により利用不可。デプロイ後に CLI から明示 `POST /migrate` を叩く案は、途中失敗時に「新コード・旧 DB」の中途半端な状態が本番に残り Cron との競合制御が複雑になるため不採用。

### 4. デプロイ前確認ゲートとダウングレード事前拒否（`src/deploy.js`）
- 既存 Worker が確認された `runDeploy` / `runUpgrade` において、**Worker をアップロードする前**に認証付き `GET /publish` でクラウド実状態を取得する（リダイレクト拒否・タイムアウト 15 秒・秘密マスク厳守）。
- 判定ルール：
  - `remote.doSchemaVersion > targetSchemaVersion` → **即時拒否**（`--yes`・`--allow-schema-upgrade` でも通過させない）。
  - `remote.doSchemaVersion < targetSchemaVersion` → **不可逆スキーマ移行ゲート**。`v{remote} → v{target}` の移行と逆マイグレーション不可を表示し、対話では明示確認（通常承認とは別に確認、または確認プロンプトに明示警告を含める）、非対話では `--allow-schema-upgrade` 必須（`--yes` だけでは不許可）。
  - `remote.doSchemaVersion === targetSchemaVersion` → 通常再デプロイ（バージョンや互換日に差があれば変更計画に並記）。
  - 取得失敗（通信失敗・401/503・`--rotate-publish-token` 等）→ クラウド版未確認の警告を表示。`targetSchemaVersion > 1` の場合は不可逆移行の可能性があるため上記ゲートと同じく確認／`--allow-schema-upgrade` を要求する。`targetSchemaVersion === 1` の場合は v1 より古い実稼働版は存在しないため、未確認警告を出したうえで通常の承認へ進む（クラウド側が v2 以上だった場合でも DO 側のダウングレード拒否が守る）。
- `waitForBuildPropagation`（デプロイ後の伝播確認）でも `schemaCompatible === false` を検知したら伝播成功とみなさずエラー終了する。

### 5. `rssspool upgrade` コマンド設計（`src/commands.js`, `src/deploy.js`）
- 書式: `rssspool upgrade [--domain <hostname>] [--yes] [--dry-run] [--allow-schema-upgrade] [--rotate-publish-token] [--skip-deploy]`
- 処理フロー：
  1. **Node.js 要件チェック**: `rssspool` の `package.json` の `engines.node`（例: `>=24`）と `process.versions.node` を比較。不足なら必要バージョンを示して非ゼロ終了。
  2. **プロジェクト足場差分計算**（非破壊）:
     - `package.json`: 読み込み・JSON 検証。既存キー・ユーザー定義 `scripts`・他依存を保持しつつ、`dependencies.cf` が `recommendedCfRange` と異なれば更新候補、標準 `scripts`（`preview`, `doctor`, `deploy`, `sync`, `upgrade`）のうち**未定義のものだけ**追加候補にする。
     - `.gitignore`: 既存行を保持し、不足している標準行（`node_modules/`, `/dist/`, `/.rssspool/`, `/.rssspool-*/`, `.wrangler/`, `.cloudflare/`, `/.dev.vars*`, `/.env*`, 必要なら既存 `projectGitignore` 一式）のみ追記候補にする。
  3. **`--dry-run` 時**: 足場変更サマリを表示し、既存デプロイ済みかつ `--skip-deploy` でなければ `deploy --dry-run` 相当（クラウド実状態との差分含む）を実行して終了。ファイルもクラウドも一切書き換えない。
  4. **足場適用とローカル `cf` 確認**:
     - 変更があれば `package.json`・`.gitignore` を書き込み。
     - ローカル `cf` が欠落またはレンジ外の場合：対話なら `npm install` 実行確認（または承認済みなら実行）、非対話または拒否時は `npm install` を実行してから再度 `npm run upgrade` を実行するよう案内して非ゼロ終了（外部コマンド実行はテストでモック注入可能にする）。
  5. **クラウド再デプロイ**:
     - `--skip-deploy` 指定時、または未デプロイ（`.rssspool-state/deploy.json` 不在）時はここで完了し、初回公開には `npm run deploy` を使うよう案内して終了（`upgrade` が意図せず新規クラウド資源を作らない安全設計）。
     - 既存デプロイ済みなら `runDeploy` を呼び出し（`allowSchemaUpgrade` 引き継ぎ）、クラウド実状態確認・事前診断・ビルド確認・デプロイ・伝播確認・公開まで完了する。

## Risks / Trade-offs

- **[Risk] `upgrade` による `package.json` のフォーマット差分や独自設定破壊** → JSON パース後の既存キー・独自 `scripts` を一切削除せず、インデント 2 スペース＋末尾改行で整形し、変更がない場合はファイルを書き換えない。`--dry-run` で事前確認できる。
- **[Risk] `blockConcurrencyWhile` 内のマイグレーションが長時間化または例外発生** → 1 ステップごとの `transactionSync` はスキーマ変更・軽量変換に限定し、失敗時は自動ロールバックして `schema_version` を進めない。大量データ再生成が必要な変更は既存の分割公開（Alarms）に委ねる。
- **[Risk] v1.0.0 既存環境での初回アップグレード時に `GET /publish` に拡張項目がない** → フィールド不在を `doSchemaVersion = 1, legacyStatus = true` として扱う回帰テストを必須化する。
- **[Risk] 誤って `--yes` を付けた CI が不可逆なスキーマ移行を自動実行する** → `--yes` と `--allow-schema-upgrade` を意図的に分離し、将来の GitHub Actions 自動化でもスキーマ変更時に安全停止できるようにする。

## Migration Plan

1. 既存の v1.0.0 プロジェクト利用者は `npm install rssspool@latest` の後に `npx rssspool upgrade`（一度同期後は `npm run upgrade`）を実行する。
2. `package.json` の `cf` が `"1.4.0"` → `"~1.4.0"` に更新され、`upgrade` スクリプトが追加される（`1.4.0` は `~1.4.0` の範囲内なので、その場で `npm install` なしでも再デプロイ可能）。
3. 再デプロイ時、v1.0.0 Worker の `GET /publish` は `doSchemaVersion = 1` 扱いとなり、新 Worker（`targetSchemaVersion = 1`）へ確認ゲートなしでスムーズに更新される。
4. 新 DO の初回起動時に既存の `schema_version` 未存在状態（`0` 扱い）がデータ保持のまま `1` に正規化され、以後の `doctor` / `deploy` / `upgrade` でクラウド実状態が見えるようになる。
5. 将来 `v2` スキーマが導入された際は、アップロード前に不可逆移行確認が働き、誤ダウングレード時は CLI・DO 双方で保護される。
