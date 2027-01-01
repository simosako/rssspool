# Design

## Context

動機と範囲は [proposal.md](proposal.md) を参照。

関連する設計判断と検証記録:

- [ADR 0001: 対象ユーザーと製品範囲](../../../../docs/decisions/0001-product-scope.md)
- [ADR 0006: 音源モードと v1.0 の範囲](../../../../docs/decisions/0006-media-storage.md)
- [ADR 0007: 導入・設定・更新方法](../../../../docs/decisions/0007-deployment-and-configuration.md)
- [ADR 0008: エピソードの識別と公開 URL](../../../../docs/decisions/0008-episode-urls.md)
- [Step 14 公開前確認](../../../../docs/release-preparation.md) / [Step 19 検証記録](../../../../docs/step19-verification.md) / [Step 19.5 検証記録](../../../../docs/step19-5-verification.md)

現時点（`main` コミット `9ac81b9`）の事実関係:

- `package.json` は `name: "rssspool"`、`version: "1.0.0"`、`private: true`、`license: "MIT"`、`files` 16 件（`package.json`・`README.md` を含め tarball 計 18 ファイル、約 74.5 kB）。
- `npm view rssspool version` は `404 Not Found`（未公開）。`git tag -l` は空。`npm audit --omit=dev` は脆弱性 0 件。
- `README.md` / `README_ja.md` と `docs/quick-start.md` / `docs/quick-start_ja.md` に npm 公開前注記があり、`README.md` / `README_ja.md` の特徴一覧には Step 19.5 前の記述（`episodes/<hash>.html` のみ、および `episodeUrlPattern` / `redirects.txt` 未記載）が残っている。
- `CHANGELOG.md` / `CHANGELOG_ja.md` は `Unreleased (v1.0.0 candidate)` の見出しになっている。

## Goals / Non-Goals

**Goals:**

- 公開準備（パッケージ設定・文書更新・依存監査・配布物検査・CI 通過）と不可逆な外部公開（npm publish / Git タグ / GitHub Release）を明確な **Go/No-Go 承認ゲート** で分離する。
- 公開対象を CI 通過済みの `main` の単一コミットに固定し、npm 配布物・Git タグ `v1.0.0`・GitHub Release `v1.0.0` の一致を保証する。
- 公開直後に live の npm レジストリからクリーン環境導入を実機確認し、確認済み範囲と未検証範囲を混同せずに記録する。

**Non-Goals:**

- GitHub Actions による自動 npm publish パイプライン（Trusted Publishing / OIDC ワークフロー）の新規構築（v1.0 初回公開は YAGNI として手動・対話承認ベースで確実に実施し、自動化は将来の保守負荷を見て検討する）。
- macOS / Windows・実デスクトップ OAuth・最小 API トークン権限・実 X カード表示・5,000 件の Cloudflare Free 実機計測の新規実施（未検証範囲としてリリースノートと記録へ明示する）。
- v1.0 未満の開発版からの移行手順や新機能の追加。

## Decisions

### 1. 公開準備 PR と不可逆公開操作の 2 段階分離

- **決定:** まず `package.json`・`package-lock.json`・公開文書（`README*.md`、`docs/quick-start*.md`、`CHANGELOG*.md`）の更新を PR として `main` にマージし、GitHub Actions CI の全件通過を確認する。その後、利用者の明示的な Go/No-Go 承認を得てから、その `main` コミットに対して `npm publish` → 注釈付きタグ `v1.0.0` 作成・push → GitHub Release `v1.0.0` 作成の順に実行する。
- **理由:** `npm publish` は公開後の取り消し制限が厳しく、同一バージョンの再公開ができない。公開直前の状態が `main` 上で CI 通過済みであることを先に確定し、誤公開や未マージコミットからのタグ付けを防ぐ。
- **代替案:** ローカルブランチから直接 `npm publish` して後で PR マージする案は、配布物と `main` 履歴の乖離リスクがあるため不採用。

### 2. npm パッケージ名・メタデータ・認証

- **決定:** unscoped 名 `rssspool` のまま公開する。`package.json` から `"private": true` を削除し、`description`、`keywords`、`homepage`、`bugs` を追加し、`package-lock.json` を同期する（`npm ci` 互換性を維持）。npm 認証には既存のログイン状態または利用者が提供するトークン/OTP を用い、資格情報をリポジトリやログに残さない。
- **理由:** 既存ドキュメント・CLI の `npx rssspool init` と一致し、現時点で `rssspool` は npm 上で未登録（404）。`description` 等を補うことで npm パッケージページの視認性と問い合わせ導線を確保できる。
- **代替案:** スコープ付き名（`@simosako/rssspool`）への変更は既存仕様・全ドキュメント・テストの書き換えが必要で、unscoped 名が取得できない場合のみ再検討する。

### 3. 公開順序とタグ・リリース整合性

- **決定:** 実行順序は **(1) `npm publish --access public` → (2) `git tag -a v1.0.0` & `git push origin v1.0.0` → (3) GitHub Release `v1.0.0` 作成** とする。
- **理由:** npm パッケージ名衝突・認証/2FA・レジストリ検証で最も失敗しやすい `npm publish` を先に確定させることで、npm に存在しない `v1.0.0` への導入案内を GitHub Release に出してしまう事態を防ぐ。
- **代替案:** GitHub Release を先に公開する案は、npm 公開失敗時に壊れたインストール手順が露出するため不採用。

### 4. 公開後スモーク検証の範囲

- **決定:** 公開後、リポジトリ外のクリーンな一時ディレクトリ（`PATH` からグローバル `cf` / Wrangler を除外）で、live の npm レジストリから `npx rssspool@1.0.0 init` → `npm install` → `npm run preview`、英日 CLI の `--version` / `--help`、公開済み `README.md` の GitHub / 画像 URL 到達性、および npm レジストリメタデータ（`npm view rssspool@1.0.0`）を確認する。
- **理由:** tarball 経由の導入は Step 19 / 19.5 で確認済みだが、実際の npm レジストリ配布物（展開・依存解決・`bin` 実行）が壊れていないことを利用者と同じ経路で確かめる必要がある。Cloudflare 実機公開フローは Step 19 / 19.5 で同一コードを対象に検証・撤去済みのため、Step 20 では必須にせずローカル `doctor`（未認証）/ `deploy --dry-run` までで十分とする。
- **代替案:** 公開後に再度 Cloudflare 実機へデプロイ・撤去する案は、コード変更がないため費用・時間の割に増分価値が小さく必須としない（必要時のみ任意実施）。

## Risks / Trade-offs

- **[npm パッケージ名の予約・公開制限]** `npm view` が 404 でも、npm の類似名制限やスパム判定で `rssspool` の初回公開が拒否される可能性がある → Go/No-Go 前に `npm whoami` と `npm publish --dry-run` を確認し、万一名前制限に当たった場合は公開を中止してスコープ付き名等の判断を利用者へ仰ぐ。
- **[npm 認証・2FA による自動化境界]** 2FA/OTP や Granular Access Token の発行は利用者操作が必要になる → 認証が未設定または OTP が必要な場合は、秘密情報をチャットやファイルに残さず安全な経路で認証を完了してもらう。
- **[`package.json` 更新による `npm ci` 不整合]** `"private": true` 削除やメタデータ追加後に `package-lock.json` を更新し忘れると CI が失敗する → 更新後に `npm install --package-lock-only` とクリーンな `npm ci`、全テスト、CI 通過を確認する。
- **[公開前注記の取り残し・リンク切れ]** `README*.md` / `docs/quick-start*.md` / `CHANGELOG*.md` に公開前注記や古い記述が残ると利用者が混乱する → 全公開文書を横断検索し、GitHub 公開 URL・画像 URL の HTTP 200 を確認する。
- **[公開後の重大不具合]** `1.0.0` 公開後に致命的な不具合が見つかった場合、npm は同バージョンの再公開を許さない → 切り戻しではなく修正版 `1.0.1` のリリースまたは `npm deprecate` で対応する方針を明記する。
- **[GitHub 非公開脆弱性報告（Private Vulnerability Reporting）の未有効化]** `SECURITY.md` は有効時に GitHub Security ページからの報告を案内している → 公開前にリポジトリ設定を確認し、未有効なら有効化するか、現行のフォールバック案内が機能することを確認する。

## Migration Plan

1. **公開準備 PR（可逆）:** ブランチ上で `package.json`・`package-lock.json`・`THIRD_PARTY_NOTICES.md`（必要時）・公開文書（`README*.md`、`docs/quick-start*.md`、`CHANGELOG*.md`）を更新し、`npm pack --dry-run`・`npm publish --dry-run`・全自動テストを通過させて PR 作成・CI 通過・`main` マージを行う。
2. **Go/No-Go ゲート:** `main` のリリース対象コミット、CI 結果、npm パッケージ内容・権限・GitHub Security 設定、既知の制約・未検証範囲を利用者へ提示し、公開実行の明示承認を得る。
3. **公開実行（不可逆）:** 承認後、対象 `main` コミットから `npm publish --access public` → `git tag -a v1.0.0` & push → GitHub Release `v1.0.0` 作成を実行する。
4. **公開後検証・記録:** クリーン環境で live npm レジストリからの新規導入・プレビュー・URL 到達性を検証し、一時ディレクトリを削除の上で `docs/step20-release-record.md` と `docs/roadmap.md` を更新する。
5. **障害時の対応:**
   - `npm publish` 前に異常を検知した場合は公開を中止し、必要なら修正 PR を出してから再評価する。
   - `npm publish` 成功後にタグ・GitHub Release 作成で失敗した場合は、同一コミットに対してタグ・Release のみを再試行する（`npm publish` は繰り返さない）。
   - 公開後に配布物の欠陥を発見した場合は、同版の再公開を行わず、必要に応じ `npm deprecate rssspool@1.0.0 "..."` を行ったうえで修正版 `1.0.1` を計画する。
