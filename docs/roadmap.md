# RssSpool ロードマップ

現在地：RssSpool `v1.3.0` 公開済み。Step 24（番組プロジェクトの安全な npm 既定設定：`allowScripts`・`overrides`）まで完了・アーカイブ済み。

## Step 24 — 番組プロジェクトの安全な npm 既定設定（完了）

[harden-project-npm-defaults](../openspec/changes/archive/2027-01-02-harden-project-npm-defaults/proposal.md) および [ADR 0007](decisions/0007-deployment-and-configuration.md#step-24--番組プロジェクトの安全な-npm-既定設定allowscriptsoverrides) に基づき、新規外部依存なし・配布物 19 ファイル構成を維持したまま、`init`・`upgrade`・`doctor` における `allowScripts` と `overrides` の安全な既定設定・非破壊同期・英日案内を実装した。

- `src/commands.js` に標準の `allowScripts`（`{ "esbuild": false, "workerd": false }`）およびスコープ限定 `overrides`（`{ "miniflare": { "ws@>=8.0.0 <=8.23.3": "^8.23.4" } }`）を定義し、`initProject` の生成 `package.json` へ含めるようにした。
- `src/deploy.js` の `planProjectScaffoldSync`・`inspectScaffoldDrift`・`runUpgrade` と `src/i18n.js` の英日辞書を拡張し、既存プロジェクト（v1.0〜v1.3）に対する不足検知・非破壊マージ（既存の `esbuild`/`workerd` 承認・`ws` override・非オブジェクト値の保護）・`--dry-run` 無変更・`overrides` 追記時の `npm install` 実行案内を実装した。
- RssSpool 本体リポジトリの `package.json` も同等の `allowScripts` とスコープ限定 `overrides` へ統一し、`docs/operations.md` / `docs/operations_ja.md` と `docs/quick-start.md` / `docs/quick-start_ja.md` に `npm audit fix --force` を実行しない注意と `npm run upgrade` + `npm install` の対処を追記した。
- **検証結果**: `npm test` 112 件、`npm run test:workers` 83 件（ベンチマーク 2 件＋Workers 81 件）、`npm run pagination:verify` 1 件、`npm pack --dry-run`（19 ファイル構成・97.4 kB、ソース新規コメント 0 件）、リポジトリ本体での `npm install-scripts ls`（未レビュー 0 件）・`npm audit`（0 件）、リポジトリ外 `/tmp` クリーン環境での tarball 導入（`init` → `npm install --strict-allow-scripts` 警告 0 件 → `npm audit` 0 件 → `npm run preview` → `npm run deploy -- --dry-run`、旧形式 `package.json` への `doctor` / `upgrade --dry-run` / `upgrade --skip-deploy`）、`OPENSPEC_TELEMETRY=0 openspec validate --all --strict`、`git diff --check` がすべて通過。macOS / Windows 実機での `allowScripts: false` 動作は未実測。

## Step 23 — 更新・非推奨の気づき導線とサポート方針（完了・v1.3.0 リリース対象）

[add-update-awareness-and-support-policy](../openspec/changes/archive/2027-01-02-add-update-awareness-and-support-policy/proposal.md) および [ADR 0011](decisions/0011-update-awareness-and-support-policy.md) に基づき、新規外部依存なし・配布物 19 ファイル構成を維持したまま、`doctor` の気づき導線と英日のサポート・互換性方針を実装・検証した。

- `src/cloudflare.js` に安定版 semver 比較（`compareSemver`・`getSemverUpdateType`）と `recommendedNodeRange = ">=24"` による `checkNodeVersionCompatibility` の最小対応ライン警告（`atMinimumWarning`）を追加した。
- `doctor` に読み取り専用のプロジェクト足場ズレ検知（`planProjectScaffoldSync` 再利用）、クラウド実状態との差分警告（旧版 Worker・版差分・`compatibility_date` 差分・不可逆 DO SQLite スキーマ移行予告）、最小 Node.js ライン警告、および非致命・抑止可能な npm 最新版チェック（`checkLatestRssSpoolVersion`：3 秒タイムアウト、`redirect: "manual"`、`registryFetchImpl` 分離、`CI`・`RSSSPOOL_NO_UPDATE_CHECK`・`NO_UPDATE_NOTIFIER`・`--no-update-check` 抑止、未認証・`cf` 未導入時でもローカル結果表示）を英日メッセージ付きで追加した。`preview`・`deploy`・`sync`・`upgrade` は npm レジストリへ自動問い合わせしない。
- [SECURITY.md](../SECURITY.md) / [SECURITY_ja.md](../SECURITY_ja.md) に Supported Versions 表（最新マイナー `1.2.x` のみ）を追加し、[サポート・互換性方針](support.md)（[日本語](support_ja.md)）を新設、`README.md`（GitHub `blob/main` URL）・`README_ja.md`・`docs/operations.md` / `docs/operations_ja.md`（相対リンクおよび `--no-update-check` / 環境変数説明）から相互リンクした。
- **検証結果**: `npm test` 111 件、`npm run test:workers` 83 件（ベンチマーク 2 件＋Workers 81 件）、`npm run pagination:verify` 1 件、`npm pack --dry-run`（19 ファイル構成・96.4 kB）、`/tmp` クリーン環境での tarball 導入・英日 `doctor --help`・`doctor --no-update-check` 動作確認、公開文書リンク・アンカー整合チェック（24 ファイル・204 リンク）、`OPENSPEC_TELEMETRY=0 openspec validate --all --strict`（7 件）、`git diff --check` がすべて通過。実 npm レジストリへのライブ問い合わせ表示は未確認（モック検証済み）。

## Step 22 — GitHub Actions 運用オプション（完了・v1.2.0 公開済み）

[add-github-actions-ci](../openspec/changes/archive/2027-01-02-add-github-actions-ci/proposal.md) および [ADR 0010](decisions/0010-github-actions-ci.md) に基づき、初回ローカル構築後の設定・CSS 更新と RssSpool／Node.js アップグレードを GitHub のプライベートリポジトリと GitHub Actions で省力運用できる任意オプションを実装した（既存のローカル単独運用は維持）。

- `src/ci.js` を新設し、`package.json` の `files` に追加（配布物 19 ファイル構成、新規外部依存なし）。`rssspool ci init [--force] [--dry-run]`（`ci --help`・`ci init --help`・`help ci`・`help ci init` 含む）および `rssspool init <dir> --ci github` を追加した。
- 自己完結ワークフロー（`.github/workflows/rssspool.yml`：Private Repo 必須ガード、`permissions: { contents: read }`、`concurrency` 排他制御、Dependabot PR を含む Secrets なし PR 事前検証、`main` push 自動 `deploy --yes`、`workflow_dispatch` の `action` / `allow_schema_upgrade` を `env:` 経由で安全受け渡し）、`.github/dependabot.yml`（`rssspool`・`cf` の `rssspool-runtime` グループ週次更新＋`github-actions` 週次更新）、および `.gitignore` 例外（`!/.rssspool-state/`・`/.rssspool-state/*`・`!/.rssspool-state/deploy.json`）の非破壊・原子的生成を実装した。
- 既存 `.rssspool-state/deploy.json` の `hostname`・`accountId` を厳格検証＋ダブルクォートエスケープでワークフロー `env` へ自動転記（未デプロイ・不完全時は `""` プレースホルダー）し、GitHub Secrets 登録を `CLOUDFLARE_API_TOKEN` と `RSSSPOOL_PUBLISH_TOKEN` の 2 個へ最小化した。
- 英日公開ガイド（[GitHub Actions Guide](github-actions.md) / [日本語](github-actions_ja.md)）を新設し、`README.md` / `README_ja.md`、`docs/quick-start.md` / `docs/quick-start_ja.md`、`docs/operations.md` / `docs/operations_ja.md` へ導線を反映した。
- **検証結果**: `npm test` 108 件、`npm run test:workers` 83 件（ベンチマーク 2 件＋Workers 81 件）、`npm run pagination:verify` 1 件、`npm pack --dry-run`（19 ファイル構成、93.8 kB）、リポジトリ外 `/tmp` クリーン環境での tarball 導入・英日ヘルプ・`init --ci github`・`ci init --dry-run` / 適用 / 衝突拒否 / `--force`・`git check-ignore`、`OPENSPEC_TELEMETRY=0 openspec validate --all --strict`（7 件）、`git diff --check` がすべて通過。新規 Cloudflare Free アカウント上での最小権限 API トークン＋本テンプレートの通し実機検証は未実施。

## Step 21 — アップグレード基盤とスキーマ移行（完了）

[add-upgrade-workflow](../openspec/changes/archive/2027-01-02-add-upgrade-workflow/proposal.md) および [ADR 0009](decisions/0009-upgrade-and-schema-migration.md) に基づき、将来の Node.js・`cf`・Cloudflare Workers ランタイム更新や SQLite スキーマ変更に対して、利用者が既存の Cloudflare 環境を安全にアップグレードできる基盤を実装・実機疎通検証した。

- `rssspool upgrade` コマンド（`npm run upgrade`、`--domain` / `--yes` / `--dry-run` / `--allow-schema-upgrade` / `--rotate-publish-token` / `--skip-deploy`）を追加し、Node.js 要件検査、`package.json`（`cf: "~1.4.0"`・不足標準 `scripts`）と `.gitignore` の非破壊同期、`--dry-run` 完全無変更、未デプロイ時の安全停止と `npm run deploy` 案内、英日 CLI メッセージと公開ガイド（`README` / `quick-start` / `operations`）を整備した。
- `cf` 依存を単一固定（`1.4.0`）からパッチ追従レンジ（`~1.4.0`）へ移行し、外部依存なしの軽量 semver 比較で `1.4.x` を許容・レンジ外を事前拒否するようにした。
- 認証付き `GET /publish`（および `Publisher.getStatus()`）が既存 `workerBuildId` / `publisherBuildId` に加えて `rssspoolVersion`・`compatibilityDate`・`doSchemaVersion`・`targetSchemaVersion`・`r2Format`・`schemaCompatible` を返すように拡張し、CLI は `.rssspool-state/deploy.json` にキャッシュせず毎回クラウドから正本を取得（v1.0.0 既存 Worker は `doSchemaVersion = 1` として後方互換解釈）するようにした。
- 実 `workerd` 検証で Cloudflare DO SQLite が `PRAGMA user_version` を `Error: not authorized: SQLITE_AUTH` で禁止する制約を確認したため、専用 1 行テーブル `schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL)` による順方向ステップマイグレーション（`blockConcurrencyWhile`＋各ステップ `transactionSync`、v1.0.0 既存データの `0 → 1` 正規化）とダウングレード拒否（無書き込み・HTTP 426・構造化ログ `schema_downgrade_rejected`・R2 静的配信継続）、および CLI のアップロード前確認ゲート（`--allow-schema-upgrade`、`--yes` のみでは不許可、ダウングレード事前拒否）を実装した。
- **検証結果**: `npm test` 104 件、`npm run test:workers` 83 件（ベンチマーク 2 件＋`new-features` 13 件＋`site` 68 件）、`npm run pagination:verify` 1 件、`npm pack --dry-run`（18 ファイル、新規外部依存なし）、リポジトリ外 `/tmp` クリーン環境での v1.0.0 形式プロジェクトに対する tarball 導入・`upgrade --dry-run`・足場同期・`doctor`・`deploy --dry-run`、`openspec validate --all --strict`、`git diff --check` がすべて通過。さらに Cloudflare 実機で公開済み `rssspool@1.0.0` → Step 21 tarball のアップグレード疎通（レガシー `GET /publish` 互換、`upgrade --dry-run` 完全無変更、`upgrade --yes` 後の拡張メタデータ・独自スクリプト保持・過去回保持・Cron 維持・全検証リソース撤去）を完了した（[検証記録](step21-verification.md)）。実際の `v1 → v2` 移行は現行スキーマ版が `1` のためローカル `workerd` 検証のみ。

## Step 20 — v1.0.0 正式公開（完了）

[publish-v1-release](../openspec/changes/archive/2027-01-02-publish-v1-release/proposal.md) に沿って、公開向けパッケージ設定と英日公開文書の最終整備（[PR #15](https://github.com/simosako/rssspool/pull/15)）、GitHub Private Vulnerability Reporting の有効化、Go/No-Go 承認を経た `rssspool@1.0.0` の npm 公開、注釈付きタグ `v1.0.0`、GitHub Release 公開、および live npm レジストリからのクリーン環境導入検証を完了した。詳細は[リリース記録](step20-release-record.md)を参照。

[v1.0 の導入方針](decisions/0007-deployment-and-configuration.md)では、利用者による `cf` や Wrangler の個別導入・直接操作を不要とする。Step 16 で新規環境での SQLite 付き DO の作成と再デプロイを検証した。v1.0 未満の開発版からの移行は公開条件に含めない。

[Step 18 の作業案](step18-plan.md)に基づき、公開ドキュメント整備を完了した。

## Step 19.5 — 各回 URL と移行支援（検証完了）

[customize-episode-urls](../openspec/changes/archive/2027-01-02-customize-episode-urls/proposal.md) に沿って、シーズン・番号・テンプレートによる各回 URL、SQLite 割当、非公開キー、旧 URL 転送、移行用 CSV と英日ガイドを実装した。

- **命名と割当:** `episodeUrlPattern`（`{id}`・`{year}`・`{month}`・`{day}`・`{episode}`・`{season}`・`{slug}`）に対応し、既定は `/ep56.html`・`/s2-ep56.html`、番号欠落時は短縮 ID。`itunes:season` / `itunes:episode` は先頭ゼロなしの正整数に正規化し、slug は NFKC・小文字化・80 文字上限。解析形式版を 5、HTML 描画形式版を 4 に進め、SQLite の `episode_paths`（識別子主キー・パス一意・規則と使用値の指紋）で既存割当を優先し、同時重複は識別子の UTF-8 バイト順で `-<短縮 ID>` 接尾辞、再衝突は公開中止。304 中の規則変更・転送変更は保存済み履歴で再計画し、改名時は既存の分割処理で全 HTML を再生成、旧パスは削除して旧版を保護。
- **非公開と転送:** `hiddenEpisodes` は `id:`＋32桁16進の安定キーと従来パスの両形式を受け、改名後も非公開を維持。manifest に版別の転送設定を格納し、Worker がパス完全一致の GET / HEAD にクエリ保持の 301 を返す。転送先の未公開・非公開は 404、書式不正・重複・連鎖・循環・外部宛先・管理パス・生成ページ衝突は公開前に拒否。生成ページと管理ルートは転送より優先し、`/redirects.txt` や内部キーへの直接要求は 404 のまま。
- **CLI と文書:** preview は命名規則と転送を検証してから `dist/` を置き換え、`.rssspool/episodes.csv`（題名・公開日・非公開キー・パス）をローカル専用に生成（数式前置・引用符・改行に対応、管理外ファイルは上書きせず停止）。deploy は転送設定を Worker に同梱。[設定ガイド](configuration.md)に `episodeUrlPattern`・`redirects.txt` を追加し、[移行ガイド](migration.md)（[日本語](migration_ja.md)）を新設。
- [検証記録](step19-5-verification.md) にローカル検証と Cloudflare 実機での重複追加、番号訂正、304 時の改名、転送、非公開、障害時保護、撤去を記録した。

## Step 19 — 配布物と公開ガイドの通し検証（Linux / Cloudflare 実機検証済み）

[検証記録](step19-verification.md) にまとめたとおり、Node.js 24.24.0 / npm 11.21.3 の Linux x86_64 で最終 tarball（17 files）をリポジトリ外に導入し、英日ガイドの preview、英日 CLI とサイト言語の独立動作、設定 7 項目と CSS を確認した。Cloudflare Free 実機では合成番組で初回 202 公開、手動 sync、15 分 Cron の自動反映、RSS から外れた過去回保持、HTTP 304 での設定反映、個別非公開 404、不正設定・壊れた RSS 時の前回版維持、一時停止、手動撤去を確認した。開始前後の Worker / DO / R2 / DNS 一覧は一致し、検証用リソース・秘密・一時ファイルは撤去済み。

実機で Cron trigger の適用漏れが判明したため、Worker deploy 後に `cf workers triggers deploy --prebuilt` を実行する修正と回帰テストを追加した。修正版 tarball で `*/15 * * * *` の登録と実際の自動同期を確認した。

リポジトリ公開後、README の GitHub リンク 21 件と画像 8 件はすべて匿名で HTTP 200 を確認した。macOS / Windows、OAuth、API トークン最小権限、Cloudflare Free 大規模分割計測、実 SNS 表示、npm レジストリ経由導入も未確認。
## Step 18 — 公開ドキュメント整備（完了）

[prepare-public-documentation](../openspec/changes/archive/2027-01-01-prepare-public-documentation/proposal.md) に沿って、英語正本と日本語訳（`_ja.md`）の公開ドキュメント体系（全 9 対 18 ファイル）および合成番組のスクリーンショット 8 枚（`docs/images/`）を整備した。

- **ルート公開文書**: [README](../README.md) / [README_ja](../README_ja.md)、[SECURITY](../SECURITY.md) / [SECURITY_ja](../SECURITY_ja.md)、[CHANGELOG](../CHANGELOG.md) / [CHANGELOG_ja](../CHANGELOG_ja.md)、[DISCLAIMER](../DISCLAIMER.md) / [DISCLAIMER_ja](../DISCLAIMER_ja.md)、[CONTRIBUTING](../CONTRIBUTING.md) / [CONTRIBUTING_ja](../CONTRIBUTING_ja.md)。`DISCLAIMER_ja.md` と `CONTRIBUTING_ja.md` の `SECURITY.md` 向けリンクを `SECURITY_ja.md` へ修正し、`THIRD_PARTY_NOTICES.md` を `package-lock.json` の本番依存 17 件と照合した。
- **目的別公開ガイド**: [Quick Start](quick-start.md)（[日本語](quick-start_ja.md)、Part 1 ローカル試用 / Part 2 Cloudflare 公開）、[Configuration](configuration.md)（[日本語](configuration_ja.md)、全 7 項目・独立した英日言語設定・再生成範囲）、[Operations](operations.md)（[日本語](operations_ja.md)、全 5 コマンド照合・200/202・緊急非公開・障害対応・秘密保護・API トークン目安・一時停止と手動撤去）、[Costs](costs.md)（[日本語](costs_ja.md)、2026-12-29 確認の[試算ガイド](usage-estimation.md)に基づく要点）。
- **入口別リンクと公開前注記**: `package.json` と `src/` は変更せず `npm pack` の 17 ファイル構成を維持した。配布物外の資料・画像を参照する `README.md` のリンクには GitHub 公開 URL（`blob/main` / `raw.githubusercontent.com`）を使用し、`README_ja.md` や `docs/*.md` 同士は相対リンクで相互に辿れるようにした。npm 公開前の注記を入れ、tarball 差し替え検証手順は[Step 19 引き渡しチェックリスト](step19-handoff.md)へ分離した。
- **画面例**: 実在番組や外部 URL に依存しない合成 RSS（英語 `Harbor Notes`・日本語 `みなとの記録`）と自作 SVG カバー画像・合成無音 WAV からローカル生成し、T3 Code 内蔵ブラウザ（`preview_*`）で PC 幅（1280×800）とスマートフォン幅（360×780）のトップ・各回ページ（計 8 枚）を撮影し、すべて横スクロールなし（`scrollWidth === innerWidth`）と目視確認を完了した。
- **検証結果**: 公開文書検査スクリプト（18 文書、英日 9 対、JSON 例 8 件、本番依存 17 件、英日 CLI 5 コマンドの `--help` とフラグ照合）、`npm pack --dry-run`（17 ファイル、68.1 kB）、`npm test`（75 件）、`OPENSPEC_TELEMETRY=0 openspec validate --all --strict`（7 件）、`git diff --check` がすべて成功した。Cloudflare 実機での新規導入通し検証は Step 19、npm レジストリ公開は Step 20 で実施する。

## Step 17 — 英語・日本語対応（実装・ローカル検証完了）

[add-localization](../openspec/changes/archive/2027-01-01-add-localization/proposal.md) に沿って `src/i18n.js` を追加し、サイトの表示言語と CLI の操作言語を独立して選べるようにした。

- サイトは `rssspool.json` の `language`（`en` / `ja`）を優先し、省略時は RSS の `channel/language`（`ja-JP`、`JA-jp` などの地域付きタグを含む）を参照し、欠落・不正・未対応なら英語にする。トップ・追加一覧・各回の `lang`、固定文言、`aria-label` を切り替え、原文・独自ラベル・共有情報・URL を保持する。
- 解析形式版（`parserVersion`）を 4、HTML 描画形式版（`htmlFormat`）を 3 に進め、解決後の表示言語をトップ・追加一覧・各回の指紋に含めて `style.css` の指紋から外した。HTTP 304 時の明示指定解除・RSS での言語変更・分割中変更では全 HTML を再生成して CSS を再利用し、同じ解決言語へのタグ変更や明示指定では書き直さない。
- CLI は `--lang`、`RSSSPOOL_LANG`、`LC_ALL` / `LC_MESSAGES` / `LANG`（未設定時のみ端末の `Intl` ロケール）、英語の順で操作言語を決め、ヘルプ・`init`・`preview`・`doctor`・`deploy`・`sync` の案内・確認・結果・エラーを英日で提供する。共有処理は `AppError` の識別子と引数でエラーを返し、外部 `cf` のエラー原文は利用者に転送せず安全なメタデータだけを示す。`init` は端末言語をサイト設定に固定しない。
- `npm pack`（17 ファイル）の独立環境導入で、日本語 CLI × 英語サイト／英語 CLI × 日本語サイトの初期化・プレビュー・公開用バンドル（`buildWorkerBundle`）と CLI 言語変更時の出力同一性を確認した。生成先にも `cf@1.4.0` と tarball をインストールし、両言語の組み合わせで deploy の dry-run に成功した。
- 検証結果：`npm test` 75 件、`npm run test:workers` 70 件（ベンチマーク 2 件＋サイト 68 件）、`npm run pagination:verify` 1 件、`openspec validate --all --strict` 7 件が成功。Cloudflare 実機での検証は未実施。
- Linux 上の Chromium 158 で幅 360 CSS ピクセル、タッチ操作を有効にし、合成 RSS 10 回を各 2 件ずつ表示した。RSS 由来の日本語と設定による英語の両方で、トップと追加一覧の全 5 ページ、音源あり・なしの各回が横スクロールなしで表示された。lang、ページ移動の aria-label、前後・先頭・末尾の移動、一覧へ戻るリンク、音源なしの案内、合成無音 WAV の再生と 1 秒地点へのシークを確認した。CLI 言語だけを切り替えたときは全 HTML と CSS のハッシュが一致した。
- v1.0 では閲覧者による切り替え、ブラウザ言語による動的表示、番組内容の機械翻訳は扱わない。

## Step 16 — Cloudflare 導入の簡略化（完了）

[提案](../openspec/changes/archive/2027-01-01-simplify-cloudflare-setup/proposal.md) に沿って番組プロジェクトの npm 依存に cf を追加し、doctor、deploy、sync を実装した。[実機検証](step16-verification.md) で分割公開、定期更新、過去回保持、Worker と Publisher のビルド照合後の公開を確認した。

## Step 15 — npm 配布と CLI の基盤（実装・ローカル検証完了）

[add-npm-cli](../openspec/changes/archive/2027-01-01-add-npm-cli/proposal.md) で初期化と静的プレビューに対応した。Linux の Node.js 24 で [npm 配布物の検証](npm-cli.md)を行い、リポジトリ外での初期化、設定・CSS の反映、失敗時の出力保持を確認した。レジストリへの公開は Step 20 で行う。

## Step 7 — 運用面の改善（完了）

2026-12-29 に個別非公開（`hiddenEpisodes`）、版ごとの対応表と描画入力指紋による差分公開、公開中・直前版・作業中を保護する上限付き旧版自動削除を実装し、ローカルと Cloudflare Free 実機で合成 RSS 100・1,000・5,000 件の検証を完了した（[検証記録](step7-results.md)）。

実機の 5,000 件では少数変更（新着 1 件 + 説明修正 1 件）が Step 6 の約 16 分 35 秒（5,003 PUT）から約 1.9 秒（5 PUT）へ短縮し、対応表（約 255 KB）を用いた閲覧（3 R2 GET/ファイル）と 500 件刻みの旧版自動削除（10,012 キーから 5,008 キーへ収束）、実 Cron 復旧、Step 6（`25ef09b`）との移行・切り戻しと撤去を確認した。公式料金表に基づく計算式と条件別の試算例を[利用量試算ガイド](usage-estimation.md)にまとめた。

## Step 8 — 実際の Podcast での運用検証（完了）

2026-12-31 に「OTF Talk」の[運用検証](step8-results.md)を完了した。初回公開前に DO の書き込み無料枠超過を観測し、日次境界後の Cron で復旧した。外観変更、個別非公開・再公開、旧版整理を確認した。標準復帰後 24 時間の Cron は 96 回すべて成功し、第 37 回も自動公開された。利用量の比較と検証環境の撤去を完了した。

## Step 9 — 各回の概要欄のリンク（完了）

2026-12-31 に各回の本文中の HTTP・HTTPS URL と文言付きリンクに対応した。旧形式からの再取得、掲載外の回の本文表示、失敗時の旧版維持、宛先だけの変更時に対象回だけを再生成する動作をローカルで確認した。

標準設定で合成 RSS から生成したページを幅 360 px の Chromium で開き、長い URL が 6 行に折り返され、横スクロールが生じないことを確認した。本文と文言付きリンクの遷移、テスト音声の再生、一覧への復帰も確認した。`npm test` 30 件、`npm run test:workers` 44 件、`openspec validate --all --strict` 6 件がすべて成功した。Cloudflare 実機では未検証。

OTF Talk の公開 RSS でも、第36回までの版（271 リンク）と第37回までの版（277 リンク）をローカル生成した。幅 360 px の Chromium で全回のリンクの文言と宛先が RSS と一致し、横スクロールがないことを確認した。第37回の本文では標準 CSS 適用時に 66 個の改行が保たれた。外部サイトへの到達性は検証していない。

## Step 10 — 古い RSS による公開内容の巻き戻り防止（完了）

2026-12-31 に[第 37 回が一時的に末尾へ移った事例](step8-results.md#新着が一時的に末尾へ移った原因)を踏まえ、同じ設定 RSS URL で `channel/lastBuildDate` が保存済みの基準より古い応答を手動公開・定期更新の両方で取り込まない仕組みを実装した。タイムゾーン付きの更新日時を描画入力と分けて UTC ミリ秒に正規化し、取得時刻より 15 分を超えて未来の値は無効とした。

ローカルの Node・Workers テストで、時差・欠落・不正値・未来 15 分の境界・`item/pubDate` との区別、旧データ・304・移転・日時だけの更新・無効日時後の基準保持、合成 RSS での 36→37→36→37 件および A→C→B→A→C→D の再現、ETag なし・同時刻の修正と並び替え、古い応答時の外観変更・非公開・公開失敗後の再試行を確認した。`npm test` 31 件、`npm run test:workers` 49 件、`openspec validate --all --strict` 6 件がすべて成功した。Cloudflare 実機では未検証。

## Step 11 — 共有時のプレビュー（完了）

2026-12-31 にトップと各回の静的 HTML の `<head>` へ Open Graph と X の `summary` カード情報を出力する機能を実装した。`rssspool.json` に任意の `siteUrl`（HTTPS オリジン、末尾スラッシュ正規化）を追加し、未設定時は `og:url` のみを省略するようにした。各回の共有画像は有効な `<item>` 直下の `itunes:image` を優先し、未指定・無効なら番組カバーに切り替え、両方欠落時は画像タグを省略する（ページ本体とナビゲーションの画像は番組カバーのまま）。共有情報の HTML 描画形式版（`htmlFormat`）と `siteUrl` を変更検知と HTML 指紋に反映し、`style.css` の指紋と R2 保存形式を変えずに差分公開した。また解析形式の版（`parserVersion`）を 3 に進め、移行時の無条件再取得、古い応答・失敗後の再試行、条件付き取得の再開、掲載外の個別画像の保持を実装した。

OTF Talk の公開 RSS（37 件）で生成前後の `<head>` を比較し、全 38 ページ（トップ＋37 回）で本文 `<body>` がバイト単位で不変、メタタグの重複・イベント属性が 0 件、説明が空白・改行を集約した最大 200 Unicode コードポイントであることを確認した。同 RSS では全 37 件の `itunes:image` が番組カバーと一致していたため、第 37 回の `itunes:image` だけを差し替えた複製 XML でも個別画像優先と本体不変を確認した。抽出したタグからローカルのカード表示例 HTML を作成して確認した（外部サービスへの投稿は行っていない）。実際の X 上でのカード表示および Cloudflare 実機デプロイは未確認。`npm test` 34 件、`npm run test:workers` 55 件、`openspec validate --all --strict` 6 件がすべて成功した。

## Step 12 — トップの「PODCAST」ラベル（完了）

2027-01-01 に[Step 12 の提案](../openspec/changes/archive/2027-01-01-customize-podcast-label/proposal.md)に沿って、`rssspool.json` の `podcastLabel` を共通設定（`appearance`）・トップ描画（`home` / `indexPage`）・一覧の描画入力指紋（`indexFingerprint`）へ実装した。省略と明示的な `"PODCAST"` は既定値に正規化してテーマ直列化と指紋入力に含めず Step 11 と互換にし、独自文言（前後空白除去・大文字小文字維持・JSX テキストエスケープ）と非表示（空文字・空白のみ、`small` 要素ごと除去）だけを反映して、HTTP 304 の定期更新でトップの HTML だけを再生成する。

標準 CSS で幅 360 px の T3 ブラウザを用いて確認し、既定表示では `● PODCAST` が `#a53a18` で 1 行表示され、独自ラベル（`Radio & <音声>` を含む長文）では標準アクセント色 `#a53a18` と先頭の `●` を保って 3 行に折り返し（`accentColor: "#245abc"` 指定時は `#245abc`）、非表示（`""`）では `small` 要素・`●`・ラベル用の空行がすべて除去されて `h1` が先頭に配置されること、いずれも横スクロールが生じないこと（`scrollWidth: 360`）を確認した。`npm test` 35 件、`npm run test:workers` 56 件（ベンチマーク 2 件＋サイト 54 件）、`openspec validate --all --strict` 6 件がすべて成功した。Cloudflare 実機での検証は未実施。

## Step 13 — エピソード一覧のページネーション（完了）

2027-01-01 に[Step 13 の提案](../openspec/changes/archive/2027-01-01-add-episode-pagination/proposal.md)に沿って、`rssspool.json` の任意項目 `episodesPerPage`（正の安全な整数、省略時は全件表示）を共通設定・一覧描画・差分公開へ実装した。公開回（統合済み順序から `hiddenEpisodes` を除いた一覧）を 1 回だけ分割し、先頭を `index.html`、2 ページ目以降をサイト直下の `page-N.html`（`N` は 2 以上の先頭ゼロなし十進数）として生成する。公開回が指定件数以下または省略時は `index.html` のみでページ移動要素も追加一覧も出力しない。一覧ごとの描画入力指紋（`listFingerprint`）と最大 20 件ずつの分割保存（`phase: "lists"`）に対応し、Step 12 以前の進行中計画は `publication_restarted`（`reason: "plan"`）として安全に再計画する。表示件数の変更・解除は HTTP 304 でも各回 HTML と `style.css` を再利用し、消えた `page-N.html` は切り替え後に GET・HEAD で 404 となり、直前版の保護が外れた後に旧版整理で自動削除される。

合成 500 件を 25 件ずつ表示したローカル生成サイトをヘッドレス Chromium（幅 360 px・1280 px）で検証し、`index.html`（`1 / 20`）・`page-2.html`・`page-10.html`・`page-19.html`・`page-20.html` の全ページで横スクロールが生じないこと（幅 360 px で `scrollWidth: 360`）、先頭・前へ・次へ・末尾・番組名リンクの遷移、末尾ページから第 500 回（`Episode 499`）の音声再生とトップ一覧への復帰を確認した。また、`npm run pagination:verify` により合成 5,000 件を 1 件ずつ表示する極端例をローカルで検証し、公開計画 2,009,848 B（JSON 解析約 3 ms）、対応表 349,029 B（分割解除後 255,191 B）、一覧 1,200 件目での保存失敗中断から Cron 1 回 + Alarm 438 回（再開後 8,803 PUT、約 37 秒）での再開完了、304 での分割解除（3 PUT、4,999 ページ撤去）、旧版自動整理（GC 12 回、5,001 キー削除）の成立を確認した。

`npm test` 40 件、`npm run test:workers` 60 件（ベンチマーク 2 件＋サイト 58 件）、`npm run pagination:verify` 1 件、`openspec validate --all --strict` 5 件（アーカイブ前 6 件）がすべて成功した。Cloudflare Free 実機での検証（約 349 KB の対応表の Worker CPU 時間、DO 実課金時間・SQLite 読み書き行数、大規模分割時の Alarm 連続実行の完了時間と安定性）は未実施。

## Step 14 — リリース候補の品質検証（完了）

1. [prepare-v1-release](../openspec/changes/archive/2027-01-01-prepare-v1-release/proposal.md) で CI、依存関係、配布設定、ライセンスと安全性を確認した。[準備記録](release-preparation.md)にクリーン環境での Node 41 件、Workers 61 件、ページネーション 1 件の成功と検証範囲をまとめた。
2. [verify-v1-release-candidate](../openspec/changes/archive/2027-01-01-verify-v1-release-candidate/proposal.md) で候補 `4293305` の導入から撤去までを Cloudflare 実機で検証した。合成番組で R2 の内部エラーによる中断を 20 回観測した。
3. [retry-transient-r2-writes](../openspec/changes/archive/2027-01-01-retry-transient-r2-writes/proposal.md) で公開時の R2 内部エラー 10001 に対する自動再試行を実装した。ローカルの Node 43 件、Workers 67 件、ページネーション 1 件が成功した。修正版 `a3f821d` の実機再検証では 500 件・5,000 件とも手動再開なしで公開を完了した。

## Step 6 — 大規模番組への対応（完了）

過去回を含む各回の生成と R2 への保存を複数回に分ける。途中で停止しても保存済みの進捗から再開し、全ページと CSS が揃ってから公開版を切り替える。

[Step 0 の試作](step0-results.md)と同じく、合成 RSS 100・1,000・5,000 件を検証対象とする。2026-12-29 の[製品版の検証](step6-results.md)では1回最大20件を採用し、ローカルと Cloudflare Free 実機で全3規模の初回公開と更新に成功した。実機の5,000件は初回約15分9秒、更新約16分35秒。Alarm、Cron による復旧、切り戻しと撤去も確認した。実際の番組での上限や無料枠内での継続運用は未確認。差分生成、旧版の自動削除、個別非公開、音源保存は別途扱う。

## Step 5 — 導入検証（完了）

2026-12-29 に[配信者向け手順](../README.md#cloudflare-で公開する)で初回公開、15 分間隔の RSS 更新、外観だけの更新、停止、撤去を確認した。掲載外の回も同じ URL で再生できた。[検証記録](step5-results.md)に環境、時刻、権限と制約をまとめた。

小規模な番組で過去回の公開継続を許容する場合はリリース候補にできる。一般公開の判断では、一括生成の上限、R2 の旧版蓄積、個別の非公開設定がない点を利用者に明示し、対応規模と費用についてどこまで保証するかを決める。タグ作成・リリース公開は未実施。

## Step 4 — カスタマイズ（完了）

2026-12-29 に Rebuild の公開 RSS 562 件からローカル生成し、幅 360 px と 1280 px の Chromium で一覧と各回の表示名、アクセント色、追加 CSS の適用を確認した。ローカルの Workers テストでは RSS が未変更のときの設定反映、過去回の保持、設定解除、失敗時の旧版維持と再試行を確認した。標準設定と変更例でデプロイのドライランを実施し、設定と CSS の取り込みを確認した。Cloudflare 実機へのデプロイは行っていない。

## Step 3 — 自動更新と永続化（完了）

2026-12-29（日本時間）に利用量を Billing API と GraphQL で確認し、Cloudflare Free の独自ドメインで検証した。通常設定は 15 分間隔、検証時だけ 1 分間隔。Cron 登録から約 10 分後に合成 RSS 2 件の初回公開を確認した。

RSS を新着 1 件と修正 1 件に差し替え、手動公開なしで約 1 分後に一覧が新着・修正・掲載外の過去回の順で 3 件になった。既存 2 件の URL は同じで、掲載外の回の説明と音源リンクも残った。R2 には 2 版と `current` の計 10 オブジェクトがあった。DO 再起動、競合、保存失敗後の 304 による再公開はローカルの Workers テストで確認した。

Cron 設定を空にし、Worker 2 個、DO 名前空間、DNS レコード 2 件、R2 の全オブジェクトと専用バケットの撤去を確認した。変更時は過去回を含む一括生成のため、対応規模はこの試験から一般化できない。

## Step 2 — Cloudflare への公開（完了）

2026-12-29（日本時間）に Cloudflare Free の検証用独自ドメインで合成 RSS 1 件を公開。幅 360 px の Chromium で一覧、各回、CSS、配信元のテスト音声の再生と一覧への復帰を確認した。認証なしの公開は 401、内部キーへのアクセスは 404 だった。

壊れた XML での更新は 502 となり、トップ・各回・CSS の内容は更新前と一致し、再生もできた。修正後は同じ回の URL で新タイトルに切り替わった。R2 書き込み途中の障害はローカルの Workers テストで検証した。

デプロイ直後に DNS 解決失敗と Cloudflare 1104（Script not found）が一時的に発生した。設定変更なしで再試行に成功。検証用 Worker 2 個、DO 名前空間、DNS レコード 2 件、R2 バケットと中身は撤去を確認した。

## Step 0 — 実現可能性の検証（完了）

2026-12-28 に [検証タスク 13 件](../openspec/changes/archive/2026-12-28-validate-cloudflare-architecture/tasks.md)を完了。Cloudflare Free で合成 RSS 5,000 件の分割生成を確認した。一括処理の制約、未検証の復旧動作や費用は[検証結果](step0-results.md)に記録した。[構成案](architecture.md)の採否は各機能を作る段階で決める。

## v1.0 — 静的サイトとメタデータの保存

| Step | 範囲 | 完了の目安 |
|---|---|---|
| 1 | ローカル生成 | RSS URL から番組紹介・一覧・各回を生成し、スマートフォンでも配信元の音声を再生できる |
| 2 | Cloudflare への公開 | 自分のドメインで生成済みサイトを閲覧でき、公開失敗時も前回のサイトが残る |
| 3 | 自動更新と永続化 | 新着や修正が自動で反映され、RSS から外れた過去回と既存 URL が残る |
| 4 | カスタマイズ | 配信者が設定と外観を変更できる |
| 5 | 導入手順の検証 | 別の配信者が手順に沿って自分の環境で公開・更新できる |
| 6 | 大規模番組への対応 | 分割生成を中断後に自動再開でき、完成した版だけが公開される |
| 7 | 運用面の改善 | 個別非公開・差分生成・旧版整理を検証し、無料枠の試算を再現できる |
| 8 | 実番組での運用検証 | 標準設定復帰後 24 時間の運用結果と導入手順の改善点を記録する |
| 9 | 概要欄のリンク | 本文の URL と文言付きリンクを安全に開ける |
| 10 | RSS の巻き戻り防止 | 更新日時が古い RSS を除外し、保存済みの内容で設定変更と公開再試行を続けられる |
| 11 | OGP | トップと各回の共有プレビューを確認できる |
| 12 | ラベル設定 | トップのラベルを変更・非表示にできる |
| 13 | ページネーション | 全件表示と件数指定のページ分割を選べる |
| 14 | リリース候補の品質検証 | 実番組と合成番組で公開・更新・復旧を確認する |

## v1.0 後の構想（未決定）

以下は検討候補。採否、優先順位、対応バージョンは決めていない。利用者の要望と運用・保守の負担を踏まえて判断する。

- **音源アーカイブ** — v1.0 は配信元の音源を参照する。保存やミラー配信を検討する際は[明示的な選択](decisions/0006-media-storage.md)、権利、保存料と削除手順を確認する。一括取り込みの参考は [PodAerie](https://github.com/simosako/podaerie)。
- **運用支援** — CLI からの公開状況の確認、対象を確認してから行う撤去の自動化、ブラウザでの設定管理。
- **利用者向け情報** — 常設デモサイト、専用ドキュメントサイト、英語・日本語以外への対応。
