# Step 20 リリース記録（v1.0.0）

## 公開サマリ

- **バージョン:** `v1.0.0`（npm パッケージ `rssspool@1.0.0`）
- **公開日時:** 2027-01-02 00:22 UTC（npm 段階公開を経て `2027-01-02T00:24:12.527Z` に `latest: 1.0.0` 反映完了）
- **公開対象コミット（`main`）:** `98c78cd8801037c2e0a66dc42689562e39a7a36b`（[PR #15](https://github.com/simosako/rssspool/pull/15) マージ済み・CI 通過済み）
- **npm パッケージ:** https://www.npmjs.com/package/rssspool
  - Tarball: `https://registry.npmjs.org/rssspool/-/rssspool-1.0.0.tgz`
  - ファイル数: 18 ファイル（`package size: 74.6 kB`、`unpacked size: 325,282 B`）
  - `shasum`: `221ee9e0da58915ad134be7338b23ef5adf86489`
  - `integrity`: `sha512-Qu/c0DkTbnMGZ66zRWHFQv2vlZB7Jo2sriQrielKZwEKrhPrPV/kyoiyJHPMt4ex887zRjJANpalRirczXCMkg==`
- **Git タグ:** `v1.0.0`（注釈付きタグ、`98c78cd8801037c2e0a66dc42689562e39a7a36b` を参照）
- **GitHub Release:** https://github.com/simosako/rssspool/releases/tag/v1.0.0
- **リポジトリ設定:** GitHub Private Vulnerability Reporting を有効化（`enabled: true`）

## 公開前準備と検査結果

- `package.json` から `"private": true` を削除し、`description`・`keywords`・`homepage`・`bugs`・オブジェクト形式の `repository` を整備。`package-lock.json` と同期し `npm ci` 成功を確認。
- `THIRD_PARTY_NOTICES.md` を `package-lock.json` の全本番依存（`@esbuild/*` 除く 17 件＋プラットフォーム別任意依存 `@esbuild/*@0.28.2` 26 件）と照合し一致を確認。`npm audit --omit=dev` は脆弱性 0 件。
- `README.md` / `README_ja.md`、`docs/quick-start.md` / `docs/quick-start_ja.md`、`docs/operations.md` / `docs/operations_ja.md`、`CHANGELOG.md` / `CHANGELOG_ja.md` から公開前注記を解除し、Step 19.5 の既定 URL・`episodeUrlPattern`・`redirects.txt` 記載を整合。公開文書 20 ファイルのリンク・アンカー検査と GitHub Actions CI（Node 96 件・Workers 79 件・ページネーション 1 件）を通過。
- Go/No-Go ゲートにて、配布内容・権限・GitHub Private Vulnerability Reporting・未検証範囲について明示的な承認を得たうえで、ブラウザ 2FA 承認により `npm publish --access public` を実行した。

## 公開後の導入検証（live npm レジストリ）

- **環境:** Linux x86_64、Node.js 24.24.0、npm 11.21.3。リポジトリ外の一時ディレクトリで実行し、`PATH` からグローバル `cf` と Wrangler を除外した（`command -v cf`・`command -v wrangler` ともに未検出を確認）。
- **レジストリ確認:** `npm view rssspool@1.0.0 version dist-tags --json` で `version: "1.0.0"`、`dist-tags.latest: "1.0.0"` を確認。`https://registry.npmjs.org/rssspool/1.0.0` は HTTP 200。
- **CLI と新規導入:**
  - `npx --yes rssspool@1.0.0 --version` → `1.0.0`
  - `npx --yes rssspool@1.0.0 --help`（英語）および `--lang ja --help`（日本語）の表示を確認。
  - 合成 RSS を用いて `npx --yes rssspool@1.0.0 init show-en --rss <合成 URL>` → `npm install`（54 packages、6 秒）→ `npm run preview` を実行し、`dist/index.html`（`lang="en"`、`ep2.html` リンク）、`dist/ep1.html`、`dist/ep2.html`、`dist/style.css`、`.rssspool/episodes.csv` の生成を確認。
  - `npm run preview -- --lang ja` で日本語 CLI 出力を確認し、生成された `dist/index.html` の SHA-256 が英語 CLI 実行時と完全一致することを確認。
- **Cloudflare 前提診断とドライラン:**
  - 未認証状態の `npm run doctor -- --domain smoke.example.com` はローカル `cf v1.4.0` を検出し、ブラウザログインを開始せず未認証を報告して非ゼロ終了した。
  - `npm run deploy -- --dry-run --domain smoke.example.com` は Cloudflare リソースを作成・変更せずバンドル生成と `cf` 検証に成功した。
- **公開リンク到達性:** `README.md` 内の GitHub・画像 URL および GitHub Release `v1.0.0` URL 計 31 件すべて HTTP 200 を確認。
- **後始末:** 検証用の一時ディレクトリ（`/tmp/rssspool-v100-smoke-*`）を削除し残存 0 件を確認。

## 確認済み範囲と未検証範囲

- **確認済み（Step 19・19.5・20 を通じた実績）:** Linux x86_64 / Node.js 24 / npm 11 での live npm レジストリ導入、ローカル英日プレビュー、CLI/サイト言語独立、未認証 `doctor`、`deploy --dry-run`、および同一コードベースでの Cloudflare Free 実機検証（初回分割公開、15 分 Cron、過去回保持、HTTP 304 での設定・URL 規則変更、301 転送、非公開 404、障害時維持、一時停止、完全撤去）。
- **v1.0.0 時点で未検証の範囲:** macOS / Windows での動作確認、実デスクトップでの OAuth ブラウザログイン、API トークンの厳密な最小権限特定、実番組の DNS 切替、実 X 上のカード表示、5,000 件・大規模ページ分割時の Cloudflare Free 実機計測。
