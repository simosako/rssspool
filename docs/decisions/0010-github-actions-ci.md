# ADR 0010: GitHub Actions による CI 運用オプション

## Status

Accepted — Step 22（`add-github-actions-ci`）で実装・ローカルおよびクリーン環境配布物検証を完了（新規 Cloudflare アカウントでの最小権限 API トークン実機通し検証は未実施）。

## Context

RssSpool v1.1.0 で `rssspool upgrade` と Durable Object SQLite スキーマ移行保護が整ったが、配信者が長期運用する中ではローカル PC の Node.js 更新や再デプロイ作業そのものが負担になりやすい。一方で、既存の「GitHub 不要・ローカル CLI 完結」のシンプルさと、所有証跡（`.rssspool-state/deploy.json`）・秘密分離・不可逆スキーマ移行時の安全停止というセキュリティ原則は維持したい。

## Decision

1. **初回はローカル構築、以後は任意で完全 CI 運用（方式 1A）**
   - 従来のローカル単独運用（対話 OAuth および環境変数による非対話実行）は一切変更しない。
   - GitHub Actions 運用を利用したい配信者向けに、初回ローカル `npm run deploy` 完了後のプロジェクトへ一発で CI 一式を追加する `rssspool ci init [--force] [--dry-run]` と、新規作成時に同梱する `rssspool init <dir> --ci github` を提供する。
   - 必須の前提条件は Node.js 24+・Git・Cloudflare アカウント・GitHub アカウントの 4 点とし、グローバル `cf` や `gh` CLI は必須にしない（`gh` 利用者向けには任意の時短コマンドをガイドへ併記する）。
2. **プライベートリポジトリ必須＋`.rssspool-state/deploy.json` の追跡許可（方式 2A）**
   - `.rssspool-state/deploy.json` は秘密情報を含まない所有リソース識別子台帳であり、プライベートリポジトリにコミットして CI runner へ渡す。
   - `.gitignore` には Git の親ディレクトリ除外仕様を踏まえ、`!/.rssspool-state/`・`/.rssspool-state/*`・`!/.rssspool-state/deploy.json` の 3 行セットを非破壊追記し、`deploy.json` 以外の `.rssspool-*/`（一時ビルド・一時秘密ディレクトリ等）は引き続き除外する。
   - 生成するワークフローの冒頭で `github.event.repository.private == true` を強制検証し、誤って公開リポジトリで実行された場合は即座に停止する。
3. **GitHub Secrets を 2 個に最小化（方式 X）**
   - CLI 本体の非対話仕様（`CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID`・`--domain` 明示）は一切緩めず互換維持する。
   - `rssspool ci init` が既存の `.rssspool-state/deploy.json` から `hostname` と `accountId` を読み取り、生成する `.github/workflows/rssspool.yml` の `env`（`RSSSPOOL_DOMAIN`・`CLOUDFLARE_ACCOUNT_ID`）へ自動記載する（未デプロイ時は空文字プレースホルダーを記載し、ジョブ冒頭で未設定エラーにより安全停止させる）。
   - これにより、利用者が手動登録する GitHub Secrets は `CLOUDFLARE_API_TOKEN` と `RSSSPOOL_PUBLISH_TOKEN` の 2 個だけで済み、既存のアカウント・ドメイン不一致検証も有効に機能する。
4. **自己完結ワークフロー YAML と Dependabot 連携（方式 4A）**
   - 外部リポジトリへトークンを渡す Reusable Workflow は使わず、利用者のプライベートリポジトリ内で完結する `.github/workflows/rssspool.yml`（`permissions: { contents: read }`、`concurrency` 排他制御）と `.github/dependabot.yml`（`rssspool` と `cf` をまとめた `npm` グループ更新＋`github-actions` 週次更新）を生成する。
   - `pull_request`（Dependabot PR を含む）では Secrets に依存せず `npm ci` → `npm run preview` → `npm run deploy -- --dry-run` を実行し、`main` への `push` で `npm run deploy -- --yes` を実行する（不可逆スキーマ移行時は Step 21 のゲートで自動安全停止）。
   - `workflow_dispatch` で `action`（`deploy` / `upgrade` / `sync` / `doctor`）と `allow_schema_upgrade` チェックボックス（既定 `false`）を提供し、不可逆スキーマ移行や手動同期をブラウザから 1 クリックで実行できるようにする。

## Alternatives Considered

- **初回から完全 GitHub 完結（ローカル Node.js 不要、方式 1B）**: 初回構築後に CI から `deploy.json` を自動コミットバックする `contents: write` 権限と、初回からの API トークン＋`PUBLISH_TOKEN` 手動生成が必要となり、ブランチ保護との競合や初回失敗時の復旧難度が上がるため見送る。
- **`deploy.json` を GitHub Secret へ保存（方式 2B）**: 公開リポジトリでも使える反面、JSON 全文のコピペと更新時の手動同期が利用者負担になるため標準採用しない。
- **`CLOUDFLARE_ACCOUNT_ID` も手動 Secret 登録（方式 Y）**: すでにプライベートリポジトリに置く `deploy.json` と同じ非秘密値であり、Secret 登録数を 3 個から 2 個へ減らす方式 X の方が導入負担が小さい。
- **Reusable Workflow（方式 4B）**: 利用者側 YAML は短くなるが、Cloudflare と公開用の両トークンを外部リポジトリのワークフロー定義へ渡すサプライチェーン信頼モデルになるため見送る。

## Consequences

- GitHub Actions を選ばない既存のローカル単独運用・他社 CI 運用への破壊的変更はゼロ。
- 配信者は初回ローカルデプロイ後に `npx rssspool ci init` と 2 個の Secret 登録・private repo への push だけで、以後はブラウザ編集と Dependabot PR マージだけで継続運用・アップグレードできる。
- 将来 Node.js メジャーバージョン（例: `24` → `26`）が上がった際は、`rssspool ci init --force`（または将来の `upgrade` 拡張）でワークフローの `node-version` を更新できる。

## Verification

- `npm test`: 108 passed, 0 failed（新規 `test/ci.test.js` のワークフロー安全ガード・YAML インジェクション拒否・Dependabot 設定・`git check-ignore` 実リポジトリ検証・既存保護・`--dry-run`・`--force`・シンボリックリンク拒否を含む）
- `npm run test:workers`: 83 passed, 0 failed（benchmark 2 件 + Workers 81 件）
- `npm run pagination:verify`: 1 passed, 0 failed
- `npm pack --dry-run --json`: 19 files（`src/ci.js` 追加、新規外部依存なし、不要ファイル非混入）
- リポジトリ外 `/tmp` クリーン環境での tarball 導入検証: 英日ヘルプ、`init --ci github`、`ci init --dry-run` / 適用 / 衝突拒否 / `--force`、および `git check-ignore` がすべて通過（検証後 `/tmp` 削除）
- `OPENSPEC_TELEMETRY=0 openspec validate --all --strict`: 7 passed, 0 failed
- `git diff --check`: 問題なし
- 未実施: 新規 Cloudflare Free アカウント上での最小権限 API トークン＋本ワークフローの実機通し検証
