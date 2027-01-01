# Step 16 検証記録と Cloudflare Free 実機検証手順

`simplify-cloudflare-setup` のローカル検証結果（タスク 1.1〜3.2）と、 Cloudflare Free 実機検証（タスク 3.3〜3.4）の再現手順を記録する。ローカル結果と Cloudflare Free 実機の結果は明確に分けて管理する。

## ローカル検証の結果（完了・タスク 1.1〜3.2）

- 検証環境：Node.js 24.24.0 / npm 11.21.3（Linux）
- 採用した構成（詳細は [ADR 0007](decisions/0007-deployment-and-configuration.md) を参照）：
  - 番組プロジェクトのローカル依存：`cf@1.4.0`（`package.json` 固定、グローバル `cf`・Wrangler・自動ダウンロード不使用）
  - ビルド：`esbuild@0.28.2` により番組内一時ディレクトリ `.rssspool-build-*` に Build Output Specification v1（`.cloudflare/output/v1/`）を出力し、検証済み `rssspool.json`・`custom.css`・`src/style.css` を `esbuild` の `json` / `text` loader で単一 ESM バンドル `bundle/index.js` へ安全にインライン化。`node_modules` は書き換えない。
  - 配布物（`npm pack`）：16 ファイル。`src/worker.js`、テスト、開発用資料、シークレット、生成物は含まない。
- 自動テスト結果：
  - `npm test`：66 件成功（模擬 `cf` と模擬 HTTP による未認証、権限不足、ローカル `cf` 欠落時の PATH 回避、DNS/Worker/R2/DO 衝突、`--yes` 時の衝突保護、公開済み R2・非公開確認不能・`creation_date` 欠落の停止、`deploy_worker` 途中失敗後の同名 Worker 上書き防止とデプロイ後 `workers get` 失敗の検出、Worker `references.domains`＋`meta.origin_worker_id` 照合・承認後の状態変化（TOCTOU）検出、不完全状態ファイル保護、対話ログイン・アカウント選択・費用案内・承認/中止、途中失敗からの安全再開、同一版再デプロイ、`--rotate-publish-token` 失敗時の既存ローカル秘密保持、環境入力 `RSSSPOOL_PUBLISH_TOKEN` の非永続化とプロジェクト外信頼済み宛先・`--domain` 照合、リダイレクト拒否、200/202/409/401/422/502/通信失敗の各応答・終了コード、秘密漏えい防止を含む）
  - `npm run test:workers`：68 件成功（ベンチマーク 2 件＋サイト 66 件）
  - `npm run pagination:verify`：1 件成功
  - `openspec validate --all --strict`：全件成功
- リポジトリ外での実 tarball 検証（クラウド書き込み・ログインなし）：
  - `npm pack` で生成した `rssspool-1.0.0.tgz` を一時ディレクトリに導入し、`rssspool --version`・`--help`・各サブコマンドヘルプ、`rssspool init` を確認した。
  - 初期化先で `npm install`（実 `cf@1.4.0` と tarball）を実行し、認証なしで `npm run preview` と `rssspool.json` / `custom.css` 反映を確認した。
  - 隔離された空の `HOME` で `npm run doctor -- --domain podcast.example.com` を実行し、設定・ローカル `cf v1.4.0` 検出・未認証判定・未確認事項表示・非ゼロ終了（ログイン起動なし）を確認した。
  - 同じ隔離環境で `npm run deploy -- --dry-run --domain podcast.example.com` を実行し、実 `esbuild` ビルド＋実 `cf@1.4.0 deploy --prebuilt --dry-run --provision=false`＋実 `cf@1.4.0 workers triggers deploy --prebuilt --dry-run` の成功と、一時ディレクトリの後片付けを確認した。

## Cloudflare Free 実機検証（2027-01-01、時刻は JST）

Linux のリポジトリ外で tarball をインストールし、API トークンとアカウント ID で実行した。検証用の独自ドメインと合成 RSS を使用した。最小権限の特定、実ブラウザでの OAuth 認証、他 OS での動作は未確認。

- 16:52 頃、初回構築で非公開 R2、SQLite 付き Publisher、独自ドメイン、Secret、15 分間隔の Cron を確認した。workers.dev とプレビュー URL は無効。初回 HTTPS 通信は失敗し、その後の同期で HTTP 422 を検出した。ログでは設定がオブジェクトとして渡っていなかった。設定・CSS のバンドル内への取り込みと、DNS の origin_worker_id を独自ドメイン ID と照合する修正を行った。
- 16:58、修正版の配布物で同じ環境を更新した。検証用のローカル秘密を取得できなかったため明示的に再発行した。直後の 401 から約 7 秒後、同じ秘密で手動同期が 202 になり、Alarm で 25 回分の公開が完了した。
- 17:00 の定期同期はログで確認できなかった。17:02 に RSS を第 2〜26 回にした状態で CSS を変更して再デプロイした。Worker、独自ドメイン、バケットの識別情報は同一で、SQLite 付き DO と DNS は各 1 件。第 1 回は元の URL で取得できた。
- 再デプロイ直後は 200 でも CSS が旧版のままで、約 11 秒後の同期でも変わらなかった。新しいバンドルに CSS が含まれることを確認し、約 48 秒後の再同期で独自 CSS と既存のアクセント色を確認した。反映待ちの間に旧版が処理した可能性がある。

- 17:03 に第 27 回まで公開し、その後、配信元を第 4〜28 回に変更した。17:15:17 に Cron の実行をログで確認し、17:15:20 には手動操作なしで全 28 回が一覧に揃った。RSS から外れた第 1 回を元の URL で取得できた。
- 17:15〜17:16、修正版（a5054a6）の tarball で、認証付き GET による Worker と Publisher のビルド照合、POST での再照合を確認した。CSS と秘密の同時更新は 23 秒、同じ配布物で CSS だけの再更新は 21 秒かかった。両方で完了直後に新しい CSS と既存のアクセント色を取得し、番組名、過去回の URL、リソースの同一性を確認した。通常の手動同期も成功した。今回は長時間の反映待ちは発生せず、旧版継続時のタイムアウトや誤った版の拒否はローカルテストで確認した。
- 17:16 に番組と合成 RSS 用の Worker 2 件、R2 オブジェクト 39 件と専用バケットを撤去した。両ホストの DNS、対象 Worker、DO 名前空間、バケットの残存は各 0 件。初回構築から修正を重ねた同一環境での結果であり、最終配布物だけを使った新規導入の通し検証は Step 19 で行う。

## 実機での検証項目

以下はローカル検証では確認できないため、Cloudflare Free の専用検証先で実測・確認する必要がある。

- `cf@1.4.0` の `cf workers get` 実応答（`id`、`created_on`、`references.domains` の `id`/`hostname`/`zone_id`）、`cf dns records list`（`AAAA` / `100::` / `proxied: true` / `meta.read_only: true` / `meta.origin_worker_id === references.domains[].id`）、`cf r2 buckets create`/`get` の `creation_date`、および `cf r2 buckets domains managed get`/`custom list` の実応答形式が再デプロイ照合と一致すること
- `cf@1.4.0` の Build Output Specification v1（`exports.Publisher` による宣言的 `storage: "sqlite"`）で新規環境に SQLite 付き Durable Object が作成され、同一版の再デプロイで SQLite 内の過去回・公開版情報が保持されること
- `cf r2 buckets create` で作成した非公開 R2 バケットに `r2.dev`・カスタムドメインが付かず、`cf deploy --prebuilt --provision=false --secrets-file ...` で独自ドメイン・Cron（`*/15 * * * *`）・`workers.dev` 無効・プレビュー URL 無効・`PUBLISH_TOKEN` 登録が一貫して反映されること
- API トークン（または `cf auth login` OAuth）での初回構築、手動 `npm run sync`、実 Cron による定期同期、21 件以上の分割公開（HTTP 202 + Alarm 完了）の成立
- 初回デプロイ直後の TLS 証明書伝播遅延時の挙動と、必要に応じた `npm run sync` での復旧
- RSS から過去回が外れた後に `custom.css` を変更して同一版を再デプロイした際、リソースが重複作成されず、過去回が元の URL で閲覧でき、変更後 CSS と既存設定が維持されること

## 再現可能な Cloudflare Free 実機検証手順（タスク 3.3〜3.4）

> 注意：以下は実際の Cloudflare アカウントへ書き込みを行う手順である。本番利用中のサブドメインや既存リソースは使用せず、検証専用の未使用サブドメイン（例：`step16-verify.<your-zone>`）と検証用アカウントを用いること。資格情報（API トークンや `PUBLISH_TOKEN`）をコマンド出力・ログ・リポジトリへ残さないこと。

### 事前準備

1. 対象 Cloudflare Free アカウントで以下を確認する。
   - 検証用のアクティブな独自ドメインゾーンがあること
   - Cloudflare Dashboard で R2 が有効化されていること（RssSpool は自動有効化や課金変更を行わない）
   - 検証用サブドメインに既存 DNS レコードがないこと
2. 配信元 RSS として、エピソード増減（例：初回 25 件 → 更新で先頭追加＋旧回削除）を制御できる公開 HTTPS RSS URL を用意する（分割公開 202 確認のため 21 件以上を推奨）。
3. 認証方式を選ぶ。
   - 対話認証：`npm run deploy` 実行時にブラウザ認証（`cf auth login`）へ進む
   - 非対話認証：必要な権限を持つ API トークンとアカウント ID を環境変数へ設定する（シェル履歴に残らない方法を使用）
     - `CLOUDFLARE_API_TOKEN`（推奨権限：Account `Account Settings:Read` / `Workers Scripts:Edit` / `Workers R2 Storage:Edit`、対象 Zone `Zone:Read` / `DNS:Read` / `Workers Routes:Edit`）
     - `CLOUDFLARE_ACCOUNT_ID`

### 手順 A：配布物からの初期化と事前診断（タスク 3.3 前半）

リポジトリ直下で tarball を生成し、リポジトリ外の一時ディレクトリに導入する。

```bash
WORK_DIR="$(mktemp -d)"
TARBALL="$WORK_DIR/$(npm pack --pack-destination "$WORK_DIR" | tail -n 1)"
mkdir -p "$WORK_DIR/runner"
printf '{"name":"runner","private":true}\n' > "$WORK_DIR/runner/package.json"
(cd "$WORK_DIR/runner" && npm install --no-audit --no-fund "$TARBALL")

TEST_DOMAIN="step16-verify.example.com"
TEST_RSS="https://your-test-feed.example.com/feed.xml"

(cd "$WORK_DIR/runner" && npx --no-install rssspool init "$WORK_DIR/show" --rss "$TEST_RSS")
node -e '
import { readFileSync, writeFileSync } from "node:fs";
const p = process.argv[1];
const pkg = JSON.parse(readFileSync(p, "utf8"));
pkg.dependencies.rssspool = "file:" + process.argv[2];
writeFileSync(p, JSON.stringify(pkg, null, 2) + "\n");
' "$WORK_DIR/show/package.json" "$TARBALL"
(cd "$WORK_DIR/show" && npm install --no-audit --no-fund)
```

認証不要の `preview` と、読み取り専用の `doctor` を確認する（`dist/` は作らずに初回公開確認をする場合は `rm -rf "$WORK_DIR/show/dist"` で消してから手順 B へ進む）。

```bash
(cd "$WORK_DIR/show" && npm run doctor -- --domain "$TEST_DOMAIN")
```

確認ポイント：
- `doctor` がリソースを作成せず、設定・ローカル `cf v1.4.0`・認証・アカウント・ゾーン・R2・DNS/Worker/R2/DO 衝突なしを表示し、未確認事項（書き込み権限・無料枠残量・実 HTTPS/TLS）を区別して終了コード 0 で終わること。

### 手順 B：初回公開と分割公開・手動・定期同期の確認（タスク 3.3 後半）

```bash
printf '{"title":"Step 16 Verify Show","accentColor":"#245abc","siteUrl":"https://%s"}\n' "$TEST_DOMAIN" > "$WORK_DIR/show/rssspool.json"
rm -rf "$WORK_DIR/show/dist"
(cd "$WORK_DIR/show" && npm run deploy -- --domain "$TEST_DOMAIN")
```

確認ポイント：
- 変更前にアカウント、ホスト名、作成対象リソース（非公開 R2・Worker・SQLite 付き `Publisher`・Cron `*/15 * * * *`・独自ドメイン・`PUBLISH_TOKEN`）、無料枠超過時の課金注意と公式料金リンクが表示され、承認前は書き込まれないこと（一度 `no` で中止し、クラウドに何も作られないことも確認推奨）。
- 承認後に `dist/` なしでクラウド生成され、HTTP 200（または 21 件以上で HTTP 202 と照合用 ID）が表示されること。初回 TLS 伝播遅延で通信失敗した場合は数分待ってから `npm run sync` を実行する。
- 生成された秘密がプロジェクト内（`rssspool.json`、`.rssspool-state/deploy.json` 等）や端末出力に含まれないこと。
- `https://$TEST_DOMAIN/`、`https://$TEST_DOMAIN/style.css`、各回 URL にアクセスし、一覧・各回・CSS・音声リンクが表示されること。
- Cloudflare Dashboard またはローカル `cf`（`./node_modules/.bin/cf`）で以下を確認する：
  - R2 バケットの `r2.dev` と R2 カスタムドメインが無効（非公開）であること
  - Durable Objects 名前空間 `Publisher` が SQLite バックエンドであること
  - Worker の `workers.dev` とプレビュー URL が無効であること
  - Cron トリガー `*/15 * * * *` が設定されていること
- 配信元 RSS を更新して手動 `npm run sync` を実行し、反映を確認する（別環境で `RSSSPOOL_PUBLISH_TOKEN` を使う場合は `npm run sync -- --domain "$TEST_DOMAIN"` のように独立した明示宛先を指定する）。さらに RSS を更新し、15 分後の実 Cron で自動反映されることを確認する。

### 手順 C：過去回保持・CSS 変更・同一版再デプロイの確認（タスク 3.4）

1. 現在の公開サイトから、古い回の公開 URL（例：`https://$TEST_DOMAIN/episodes/<hash>.html`）を記録する。
2. 配信元 RSS からその古い回を削除する。
3. 番組プロジェクトの `custom.css` を変更する（例：`h1 { letter-spacing: 0.04em; }`）。
4. 同じ版で同じ対象へ再デプロイを 2 回続けて実行する。

```bash
printf 'h1 { letter-spacing: 0.04em; }\n' > "$WORK_DIR/show/custom.css"
(cd "$WORK_DIR/show" && npm run deploy -- --domain "$TEST_DOMAIN")
(cd "$WORK_DIR/show" && npm run deploy -- --domain "$TEST_DOMAIN")
```

確認ポイント：
- 既存の検証済み R2 バケット・Worker・`PUBLISH_TOKEN` が再利用され、Worker・R2 バケット・DO 名前空間・DNS レコードが重複作成されないこと。
- RSS から外れた過去回が元の URL のまま HTTP 200 で閲覧できること。
- `https://$TEST_DOMAIN/style.css` に変更した `custom.css` が反映され、`rssspool.json` の既存設定（`title`・`accentColor`・`siteUrl`）も維持されていること。

### 手順 D：検証用リソースのみの撤去（タスク 3.4）

`.rssspool-state/deploy.json` に記録された検証用の `workerName`、`bucketName`、`hostname` だけを対象に撤去する。他の本番・開発リソースには触れないこと。

```bash
STATE="$WORK_DIR/show/.rssspool-state/deploy.json"
WORKER_NAME="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).workerName)' "$STATE")"
BUCKET_NAME="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).bucketName)' "$STATE")"
PROJECT_ID="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).projectId)' "$STATE")"
CF="$WORK_DIR/show/node_modules/.bin/cf"

"$CF" workers delete "$WORKER_NAME"
```

R2 バケット内の検証用オブジェクトをすべて削除した後、検証用バケットを削除する（オブジェクトが残っているとバケット削除は失敗する）。その後、検証用サブドメインの DNS レコードが残っていないこと、Dashboard で Worker・DO・R2 バケットが撤去されたことを確認し、ローカルの検証用一時ディレクトリと検証用シークレットファイル（`${XDG_STATE_HOME:-$HOME/.config}/rssspool/secrets/${PROJECT_ID}.json`）を削除する。

```bash
rm -f "${XDG_STATE_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}}/rssspool/secrets/${PROJECT_ID}.json"
rm -f "${XDG_STATE_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}}/rssspool/secrets/targets/${PROJECT_ID}.json"
rm -rf "$WORK_DIR"
```
