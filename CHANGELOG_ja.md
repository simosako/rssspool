# 変更履歴

[English (Original)](CHANGELOG.md)

## [1.3.0] - 2027-01-02

### 追加機能

- **`rssspool doctor` での更新・差分気づき導線（Step 23）:** 新規外部依存なし・配布 19 ファイル構成を維持したまま、`rssspool doctor`（読み取り専用）でプロジェクト足場ズレ（`package.json` の `cf` レンジ・不足標準 `scripts`・`.gitignore` 差分）、クラウド実状態との差分（旧版 `v1.0.0` Worker・版差分・`compatibility_date` 差分・未適用の不可逆 DO SQLite スキーマ移行予告）、および将来の推奨引き上げ時に最小対応 Node.js ライン使用を警告する 2 段判定（`recommendedNodeRange`、現行 `>=24`）を追加しました。
- **`doctor` 限定・非致命・抑止可能な npm 最新版チェック:** `doctor` 実行時のみ `https://registry.npmjs.org/rssspool/latest` を 3 秒タイムアウト・`redirect: "manual"` で確認します（`preview`・`deploy`・`sync`・`upgrade` では自動問い合わせしません）。パッチ／マイナー更新時は `npm install rssspool@latest && npx rssspool upgrade`、メジャー更新時は `CHANGELOG_ja.md` の確認を案内し、プレリリースは無視します。通信失敗やタイムアウトで診断を失敗させず、`--no-update-check`・`CI`・`RSSSPOOL_NO_UPDATE_CHECK=1`・`NO_UPDATE_NOTIFIER=1` で抑止できます。未認証やローカル `cf` 未導入時でもローカル結果と最新版チェック結果を表示します。
- **サポート・互換性方針の明文化（英日）:** [SECURITY.md](SECURITY.md) / [SECURITY_ja.md](SECURITY_ja.md) にサポート対象バージョン表（最新マイナー `1.3.x` のみ）を追加し、SemVer 方針、DO SQLite 順方向移行・ダウングレード拒否、Node.js・`cf`・`compatibility_date` の保守方針、非推奨の事前告知ルール、Cloudflare プラットフォーム境界をまとめた [docs/support_ja.md](docs/support_ja.md)（[English](docs/support.md)）を新設し、`README`・`docs/operations` から相互リンクしました。

### 検証済み範囲と未検証範囲

- **検証済み:** 自動テスト（`npm test` 111 件、`npm run test:workers` 83 件、`npm run pagination:verify` 1 件）、公開文書リンク・アンカー整合チェック（24 ファイル・204 リンク・エラー 0 件）、およびリポジトリ外クリーン環境での tarball 導入・英日 `doctor --help`・`doctor --no-update-check` 検証。
- **未検証:** 公開前時点での実 npm レジストリ通信による更新通知表示（モック検証済み）、将来の `recommendedNodeRange` 引き上げ時の実環境表示、新規 Cloudflare Free アカウント上での厳密な最小権限 API トークン＋生成 GitHub Actions ワークフローの通し実機実行、実際の `v1 → v2` スキーマ移行の実機実行（現行スキーマ版は `1`）、macOS・Windows での動作確認、実デスクトップでの OAuth ブラウザログイン、実番組の DNS 切替、実 X 上のカード表示、大規模ページ分割や 5,000 件規模での Cloudflare Free 実機計測。

## [1.2.0] - 2027-01-02

### 追加機能

- **任意の GitHub Actions・Dependabot 自動化オプション（Step 22）:** 新規モジュール `src/ci.js`（配布 19 ファイル構成、新規外部依存なし）により `rssspool ci init [--force] [--dry-run]` と `rssspool init <directory> --ci github` を追加。自己完結ワークフロー（`.github/workflows/rssspool.yml`：Private リポジトリ必須ガード、`permissions: { contents: read }`、`concurrency` 排他制御、Secrets 不要の PR 事前チェック、`main` push 時の自動 `deploy --yes`・不可逆スキーマ移行時の安全停止、`workflow_dispatch` での `deploy` / `upgrade` / `sync` / `doctor` と `allow_schema_upgrade` 承認）、`.github/dependabot.yml`（`rssspool`・`cf` のグループ週次更新＋`github-actions` 更新）、および `.rssspool-state/deploy.json` のみ追跡を許可する `.gitignore` 例外を一括生成します。`.rssspool-state/deploy.json` から `RSSSPOOL_DOMAIN` と `CLOUDFLARE_ACCOUNT_ID` を自動転記し、手動登録する GitHub Secrets を 2 件（`CLOUDFLARE_API_TOKEN`・`RSSSPOOL_PUBLISH_TOKEN`）に最小化しました。従来のローカル単独運用・非対話 CLI 契約は変更なし。
- **GitHub Actions 運用ガイド（英日）:** 4 ステップの Private リポジトリ導入手順、ブラウザおよび任意の `gh` CLI による安全な Secret 登録、Dependabot 更新運用、不可逆スキーマ移行時の承認手順をまとめた [docs/github-actions_ja.md](docs/github-actions_ja.md)（[English](docs/github-actions.md)）を新設。

### 改善

- **導入ドキュメントのわかりやすさ改善:** `README.md` / `README_ja.md` と `docs/quick-start.md` / `docs/quick-start_ja.md` を整理し、1 分で試せるローカルプレビューを冒頭へ配置するとともに、初回 Cloudflare 公開を迷わない 1 本道に簡潔化し、内部実装の詳細を運用・設計資料側へ切り分けました。

### 検証済み範囲と未検証範囲

- **検証済み:** 自動テスト（`npm test` 108 件、`npm run test:workers` 83 件、`npm run pagination:verify` 1 件）、一時 Git リポジトリでの `git check-ignore` 検証、リポジトリ外クリーン環境での tarball 導入および `init --ci github`・`ci init --dry-run` / 適用 / 衝突拒否 / `--force` 検証。
- **未検証:** 新規 Cloudflare Free アカウント上での厳密な最小権限 API トークン＋生成ワークフローの通し実機実行、実際の `v1 → v2` スキーマ移行の実機実行（現行スキーマ版は `1`）、macOS・Windows での動作確認、実デスクトップでの OAuth ブラウザログイン、実番組の DNS 切替、実 X 上のカード表示、大規模ページ分割や 5,000 件規模での Cloudflare Free 実機計測。

## [1.1.0] - 2027-01-02

### 追加機能

- **`rssspool upgrade` コマンドとプロジェクト足場の同期（Step 21）:** `rssspool upgrade`（`npm run upgrade`、`--domain`・`--yes`・`--dry-run`・`--allow-schema-upgrade`・`--rotate-publish-token`・`--skip-deploy`）を追加。Node.js 要件（`>=24`）を確認し、利用者の独自項目・独自スクリプトを保ったまま `package.json`（推奨 `cf` レンジと欠落した標準スクリプト）と `.gitignore` を原子的に同期し、ローカル `cf` 検証後にクラウドへ安全に再デプロイします。
- **対応レンジによる `cf` バージョン管理:** 番組プロジェクトの `cf` 指定を単一固定（`1.4.0`）からパッチ追従レンジ（`~1.4.0`、`1.4.x` 互換）へ変更し、新規外部依存なしの軽量 semver 判定を `doctor`・`deploy`・`upgrade` へ組み込みました。
- **認証付き `GET /publish` によるクラウド実状態の自己申告:** `workerBuildId`・`publisherBuildId` に加え、`rssspoolVersion`・`compatibilityDate`・`doSchemaVersion`・`targetSchemaVersion`・`r2Format`・`schemaCompatible` を返却。CLI は `.rssspool-state/deploy.json` に版をキャッシュせず毎回クラウドから正本を取得し、`v1.0.0` 旧版 Worker にも後方互換（`doSchemaVersion = 1` 扱い）で対応します。
- **DO SQLite の順方向スキーマ移行とダウングレード保護:** 専用 1 行テーブル `schema_version` を `ctx.blockConcurrencyWhile()` とステップごとの `storage.transactionSync()` で管理し、`v1.0.0` 既存データの `0 → 1` 正規化と `v1 → v2 → ...` の段階移行を実現。逆マイグレーションは提供せず、誤ダウングレード時は SQLite へ一切書き込まず拒否（HTTP 426＋`schema_downgrade_rejected` ログ）しつつ R2 静的配信を継続します。アップロード前に不可逆移行確認ゲート（`--allow-schema-upgrade`、非対話時は `--yes` のみ不許可）とダウングレード事前拒否を行います。

### 修正・堅牢化

- **セキュリティ・信頼性の強化:** 空認証 URL（`https://@host`）・スラッシュ欠落 URL・非文字列 XML・不正リンク範囲の拒否、`POST /publish` の 90 秒タイムアウト、未消費 HTTP/R2 応答ストリーム（`HEAD` 含む）の確実な解放、`isNodeScript` の先頭 256 バイト読込と FD クローズ、`redirects.txt` 上限 10,000 件の早期 422/CLI 拒否、サロゲートペア分断・範囲外年の防止、`redactText`・`isPathInside`・正規化済み `siteUrl` 比較・`hashesEqual`・マニフェスト転送の決定論的ソートを反映しました。

### 検証済み範囲と未検証範囲

- **検証済み:** npm 公開済み `rssspool@1.0.0` から `v1.1.0` 候補への Cloudflare 実機アップグレード疎通（過去回・独自スクリプト・15 分 Cron 維持と全撤去）、クリーン環境 tarball 導入、および実 `workerd` での `v1 → v2 → v3` 多段移行・途中失敗ロールバック・再起動冪等性・HTTP 426 ダウングレード保護。
- **未検証:** 実際の `v1 → v2` スキーマ移行の Cloudflare 実機実行（現行スキーマ版は `1`）、macOS・Windows での動作確認、実デスクトップでの OAuth ブラウザログイン、最小 API トークン権限の特定、実番組の DNS 切替、実 X 上のカード表示、大規模ページ分割や 5,000 件規模での Cloudflare Free 実機計測。

## [1.0.0] - 2027-01-02

### 追加機能

- **各回 URL のカスタマイズと旧 URL 転送（Step 19.5）:** `episodeUrlPattern` テンプレート（`{id}`、`{year}`、`{month}`、`{day}`、`{episode}`、`{season}`、`{slug}`）に対応し、既定はシーズン・番号による命名（`/ep8.html`、`/s2-ep8.html`、短縮 ID 代替）。HTTP 304 をまたいでも維持される SQLite 割当（重複番号の接尾辞・改名処理を含む）、改名後も維持される安定した `hiddenEpisodes` キー（`id:`＋32桁16進、従来パスも受付）、クエリを保持する HTTP 301 の任意 `redirects.txt`（版ごとに保存）、移行前の URL 照合用ローカル専用 `.rssspool/episodes.csv`。**破壊的変更:** 既定の各回パスが `episodes/<32桁>.html` から番号ベースに変わります。移行時の旧 URL には `redirects.txt` の明記が必要です。
- **RSS 2.0 からの静的サイト生成:** 番組トップ、追加一覧（`page-N.html`）、各回ページ、配信元 URL を参照する HTML `<audio>` 再生、概要欄の安全なリンク化（認証情報なしの絶対 HTTP/HTTPS）、Open Graph / X の `summary` カード（各回の `itunes:image` 優先・任意の `siteUrl`）。
- **カスタマイズ（`rssspool.json`・`custom.css`・`redirects.txt`）:** 任意の `title`、`podcastLabel`（変更・非表示）、`accentColor`、`siteUrl`、`episodesPerPage`、`episodeUrlPattern`、`hiddenEpisodes`、`redirects.txt`、`language`。
- **npm CLI 基盤（Step 15）:** 独立プロジェクト用の `rssspool init`・`rssspool preview` と、失敗時に前回出力を保持する管理済み `dist/` の入れ替え。
- **Cloudflare 導入の簡略化（Step 16）:** プロジェクト内の `cf@1.4.0` 依存（グローバル `cf`・Wrangler 不要）、`esbuild` による設定・CSS 内包バンドルとビルド ID 照合（`GET /publish`・`x-rssspool-build-id`）、および `doctor`（読み取り専用・未認証でもログイン開始なし）・`deploy`・`sync`。
- **独立した英語・日本語対応（Step 17）:** `src/i18n.js` により、サイト表示（`rssspool.json` の `language` → RSS の `channel/language` → `en`）と CLI 表示（`--lang` → `RSSSPOOL_LANG` → `LC_ALL`/`LC_MESSAGES`/`LANG` → 未設定時のみ `Intl` ロケール → `en`）を独立に切り替え。番組原文は翻訳しない。
- **信頼性と差分公開:** 15 分間隔 Cron、SQLite 付き Durable Object での過去回保持、`channel/lastBuildDate` の巻き戻り防止（未来 15 分まで）、対応表による差分更新（最大 20 件の Alarm バッチ）、R2 一時エラー `10001` の自動再試行（200 ms・500 ms・1,000 ms）、不要な所有済み旧版の自動削除（1 Cron 最大 500 キー）。
- **英日公開ドキュメントと画面例（Step 18）:** `README`、Quick Start、設定、運用、料金、セキュリティ、変更履歴、免責事項、貢献ガイドの英語正本・日本語訳と、合成番組の PC・幅 360 px スクリーンショット。

### 既知の制約

- **音源と画像は配信元参照のみ:** v1.0 は R2 に音源や画像を複製しません。初回同期前に RSS から外れた回は復元できません。
- **一時停止と撤去は手動:** 自動一時停止・自動撤去コマンドは未実装です。[運用ガイド](docs/operations_ja.md#一時停止と手動撤去)を参照してください。
- **v1.0.0 時点で未検証の範囲:** 実デスクトップでの OAuth ブラウザログイン、最小 API トークン権限の特定、macOS・Windows での動作確認、実番組の DNS 切替、実 X 上のカード表示、大規模ページ分割や 5,000 件規模での Cloudflare Free 実機計測。
- **無料枠での運用は保証されません:** 試算と制限は[料金ガイド](docs/costs_ja.md)を参照してください。

導入・設定・料金・復旧の詳細は [README_ja.md](README_ja.md) を参照してください。
