# Step 19 引き渡しチェックリスト（`verify-public-installation`）

Step 18（`prepare-public-documentation`）で整備した公開ドキュメントと配布物を使い、**Node.js 24 と npm のみ導入済みのクリーン環境**で第三者視点の導入・公開・更新・復旧・撤去を通し検証するための内部資料である。

> **注意:** 本資料に含まれる tarball 差し替え手順は npm 公開前（`package.json` が `"private": true` の間）の検証専用であり、公開ガイド（`README*.md`、`docs/quick-start*.md` など）には含めない。

## 1. npm 公開前の tarball 差し替え手順（検証専用）

リポジトリ直下で tarball を作成し、リポジトリ外の一時ディレクトリに展開・導入する。

```bash
WORK_DIR="$(mktemp -d)"
TARBALL="$WORK_DIR/$(npm pack --pack-destination "$WORK_DIR" | tail -n 1)"
mkdir -p "$WORK_DIR/runner"
printf '{"name":"runner","private":true}\n' > "$WORK_DIR/runner/package.json"
(cd "$WORK_DIR/runner" && npm install --no-audit --no-fund "$TARBALL")

TEST_DOMAIN="step19-verify.example.com"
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

`npx rssspool init` の代わりに上記を使う点だけ読み替え、以降は公開ガイド（英語版または日本語版）どおりに進めて手順に曖昧さや抜けがないか確認する。

## 2. 通し検証チェックリスト（英語正本・日本語訳それぞれ）

### A. 入口とローカル試用（Part 1）

- [ ] `README.md`（GitHub・npm 紹介想定・`node_modules/rssspool/README.md`）の全リンク・画像 URL が有効であること
- [ ] `README_ja.md` と `docs/*_ja.md` の相互リンク・画像表示が有効であること
- [ ] Node.js 24 と npm のみ（グローバル `cf` / Wrangler なし）で `init` → `npm install` → `npm run preview` → `dist/index.html` の確認まで完了できること
- [ ] 英語ガイド（`docs/quick-start.md`）＋英語 CLI（`--lang en`）で問題なく完了できること
- [ ] 日本語ガイド（`docs/quick-start_ja.md`）＋日本語 CLI（`--lang ja`）で問題なく完了できること
- [ ] 日本語 CLI × 英語サイト、英語 CLI × 日本語サイトの独立動作と、番組原文が翻訳されないことを確認すること
- [ ] `docs/configuration*.md` の JSON 例（`rssspool.feed.json`、`rssspool.json`）と `custom.css` を反映し、`podcastLabel` 変更・非表示・`episodesPerPage` 分割・`hiddenEpisodes`・`siteUrl` を `preview` で確認すること

### B. Cloudflare 初回公開（Part 2）

- [ ] 未認証で `npm run doctor -- --domain <host>` を実行し、ログインを開始せず読み取り専用で終了すること
- [ ] R2 手動有効化と費用確認（`docs/costs*.md`）の案内が実際の Cloudflare UI に沿っていること
- [ ] `npm run deploy -- --dry-run --domain <host>` がクラウド書き込みなしで成功すること
- [ ] `npm run deploy -- --domain <host>` で計画確認・費用注意・承認（`[y/N]`）を経て初回公開が完了すること（一度 `n` で中止してクラウド変更がないことも推奨）
- [ ] 公開後（200 または 202 完了後）に `/`、`/style.css`、`/page-N.html`、各回 URL、音声再生、概要欄リンク、OGP タグを確認すること

### C. 更新・非公開・復旧

- [ ] RSS 更新後に `npm run sync`（手動同期）および 15 分 Cron（自動同期）で反映されること
- [ ] 配信元から外れた過去回が同じ URL で保持されること（ローカル `preview` との違い）
- [ ] `rssspool.json`（`hiddenEpisodes` を含む）と `custom.css` の変更が `npm run deploy` で HTTP 304 時も反映され、非公開回が HTTP 404 かつ一覧から消えること
- [ ] 不正な `rssspool.json` や壊れた RSS で前回公開版が維持されること
- [ ] `docs/operations*.md` の障害対応表（認証・権限・衝突・409・422・502・10001・再試行と `--rotate-publish-token` の使い分け）に迷いがないこと

### D. 一時停止・手動撤去

- [ ] Cloudflare ダッシュボードから Cron を削除し、サイトを維持したまま自動更新を停止できること
- [ ] `.rssspool-state/deploy.json` の識別子と照合して、独自ドメイン解除・DNS 確認・Worker 削除（DO 消失確認）・R2 オブジェクト全削除・バケット削除を完了できること
- [ ] ローカル秘密保存先（`${XDG_STATE_HOME:-${XDG_CONFIG_HOME:-~/.config}}/rssspool/secrets/`）の対象ファイル・`.rssspool-state/`・検証用 API トークンを後始末できること

## 3. 未確認・OS 別に記録すべき事項

Step 18 完了時点で未確認のため、Step 19 で実施可否と結果を明記すること。

- **実デスクトップでのブラウザ OAuth 認証（`cf auth login`）**: Step 16 実機検証は API トークンで実施したため未確認。
- **最小 API トークン権限の組み合わせ**: `docs/operations*.md` に記載の権限は呼び出し内容に基づく目安であり、最小セットは未検証。
- **OS 別動作**: これまでの自動検証・実機検証は Linux（Node.js 24）中心。**macOS** および **Windows**（特に `node_modules/.bin/cf.cmd` 解決、秘密保存先のパスと権限、日本語 CLI 表示）の検証範囲を明記する。
- **大規模ページ分割の Cloudflare Free 実機計測**: `episodesPerPage` を小さくした大規模番組の CPU 時間・DO 実課金 GB-s・SQLite 実課金行数は未計測。
- **実際の X / SNS 上でのカード表示**: ローカル HTML のメタタグ検査のみ完了。
- **RssSpool 公開後の npm レジストリ経由導入**: `package.json` の `"private": true` 解除と公開後の確認は Step 20（`publish-v1-release`）で行う。
