# Step 21 検証記録

2027-01-02（日本時間）。[ADR 0009](decisions/0009-upgrade-and-schema-migration.md) および [add-upgrade-workflow](../openspec/changes/archive/2027-01-02-add-upgrade-workflow/proposal.md) のアップグレード基盤について、npm 公開済みの `rssspool@1.0.0` から Step 21 tarball（コミット `a4c760a`）へのアップグレード疎通を Cloudflare 実機で検証した。

## ローカル事前確認

- 実行環境: Linux x86_64、Node.js 24.24.0、npm 11.21.3。
- 配布物: 対象コミットから `npm pack` で生成した tarball（18 ファイル、86,142 bytes）。リポジトリ外の一時ディレクトリに退避し、worktree に `.tgz` は残していない。
- 既存のローカル検証（`npm test` 104 件、`npm run test:workers` 83 件、`npm run pagination:verify` 1 件）は [ADR 0009](decisions/0009-upgrade-and-schema-migration.md) および[ロードマップ](roadmap.md)に記録済み。本検証では Cloudflare 実機でのアップグレード通し確認を実施した。

## Cloudflare 実機

対象アカウントで DNS 読み取りが可能な既存ゾーン配下に、完全に未使用の一意なサブドメイン 2 つ（サイト用・合成 RSS 用）を割り当てた。既存の Worker、サイト、DNS レコード、R2 バケット、Durable Object、および認証設定は変更していない。検証用プロジェクトの秘密保存先はリポジトリ外の隔離ディレクトリ（`RSSSPOOL_SECRET_DIR`）を指定し、ディレクトリ `0700`・秘密ファイル `0600` を確認した。

### フェーズ 1: 公開済み `rssspool@1.0.0` での初回デプロイ

1. リポジトリ外の一時ディレクトリで `npx --yes rssspool@1.0.0 init show --rss <合成 RSS URL>` を実行し、`npm install` でレジストリから `rssspool@1.0.0` と `cf@1.4.0` を導入した。
2. `package.json` の `scripts` に利用者独自スクリプト（`"custom-note": "echo keep"`）を追加し、`npm run deploy -- --domain <検証ホスト> --yes` で初回デプロイした（約 24 秒、exit 0）。
3. `/`, `/ep1.html`, `/ep2.html`, `/style.css` がすべて HTTP 200 を返した。無認証 `GET /publish` は HTTP 404（`Not Found`）、認証付き `GET /publish` は HTTP 200 で `workerBuildId` と `publisherBuildId` のみを返し、`doSchemaVersion` 等の拡張フィールドを含まない v1.0.0 形式であることを確認した。
4. 合成 RSS を「第 1 回を削除し、第 3 回を追加（第 2 回は維持）」した内容（ETag 更新）へ切り替え、エッジ伝播の収束後に `npm run sync` を実行した（exit 0）。RSS から外れた過去回 `/ep1.html` を含め、`/`・`/ep1.html`・`/ep2.html`・`/ep3.html`・`/style.css` がすべて HTTP 200 であり、一覧に第 1〜3 回が掲載されることを確認した。

※補足: 合成 RSS Worker 更新直後の初回 `npm run sync` では、Cloudflare 側の旧 isolate が一時的に更新前の ETag を返したため反映されず、全連続応答が新 ETag に収束した後の再 `npm run sync` で反映を確認した（Step 21 の不具合ではなく合成 RSS Worker 再デプロイ直後の伝播遅延）。

### フェーズ 2: Step 21 tarball へのアップグレード

1. `show/` で `npm install <Step 21 tarball>` を実行して `rssspool` を Step 21 版へ置き換えた（`dependencies.cf` は `"1.4.0"` のまま、`node_modules/rssspool/src/commands.js` に `upgrade` 実装が存在することを確認）。
2. `npx rssspool upgrade --dry-run` を実行した（exit 0）。Node.js 要件 OK、`package.json` の更新予定（`dependencies.cf`: `1.4.0 -> ~1.4.0`、`scripts.upgrade` 追加）、v1.0.0 旧版 Worker の後方互換読み取り（`現在のクラウド: v1.0.0 旧版 Worker（DO スキーマ v1）`）と更新後の構成（`RssSpool 1.0.0、compatibility_date 2026-12-28、DO スキーマ v1`）、ビルド・`cf` 検証成功が表示された。実行前後で `package.json` と `.gitignore` の SHA-256 は完全一致し、完全無変更であることを確認した。
3. `npx rssspool doctor` を実行した（exit 0）。読み取り専用診断で `クラウド稼働状態（v1.0.0 旧版 Worker）: DO スキーマ v1（拡張メタデータ未対応）` を確認した。
4. `npx rssspool upgrade --yes` を実行し、足場同期・既存バケット／Worker／秘密の再利用・再デプロイ・ビルド反映確認・公開完了まで exit 0（約 25 秒）で完了した。

### フェーズ 3: アップグレード後の実機確認

- `show/package.json`: `dependencies.cf` が `"~1.4.0"`、`scripts.upgrade` が `"rssspool upgrade"` になり、利用者独自の `"custom-note": "echo keep"` が保持された。`.gitignore` は標準項目を満たしており変更不要だった。
- 認証付き `GET /publish`: HTTP 200 で `workerBuildId`・`publisherBuildId`（一致）・`rssspoolVersion: "1.0.0"`・`compatibilityDate: "2026-12-28"`・`doSchemaVersion: 1`・`targetSchemaVersion: 1`・`r2Format: 2`・`schemaCompatible: true` を返した。Cloudflare 実機の DO SQLite 上でも `schema_version` テーブルによるスキーマ版管理が正常に動作した。
- 無認証 `GET /publish`: HTTP 404（`Not Found`）で内部情報を開示しなかった。
- `npm run doctor`: exit 0。`クラウド稼働状態: RssSpool 1.0.0、compatibility_date 2026-12-28、DO スキーマ v1（目標 v1、R2 形式 v2）` を表示した。
- `.rssspool-state/deploy.json`: `compatibilityDate`・`doSchemaVersion`・`targetSchemaVersion` をキャッシュ保存していないことを確認した。
- 配信と同期: RSS から外れた過去回 `/ep1.html` を含め、`/`・`/ep1.html`・`/ep2.html`・`/ep3.html`・`/style.css` がすべて HTTP 200 で更新前と同一サイズ（`/` 1,712 bytes、第 1〜3 回を掲載）。`npm run sync` は exit 0 で完了し、Cron スケジュール API に `*/15 * * * *` が維持されていることを確認した。

## 撤去と確認範囲

- サイト用 Worker の Cron スケジュール解除、検証用 Custom Domain 2 件（サイト用・合成 RSS 用）の削除、サイト用 Worker（付随する SQLite DO 名前空間含む）の削除、専用 R2 バケットの全 12 オブジェクト削除およびバケット削除、合成 RSS 用 Worker の削除を実行した。
- 撤去後の API 確認で、開始前後のリソース一覧が完全一致した（Worker 3、カスタムドメイン 0、DO 名前空間 1、R2 バケット 2、DNS 読み取り可能な対象ゾーンの DNS レコード 9、両ゾーンの Worker ルート 0）。
- リポジトリ外の一時作業ディレクトリおよび検証用 `RSSSPOOL_SECRET_DIR` を削除し、存在しないことを確認した。
- 検証中に Step 21 の不具合は確認されなかった。

## 未検証範囲

- 実際の `v1 → v2`（または多段）DO SQLite スキーマ移行および誤ダウングレード拒否（HTTP 426）の実機検証は、現行の公開スキーマ版が `1` のためローカル `workerd`（`npm run test:workers`）での検証のみ。
- macOS / Windows、OAuth 対話ログイン、npm レジストリへ公開済みの Step 21 以降パッケージからの直接アップグレード、`rssspool upgrade` の対話確認経路、実番組データおよび大規模サイトでの実機アップグレードは未検証。
- `git push`、PR 作成・マージ、OpenSpec アーカイブ、`npm publish` は行っていない。
