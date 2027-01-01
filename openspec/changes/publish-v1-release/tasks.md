# Tasks

## 1. 公開パッケージと公開文書の最終整備（可逆）

- [x] 1.1 `package.json` から `"private": true` を削除し、`description`・`keywords`・`homepage`・`bugs` を追記して `package-lock.json` を同期する。`THIRD_PARTY_NOTICES.md` と `package-lock.json` の本番依存を照合し、`npm audit --omit=dev`（脆弱性 0 件）、`npm pack --dry-run`、`npm publish --dry-run` で配布ファイル一覧（18 ファイル、秘密・テスト・開発資料・`dist/` の非混入）を確認する
- [x] 1.2 `README.md` / `README_ja.md` と `docs/quick-start.md` / `docs/quick-start_ja.md` の npm 公開前注記を解除し、`README.md` / `README_ja.md` の特徴一覧を Step 19.5 の既定 URL・`episodeUrlPattern`・`redirects.txt` へ整合させ、`CHANGELOG.md` / `CHANGELOG_ja.md` をリリース日付付き `1.0.0` 見出しへ更新する。横断検索で古い公開前注記の残存がないことと英日リンク整合を確認する
- [ ] 1.3 `npm ci`・`npm test`・`npm run test:workers`・`npm run pagination:verify`・`OPENSPEC_TELEMETRY=0 openspec validate --all --strict`・`git diff --check` をすべて通過させ、公開準備 PR を作成して GitHub Actions CI 全件通過後に `main` へマージする

## 2. 権限・残存リスク確認と公開判断（Go/No-Go ゲート）

- [ ] 2.1 npm レジストリの認証・公開権限（`npm whoami`、パッケージ名 `rssspool` の未登録・衝突なし確認）、GitHub タグ／Release 作成権限、および GitHub リポジトリの Private Vulnerability Reporting 設定状態を確認する（資格情報やトークンをファイル・ログへ出力しない）
- [ ] 2.2 公開対象 `main` コミット、CI 通過結果、配布物一覧・サイズ、`SECURITY.md` 報告経路、既知の制約および未検証範囲（macOS / Windows・実デスクトップ OAuth・最小 API トークン権限・実番組 DNS 切替・実 X カード表示・5,000 件 / 大規模ページ分割の Cloudflare Free 実機計測）を利用者へ提示し、v1.0.0 公開の明示的な Go/No-Go 承認を得る

## 3. v1.0.0 公開実行（明示承認後のみ）

- [ ] 3.1 承認済みの `main` コミットから `npm publish --access public` を実行し、`npm view rssspool@1.0.0` でバージョン・`dist-tags.latest`・配布メタデータが公開されていることを確認する
- [ ] 3.2 同一の `main` コミットに注釈付き Git タグ `v1.0.0` を作成・push し、主要機能・既知の制約・未検証範囲・導入ガイドへのリンクを含む GitHub Release `v1.0.0` を作成して公開 URL の到達性を確認する

## 4. 公開後の導入検証とリリース記録

- [ ] 4.1 リポジトリ外のクリーンな一時ディレクトリ（`PATH` からグローバル `cf` / Wrangler を除外）で、live の npm レジストリから `npx rssspool@1.0.0 init` → `npm install` → `npm run preview`（合成 RSS）、英日 CLI の `--version` / `--help`、未認証 `doctor`、および `deploy --dry-run` を確認し、公開済み `README.md` の GitHub / 画像 URL が HTTP 200 を返すことを確認した後に一時ディレクトリを削除する
- [ ] 4.2 公開日時、対象コミット、npm パッケージのバージョン・整合性情報、Git タグ・GitHub Release URL、公開後導入検証結果、確認済み範囲と未検証範囲を `docs/step20-release-record.md` に記録し、`docs/roadmap.md` を v1.0.0 公開完了状態に更新して `npm test`・`OPENSPEC_TELEMETRY=0 openspec validate --all --strict`・`git diff --check` の通過を確認する

## Workflow follow-up

- 全タスク完了・レビュー後に `publish-v1-release` をアーカイブする。
- リリース記録とアーカイブを `main` へマージし、作業ブランチを整理する。
