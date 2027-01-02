# ADR 0007: GitHub を利用した導入と設定管理

## Status

Proposed

Step 0 の[結果](../step0-results.md)には手動操作と権限、利用枠の試算を記録した。利用者向け導入手順や GitHub 連携の実証は未完了のため Proposed を維持する。

## Context

設定変更に専用管理画面を要求せず、GitHub のブラウザ編集でもローカルでの編集でも運用できるようにしたい。利用者が本体を更新しても独自の CSS や設定を維持できる必要がある。

## Decision

Step 13 では `rssspool.json` に任意の正の安全な整数 `episodesPerPage`（`Number.isSafeInteger(v) && v >= 1`）を追加し、ローカル生成と Worker で共通の `appearance` で検証する。省略が無効化（全件表示）を兼ねるため別の有効フラグは設けず、省略時はテーマの直列化や既存指紋を変えずに Step 12 との互換性を保つ。0、負数、小数、安全な整数の範囲外、文字列、真偽値、null、配列、オブジェクトなどの不正値は設定エラーとして前回の生成物・公開版を維持する。HTTP 304 の定期更新でも指定・変更・解除を反映して一覧だけを更新・撤去し、各回の URL・HTML と `style.css` を再利用する。Step 12 以前および Step 6 への切り戻しでは旧実装が `page-N.html` を配信できないため、切り戻し前に `episodesPerPage` を省略して再デプロイし、全件表示への公開完了（`/page-2.html` が 404）を確認する制約を README に明記した。

Step 12 では `rssspool.json` に任意の文字列 `podcastLabel` を追加し、ローカル生成と Worker で共通の `appearance` で検証・正規化（前後の空白除去）する。省略と明示的な `"PODCAST"`（前後の空白差を含む）は同じ既定値として扱い、非表示は空文字（空白だけの文字列も正規化後は空文字）で表して別フラグとの矛盾を避ける。文字列以外は設定エラーとして前回の生成物・公開版を維持する。既定表示ではテーマの直列化と一覧の描画入力指紋（`indexFingerprint`）に新しい項目を追加せず Step 11 と互換にし、既定と異なる場合だけ空文字も含めて反映する。これによりラベルだけの変更・非表示・設定解除は HTTP 304 でもトップの HTML（`index.html`）だけを再生成し、各回の HTML と `style.css` を再利用する。

Step 11 では `rssspool.json` に任意の `siteUrl`（パス・クエリ・フラグメント・認証情報を含まない HTTPS オリジン、末尾スラッシュは正規化）を追加し、ローカル生成と Worker で共通の検証を行う。既存サイトを止めないため必須にはせず、未設定時は `og:url` のみを省略して RSS URL や仮のホスト名で補わない。不正値では設定エラーとして前回の生成物・公開版を維持する。`siteUrl` の追加・変更・解除時は HTTP 304 でも公開対象の全 HTML を一括更新・除去し、`style.css` を再利用する。

Step 7 では `rssspool.json` に `hiddenEpisodes`（公開ページパス `episodes/<小文字16進数32桁>.html` の配列）を追加し、ローカル生成と Worker で共通の検証・正規化（重複排除・ソート・未知パスの保持）を行う。GUID のない回でも音源 URL を設定ファイルに書かずに指定できる一方、旧実装（Step 6）は `hiddenEpisodes` を解釈できないため、非公開指定中の旧実装での再同期を禁止する切り戻し手順を README に明記した。

Step 4 では `rssspool.json` に任意の表示名とアクセント色を記述し、`custom.css` でスタイルを追加する。JSON なら専用パーサーを追加せずローカルと Worker で同じ設定を検証できる。RSS URL は CLI 引数または Worker の `RSS_URL` で指定する。

公開テンプレートから利用者が独自のプライベートリポジトリを作成する案を優先する。本体の配布と利用者の設定を分離する。

設定や本体の変更時に Cloudflare へデプロイする。通常の RSS 同期は Cloudflare 側で自律的に行う。資格情報はリポジトリに保存しない。

## Alternatives Considered

- YAML：コメントを記述できるが、現在の表示設定は 2 項目であり、パーサーの追加を見送った。

- 本体全体を複製：導入しやすいが、上流の更新と独自変更が衝突しやすい。
- 専用 CLI を必須にする：対話的な初期化を提供できるが、各 OS への配布・認証・更新の保守が増える。
- 専用 Web 管理画面：入力を補助できるが、認証、権限管理、設定の永続化が必要になる。

## Consequences

GitHub と Cloudflare のアカウントが必要になる。ブラウザだけで完結できる手順と、利用者が手動で行う操作の境界を明示する。ローカルプレビューは任意の開発支援として検討する。

## Step 14 — 配布と検証

v1.0 は Git から導入し、公開用の設定を複製して Wrangler でデプロイする。npm への公開は行わない。GitHub Actions は資格情報なしでテストだけを実行する。検証用 Worker の設定は benchmark に置き、番組の公開操作と分ける。

## Open Questions

R2 作成、SQLite 付き DO の初期設定、初回同期、設定変更の反映をどこまで自動化できるか。

## References

- [Workers Builds の Git 連携](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/)
- [ADR 0003: Cloudflare の構成](0003-cloudflare-architecture.md)

## Step 15 — npm 配布への移行

Step 14 の Git 導入限定の方針を見直し、v1.0 では単一の npm パッケージで CLI と本体を配布する。Git の複製やグローバル導入を不要にし、番組ごとのプロジェクトに設定と CSS を残して依存の版を更新できるようにする。初期化専用の別パッケージは本体との版管理が増えるため採用しない。ソースからの開発手順は維持する。配布物の検証とレジストリへの正式公開は分ける。

## Step 16 — v1.0 の導入と互換性の方針

利用者は Node.js と npm を導入済みとする。RssSpool は npm で配布し、Cloudflare CLI（`cf`）は番組プロジェクトの npm 依存関係として管理する。必要な版がローカルにない場合は通常の npm インストールで取得する。グローバルの CLI の有無や版に依存せず、利用者は RssSpool のコマンドから操作する。Cloudflare アカウントや認証情報が必要になるのは公開時からとする。

Cloudflare API の直接実装は、認証・ビルド・デプロイの保守範囲が広がるため見送る。Step 16 で `cf` を使った新規デプロイと再デプロイを検証する。内部のビルド依存や設定形式は検証を経て決める。

v1.0 公開前は本番利用者がいないため、開発版の設定形式や保存形式の破壊的変更を許容する。旧開発版の DO や R2 からのデータ移行手順は不要とする。新規サイトで SQLite 付き DO を初期化し、同じ版の再デプロイで過去回や設定を保持できることは確認する。v1.0 を互換性の基準とし、以降の変更では既存利用者への影響と必要な移行手順を検討する。

### Step 16 技術検証の結果（ローカル・Cloudflare 実機で確認済み）

Node.js 24.24.0 / npm 11.21.3（Linux）の独立環境でローカル導入した `cf` の挙動を確認し、以下を採用する。

- **採用する `cf` の版と依存**: `cf@1.4.0`（`engines.node >= 22.19.0`）を番組プロジェクトの `package.json` に固定する。直接依存は `miniflare`、`@cloudflare/config`、`@cloudflare/runtime-types`、`@cloudflare/build-output-utils`（計 35 パッケージ、約 226 MB、`workerd` の postinstall を含む）。CLI は番組プロジェクト直下の `node_modules/.bin/cf`（Windows では `.cmd` / `node_modules/cf/bin/cf`）だけを解決してシェルを介さず呼び出し、グローバルの `cf` や自動ダウンロードを使用しない。なお、`miniflare` が推移依存する `ws <= 8.23.3` に関する npm audit の警告は `overrides` または上流更新の注記対象として管理する。
- **ビルド依存と設定形式**: `cf` の既定ビルド（Vite+ / `vp`）は導入規模が大きいため採用せず、`rssspool` 本体の依存に `esbuild@0.28.2`（MIT、2 パッケージ・約 11 MB）を追加して Worker バンドルを生成する。番組内の一時作業ディレクトリに Build Output Specification v1（`.cloudflare/output/v1/config.json`、`workers/default/worker.config.json`、`workers/default/bundle/`）を出力し、`cf deploy --prebuilt --provision=false` へ渡す。`node_modules` は一切書き換えない。
- **Worker バインディングとデータ分離**:
  - `config.json`: `producer`（`rssspool`）、`settings.accountId`、`buildContext: { isPreview: false }`
  - `worker.config.json`: `name`、`compatibilityDate: "2026-12-28"`、`workersDev: false`、`previewUrls: false`、`domains: [hostname]`、`triggers: [{ type: "scheduled", schedule: "*/15 * * * *" }]`、`observability: { enabled: true, traces: { enabled: true } }`
  - `env`: `RSS_URL`（`type: "text"`）、`PUBLISHER`（`type: "durable-object"`、`exportName: "Publisher"`）、`SITE`（`type: "r2"`）
  - `exports`: `Publisher: { type: "durable-object", state: "created", storage: "sqlite" }`（宣言的 SQLite DO 定義）
  - `manifest`（`type: "complete"`）: `index.js`（`esm`、`src/worker-core.js` と依存および検証済み `rssspool.json`・`custom.css`・`src/style.css` とビルドごとのランダムな非秘密識別子 `buildId` を `esbuild` の `json` / `text` loader で単一バンドルにインライン化、`cloudflare:workers` のみ external 指定）。外部の `json` / `text` モジュール種別に依存しないため、Cloudflare 実環境でも設定オブジェクトと CSS 文字列の型が確実に保たれ、deploy 後の認証付き読み取り専用 `GET /publish` と `POST /publish` の `x-rssspool-build-id` 照合により伝播中の旧 Worker・旧 DO への誤公開を防げる。
  - `PUBLISH_TOKEN`: `cf deploy` は既存シークレットを保持（`keepSecrets: true`）する。初回または明示的な再登録時は権限 `0600` の一時 JSON ファイルを `--secrets-file` で渡し、コマンドライン引数へ秘密を含めない。
- **認証方式と必要権限**:
  - 対話利用では `cf auth login`（OAuth）、非対話利用では環境変数 `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を使用する。認証状態は `cf auth whoami --json -q`（stdout が JSON、stderr は無加工転送しない）で確認する。
  - 必要な API トークン権限の目安は、アカウント権限で `Workers Scripts: Edit`、`Workers R2 Storage: Edit`（診断のみは Read）、`Account Settings: Read`（アカウント一覧照合用）、対象ゾーン権限で `Zone: Read`、`DNS: Read`、`Workers Routes: Edit`（独自ドメイン付与）。読み取り専用の診断では書き込み権限や無料枠残量は保証できない。
- **ローカル検証の記録**: 認証なしの独立環境で RssSpool の実モジュールをバンドルし、`cf deploy --prebuilt --dry-run --provision=false`（`--secrets-file` 有無とも）、`cf workers triggers deploy --prebuilt --dry-run`（独自ドメインと `*/15 * * * *` の Cron）、`cf workers check --prebuilt`（`workerd` での起動計測、合計約 322 KiB / gzip 約 87 KiB）の成功を確認した。Cloudflare Free での初回構築、定期同期、再デプロイの結果と未確認範囲は [Step 16 検証記録](../step16-verification.md) を参照。

## Step 17 — サイトと CLI の英日対応

番組サイトの表示言語と CLI の操作言語を独立させる。

- **サイト**: `rssspool.json` に任意の `language`（厳密に `"en"` または `"ja"` のみ）を追加する。省略時は RSS の `channel/language` の BCP 47 主言語（大文字小文字不問）を使い、欠落・不正・未対応なら `"en"` にする（従来の言語なし時の日本語既定から変更）。`language` を省略した場合はテーマ直列化に含めない。
- **CLI**: `--lang`（`"en"` / `"ja"` のみ、サブコマンド前後および `--lang=` 形式に対応）、環境変数 `RSSSPOOL_LANG`（未対応なら次候補へ進む）、OS ロケール（`LC_ALL` → `LC_MESSAGES` → `LANG`、POSIX の `C` / `POSIX` は英語）、英語の順で操作言語を決める。明示 `--lang` の不正値は操作を開始せず、秘密を含めない案内で非ゼロ終了する。`init` は端末言語を `rssspool.json` に書き込まない。
- **辞書とエラー**: `src/i18n.js` に英語正本と日本語の辞書（サイト用・CLI 用）を置き、外部翻訳依存を追加しない。共有処理は `AppError` の識別子と引数でエラーを返し、CLI 出力時に翻訳する。外部 `cf` のエラー原文は利用者に転送せず、コマンド名・HTTP ステータス・API コードなどの安全な情報だけを表示する。`src/i18n.js` を `package.json` の `files` に追加する。

## Step 24 — 番組プロジェクトの安全な npm 既定設定（`allowScripts`・`overrides`）

Node.js 26（npm 11.20+）など最近の npm 環境で `rssspool init` 後の `npm install` 時に表示される `allowScripts` 警告（`esbuild`・`workerd`）および `cf` → `miniflare` が固定依存する `ws <= 8.23.3` の `npm audit` 警告（`npm audit fix --force` による `cf@0.8.0` 破壊的ダウングレード誘発）に対処するため、番組プロジェクトの `package.json` 既定設定と足場同期（`upgrade`・`doctor`）に以下を追加する。

- **`allowScripts` は明示拒否（`esbuild: false`, `workerd: false`）**: 両パッケージとも通常の `optionalDependencies` からプラットフォーム別ネイティブバイナリを直接解決でき、`postinstall` (`node install.js`) の実行は不要である（Linux x86_64・Node.js v24.24.0 / npm 11.21.3 のクリーン環境で `npm install --strict-allow-scripts` と `deploy --dry-run` / `cf workers check --prebuilt` の通過を確認済み；macOS / Windows は実機未検証）。将来の侵害版を無条件実行する name-only `true` やパッチ追従で外れるバージョン固定 `true` を避けつつ、他の未知パッケージのスクリプト警告・ブロックは維持する。
- **`overrides` は脆弱範囲へスコープ限定（`miniflare` 配下の `ws@>=8.0.0 <=8.23.3` → `^8.23.4`）**: 上流が `ws@8.23.4+` や `9.x` へ更新された際は自動的に効かなくなり、誤ダウングレードを防ぐ。
- **既存プロジェクトへの非破壊同期**: `planProjectScaffoldSync` は利用者が既に設定済みの `esbuild` / `workerd` の `allowScripts`（バージョンピン留め承認を含む）や `ws` の `overrides`、非オブジェクト値を上書きせず尊重し、未設定分のみ追記する。`upgrade` で `overrides` を追記し自動 `npm install` が走らなかった場合は `npm install` 実行を英日で案内する。
