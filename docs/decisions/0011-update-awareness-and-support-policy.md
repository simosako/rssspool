# ADR 0011: 更新・非推奨の気づき導線とサポート方針

## Status

Accepted — Step 23（`add-update-awareness-and-support-policy`）で実装・コードおよび公開ドキュメントレビュー・ローカル検証を完了。

## Context

Step 21（[ADR 0009](0009-upgrade-and-schema-migration.md)）で `rssspool upgrade` と認証付き `GET /publish` によるクラウド実状態取得を、Step 22（[ADR 0010](0010-github-actions-ci.md)）で任意の GitHub Actions / Dependabot 自動更新を整備した。しかし、次の 2 点が残っている。

1. **ローカル単独運用での気づき導線の不足:** `doctor` はクラウドの稼働版や `compatibilityDate` を表示するのみで、ローカル版や `workerCompatibilityDate` とのズレ、プロジェクト足場（`package.json` / `.gitignore`）の更新余地、npm レジストリ上の新バージョンの有無を警告・案内していない。
2. **互換性・サポート方針の未明文化:** [SECURITY.md](../../SECURITY.md) にサポート対象バージョン（Supported Versions）の記載がなく、セマンティックバージョニングの扱い、Node.js・`cf`・`compatibility_date` の保守方針、非推奨（Deprecation）の事前告知ルールが公開文書に定義されていない。

## Decision

1. **`doctor` におけるローカル・クラウド差分および足場ズレの警告**
   - `doctor` は既存の認証付き `GET /publish` の結果とローカルの `rssspool` 版・`workerCompatibilityDate`・`targetSchemaVersion` を比較し、以下の場合に非致命の警告（`warnings`）と次の行動（`npm run upgrade` や変更履歴の確認）を示す。
     - クラウド稼働版がローカル版より古い（または v1.0.0 旧版 Worker のまま未更新）。
     - クラウドの `compatibilityDate` がローカルビルドの `workerCompatibilityDate` と異なる。
     - クラウドの `doSchemaVersion` がローカルの `targetSchemaVersion` より古く、次回更新に不可逆なデータベース移行が含まれる。
   - `doctor` は既存の `planProjectScaffoldSync` を読み取り専用で呼び出し、`package.json`（`cf` レンジ・不足標準 `scripts`）や `.gitignore` に更新余地がある場合も `npm run upgrade` を案内する。
2. **`doctor` 限定・非致命・抑止可能な npm 最新版チェック（案 1A）**
   - 新規外部依存は追加せず、Node.js 標準の `fetch` で `https://registry.npmjs.org/rssspool/latest` を 3 秒タイムアウト・`redirect: "manual"` で取得し、厳密な安定版 semver（prerelease 除外）のみを現行版と比較する。
   - パッチ／マイナー更新がある場合は `npm install rssspool@latest` と `npx rssspool upgrade` を案内し、メジャー更新がある場合は破壊的変更と変更履歴・移行手順の確認を促す。
   - 通信失敗・タイムアウト・リダイレクト・不正応答が発生しても `doctor` の終了コードを失敗（非ゼロ）にしてはならない。`preview`・`deploy`・`sync`・`upgrade` では npm レジストリへの自動問い合わせを行わない。
   - `CI` 環境変数（truthy）、`RSSSPOOL_NO_UPDATE_CHECK` / `NO_UPDATE_NOTIFIER`（`1` または `true`）、および `--no-update-check` オプションで問い合わせを確実に抑止できるようにする。
   - 認証失敗や `cf` 未導入でクラウド診断へ進めない場合でも、ローカルだけで完結する npm 最新版チェック・足場ズレ確認・Node.js 判定の結果を表示する。
3. **Node.js 判定は最小対応下限と推奨下限の 2 段管理（LTS 判定・EOL 日付テーブル非採用）**
   - `engines.node`（現在 `>=24`）を下回る実行環境は従来通りエラー（`FAIL`）で停止する。
   - LTS かどうか（奇数メジャー版）の判定や Node.js 各版の EOL 日付テーブルのハードコードは行わず、保守コストを抑える。
   - 代わりに、稼働可能な下限（`engines.node`）とは別に推奨下限（`recommendedNodeRange`、現在は同じく `>=24`）を定義し、`engines.node` は満たすが推奨下限未満（＝稼働可能な最小ラインで動かしている状態）のときに `doctor` が警告を出す仕組みとする。これにより、現在は Node.js 24 利用者へ不要な警告を出さず、将来 Node.js 26 以降を推奨へ引き上げたタイミングで最小ライン利用者へ即座に警告を出せる。
4. **サポート・互換性方針の英日明文化（案 3A）**
   - [SECURITY.md](../../SECURITY.md) / [SECURITY_ja.md](../../SECURITY_ja.md) に **Supported Versions** セクションを追加し、最新のマイナーライン（例: `1.2.x`）のみをバグ・セキュリティ修正の対象とする方針を明記する。
   - 新設の `docs/support.md` / `docs/support_ja.md` に、SemVer 運用ルール（Patch / Minor / Major）、DO SQLite 順方向移行とダウングレード拒否、Node.js・`cf`・`compatibility_date` の保守方針、非推奨（最低 1 マイナー版以上の事前告知）ポリシー、Cloudflare プラットフォーム依存の境界を簡潔にまとめ、`README*` および `docs/operations*` から相互リンクする。
5. **今回のスコープ外（YAGNI）**
   - `.github/workflows/rssspool.yml` のテンプレート古さ検知と、`hiddenEpisodes` 旧パス形式（`episodes/<32hex>.html`）に対する CLI 非推奨警告は今回実装しない。必要が生じた時点で別途検討する。

## Alternatives Considered

- **npm 最新版チェックを行わない（案 1B）:** 実装はさらに軽いが、GitHub Actions / Dependabot を使わないローカル単独運用の利用者がセキュリティ修正や新機能に気づく手段が残らないため不採用。
- **Node.js の奇数版（非 LTS）警告や EOL 日付テーブルをコードに持つ（案 2A / 2B）:** 毎年の Node.js リリースごとに保守が発生し、奇数版でも実害がない場合があるため見送る。下限の更新は RssSpool 側の `engines.node` と `recommendedNodeRange` の管理に一本化する。
- **サポート方針を `docs/operations.md` に直接追記する（案 3B）:** 運用手順書が肥大化し、利用前に確認したいサポート・互換性の約束が見つけにくくなるため、`SECURITY*.md`＋`docs/support*.md` に分離する。
- **`preview` や `deploy` でも毎回 npm 最新版チェックを行う:** 静的生成のオフライン完結性や CI / 自動実行の決定性を損なうため、診断専用の `doctor` のみに限定する。

## Consequences

- ローカル単独運用の利用者も `npm run doctor` を実行するだけで、新バージョンの有無、クラウドとの差分、足場の更新余地、将来の Node.js 引き上げ予告に気づける。
- CI 環境やオフライン環境では外部問い合わせが自動または明示的に抑止され、既存の非対話契約とテストの決定性を維持できる。
- 利用者・コントリビュータ双方が「どの版がサポート対象か」「いつ破壊的変更が入り得るか」を英日で参照できるようになる。

## Verification

- 2027-01-02 ローカル検証（Linux x86_64、Node.js v24.24.0、レビュー修正 `db9e084` 反映後）:
  - `npm test`: 111 件成功（0 件失敗、`deploy` 実行中へ `doctor` 専用警告が混入しない回帰検証を含む）
  - `npm run test:workers`: 83 件成功（`benchmark/recovery.workers.js` 2 件、`workers/new-features.workers.js` 13 件、`workers/site.workers.js` 68 件）
  - `npm run pagination:verify`: 1 件成功（合成 5,000 件・1 件表示の初回・中断・再開・解除・GC）
  - `npm pack --dry-run`: 19 ファイル構成（96.4 kB、unpacked 428.1 kB）、新規外部依存ゼロ・不要ファイル非混入
  - `/tmp` クリーン環境への tarball 導入: 英日 `doctor --help` で `--no-update-check`・`RSSSPOOL_NO_UPDATE_CHECK=1`・`NO_UPDATE_NOTIFIER=1` を確認、`init` 直後の `doctor --no-update-check --lang ja` でローカル Node.js 判定と `cf` 未導入案内を確認（検証後 `/tmp` 一時ディレクトリを削除）
  - 公開文書リンク・アンカー整合チェック: 24 ファイル・204 リンク、エラー 0 件
  - `OPENSPEC_TELEMETRY=0 openspec validate --all --strict`: 7 件成功（0 件失敗）
  - `git diff --check`: 異常なし
  - ソースコード新規コメント検査: 0 件
- 未確認: 公開済み npm レジストリ（`https://registry.npmjs.org/rssspool/latest`）に対する実通信による更新通知表示、および将来の `recommendedNodeRange` 引き上げ時の実環境表示（単体・モックテストでは検証済み）。
