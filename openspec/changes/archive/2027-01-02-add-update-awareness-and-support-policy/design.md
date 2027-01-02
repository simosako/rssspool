# Design

関連 ADR: [ADR 0011: 更新・非推奨の気づき導線とサポート方針](../../../docs/decisions/0011-update-awareness-and-support-policy.md) / [ADR 0009: デプロイ済み環境のアップグレードとスキーママイグレーション方針](../../../docs/decisions/0009-upgrade-and-schema-migration.md)

## Context

動機と要件は [proposal.md](proposal.md) および [specs/npm-cli/spec.md](specs/npm-cli/spec.md) を参照。

現行の `runDoctor`（`src/deploy.js`）は `inspectPreflight` を呼び出し、Node.js 下限（`>=24`）、設定、`cf` 互換、認証、アカウント、ゾーン、R2、既存リソース、認証付き `GET /publish` を検査している。しかし次の制約とギャップがある。

- `handleDoctorCommand`（`src/commands.js`）は現在 `runDoctor` へパッケージのローカル版（`version`）や標準足場定義（`standardProjectScripts`, `projectGitignoreLines`）を渡していない。
- `inspectPreflight` は `cf` 未導入や未認証の時点で早期 return するため、後続で追加するチェックを後ろに置くと未認証利用者に届かない。
- 既存の `test/deploy.test.js`・`test/cli.test.js` では `fetchImpl` が `GET /publish` のモックとして使われており、npm レジストリ問い合わせが同じ `fetchImpl` に混線すると既存テストの呼び出し回数検証やオフライン動作に影響する。

## Goals / Non-Goals

**Goals:**
- 新規外部依存ゼロ、`package.json` の配布物構成（19 ファイル）維持のまま、`doctor` にローカル・クラウド差分警告、足場ズレ警告、非致命・抑止可能な npm 最新版チェック、Node.js 最小ライン警告を組み込む。
- 既存の `doctor`・`deploy`・`sync`・`upgrade`・`preview` の終了コード・非対話契約・秘密保護を維持する。
- 英日バイリンガルでサポート対象バージョンと互換性・非推奨・ランタイム方針を明文化する。

**Non-Goals:**
- `preview` / `deploy` / `sync` / `upgrade` での自動 npm レジストリ問い合わせやバックグラウンド更新通知キャッシュファイルの作成。
- Node.js の奇数版（非 LTS）判定や各 LTS の EOL 日付テーブルのコード保持。
- `.github/workflows/rssspool.yml` のテンプレート差分検知および `hiddenEpisodes` 旧パス形式の非推奨警告（YAGNI により見送り）。

## Decisions

### 1. Semver 比較と Node.js 2 段下限判定（`src/cloudflare.js`）

- `compareSemver(a, b)` を `src/cloudflare.js` に追加し、既存の `parseSemver` を用いて安定版（`prerelease === null`）同士の大小比較と更新種別（`major` / `minor` / `patch`）判定を外部依存なしで行う。
- `recommendedNodeRange = ">=24"` を `src/cloudflare.js` に定数として定義し、`checkNodeVersionCompatibility(nodeVersion, requiredRange = ">=24", { recommendedRange = recommendedNodeRange } = {})` の戻り値に `atMinimumWarning`（`ok === true` かつ `recommendedRange` を満たさない場合に `true`）と `recommended` を追加する。
- 現在（2027-01 時点）は `engines.node`・`recommendedNodeRange` ともに `>=24` のため、Node.js 24 利用者へ不要な警告は出ない。将来 `recommendedNodeRange` を `>=26` へ引き上げたタイミングで、`>=24` のまま稼働可能な最小ライン（Node 24）利用者へ即座に警告が発動する。テストでは `recommendedNodeRange: ">=26"` を注入して 3 パターン（`<24` エラー、`24` 警告、`26` 警告なし）を検証する。

### 2. ローカル・クラウド差分および足場ズレ検知（`src/deploy.js`, `src/commands.js`）

- `handleDoctorCommand` から `runDoctor` へ `version: await readPackageVersion()`, `standardScripts: standardProjectScripts`, `gitignoreLines: projectGitignoreLines`, `noUpdateCheck: Boolean(parsed.values["no-update-check"])` を渡す。
- **プロジェクト足場ズレ（ローカル完結・読み取り専用）:** `doctor` の事前診断の冒頭（`cf` や認証で早期 return する前）で、プロジェクトの `package.json` が読める場合に既存の `planProjectScaffoldSync` を読み取り専用で実行する。`hasChanges === true` なら `warnings` に変更概要（`cf` レンジ・不足 `scripts`・不足 `.gitignore`）と `npm run upgrade` 実行案内を追加する。`package.json` 欠落や不正 JSON の場合は既存の `project-config` 検証に任せ、重複エラーを出さない。
- **クラウド差分警告（既存 `GET /publish` 応答の活用）:** `remotePublishStatus.ok` かつダウングレードでない場合、ローカル値と比較して以下を `warnings` へ追加する（`doctor` 終了コードは `0` のまま）。
  1. **バージョン差分:** `st.legacyStatus`（v1.0.0 旧版）または `compareSemver(localVersion, st.rssspoolVersion) > 0` の場合、「クラウドの RssSpool（`remote`）がローカル（`local`）より古い」旨と `npm run upgrade` を案内する。逆にクラウドがローカルより新しい場合も「ローカル版がクラウドより古い」旨の注意を出す。
  2. **`compatibilityDate` 差分:** `!st.legacyStatus && st.compatibilityDate && st.compatibilityDate !== workerCompatibilityDate` の場合、クラウド互換日とローカルビルド互換日の差分および再デプロイ案内を出す。
  3. **未適用スキーマ移行:** `st.doSchemaVersion < targetSchemaVersion` の場合、次回更新に不可逆な DO SQLite スキーマ移行（`vX -> vY`）が含まれる旨、CHANGELOG 確認、非対話時の `--allow-schema-upgrade` 必要性を警告する。

### 3. `doctor` 限定の軽量 npm 最新版チェック（`src/deploy.js`）

- 新規関数 `checkLatestRssSpoolVersion({ currentVersion, env, disabled = false, fetchImpl = globalThis.fetch, timeoutMs = 3000, registryUrl = "https://registry.npmjs.org/rssspool/latest" })` を実装する。
- **抑止判定:** 次のいずれかに該当すればネットワーク通信を一切行わず `{ status: "skipped", reason }` を返す。
  - `disabled === true`（`--no-update-check` 指定時）
  - `Boolean(env?.CI)`（`CI` が非空文字列のとき、既存 `env.CI` 判定と統一）
  - `isTruthyDisableFlag(env?.RSSSPOOL_NO_UPDATE_CHECK)` または `isTruthyDisableFlag(env?.NO_UPDATE_NOTIFIER)`（`"1"`, `"true"`, `"yes"` 等、大文字小文字無視。`"0"` / `"false"` / 空は有効のまま）
- **通信と厳格検証:**
  - `fetchImpl(registryUrl, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs), redirect: "manual" })` を実行。
  - リダイレクト・非 200・通信例外・タイムアウト時は未消費ボディを `cancel()` し、`{ status: "unavailable" }` を返して終了コードに影響させない。
  - JSON の `version` を `parseSemver` で検証し、安定版（`prerelease === null`）かつ `compareSemver(latest, currentVersion) > 0` のときのみ `{ status: "update_available", latest, updateType: "major" | "minor" | "patch" }` を返す。
- **`fetchImpl` 分離とテスト安全性:**
  - `runDoctor` はクラウド `GET /publish` 用の `fetchImpl` とは別に `registryFetchImpl`（および `updateCheckTimeoutMs`）を受け取れるようにする。
  - `runDoctor` で `fetchImpl` のみがテストから注入され `registryFetchImpl` が未指定の場合に外部ネットワークへ漏れないよう、通常実行（`fetchImpl === globalThis.fetch`）では `globalThis.fetch` を使い、`registryFetchImpl` が明示指定された場合はそれを使う。既存テストが `fetchImpl` モックだけを渡した場合は、`registryFetchImpl` が未指定なら既定で外部通信しない（または既存テストで `CI: "1"` に頼らず安全）ように設計する。具体的には `runDoctor` の既定を `registryFetchImpl = fetchImpl === globalThis.fetch ? globalThis.fetch : null`（`null` ならスキップ）とすれば、本番実行では常に動作し、既存の `GET /publish` モックテストへの混線や外部通信漏れを完全に防げる。
- **実行タイミング:** `runDoctor` 内で `inspectPreflight` 開始と同時に並列起動（またはローカル検査時に実行）し、`cf` 未導入や未認証で `inspectPreflight` が早期 return しても結果を `warnings` / `unverified` に合流させて表示する。`checkLatestRssSpoolVersion` が `unavailable` の場合は `unverified` に「最新版のオンライン確認（通信失敗またはタイムアウト）」を 1 行追加するに留め、`issues` には入れない。

### 4. サポート・互換性方針ドキュメント（英日バイリンガル）

- **`SECURITY.md` / `SECURITY_ja.md`:** 先頭付近に **Supported Versions / サポート対象バージョン** セクションを追加し、最新のマイナーライン（現在 `1.2.x`）のみバグ・セキュリティ修正対象、旧マイナー（`< 1.2`）は原則バックポート非対応（最新版への `rssspool upgrade` 推奨）を明記。
- **`docs/support.md` / `docs/support_ja.md`（新規）:** 配信者・利用者が迷わず参照できるよう簡潔に整理する。
  1. サポート対象バージョンとセキュリティ修正方針（最新マイナーラインのみ）
  2. バージョニングと互換性の約束（Patch / Minor / Major の基準、URL・設定ファイル・DO SQLite スキーマの扱い）
  3. データベース移行とダウングレード方針（順方向移行のみ、不可逆移行前の明示承認ゲート、ダウングレード拒否と R2 静的配信継続）
  4. ランタイムと依存ツールのサポート方針（Node.js 最小要件の更新方針、`cf` 検証済みレンジ、`compatibility_date` の管理）
  5. 非推奨（Deprecation）方針（廃止前に最低 1 マイナー版以上の事前告知と移行案内）
  6. プラットフォーム依存の境界（Cloudflare Free プランの仕様・無料枠変更は Cloudflare 側依存、未検証環境の範囲）
- **導線リンク:**
  - `README.md` は配布物内ファイルなので、新設 `docs/support.md` / `docs/support_ja.md` へは `https://github.com/simosako/rssspool/blob/main/docs/support.md`（`_ja.md`）の公開 URL でリンクする。
  - `README_ja.md`、`docs/operations.md` / `docs/operations_ja.md`、`SECURITY.md` / `SECURITY_ja.md` からは相対リンクで相互接続する。

## Risks / Trade-offs

- **[Risk] npm レジストリの遅延やオフライン環境で `doctor` が遅くなる** → タイムアウトを 3 秒に制限し、`inspectPreflight` の他チェックと並列実行して体感遅延を最小化する。`CI`・環境変数・`--no-update-check` で即時スキップ可能にする。
- **[Risk] 既存テストが本番 npm レジストリへ実通信して不安定化する** → `registryFetchImpl` を `GET /publish` 用 `fetchImpl` から分離し、モック `fetchImpl` 注入時は自動でスキップする設計とする。新規テストではモック `registryFetchImpl` のみを使用する。
- **[Risk] `SECURITY.md` の Supported Versions 表のバージョン番号（例: `1.2.x`）が将来のマイナーリリースで古くなる** → 表の表記を「最新のマイナーリリース（例: 現行 `1.2.x`）」とし、将来のマイナーリリース手順（CHANGELOG 更新時）とあわせて見直しやすい簡潔な 2 行構成に保つ。
- **[Risk] `README.md` の相対リンクが npm ページ上で壊れる** → Step 18 からの規約どおり、`README.md` から `docs/support*.md` へのリンクは GitHub `blob/main` URL を使う。
