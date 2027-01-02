# Design

## Context

動機は [proposal.md](proposal.md) を参照。関連 ADR は [ADR 0007](../../../docs/decisions/0007-deployment-and-configuration.md)、[ADR 0009](../../../docs/decisions/0009-upgrade-and-schema-migration.md)、[ADR 0011](../../../docs/decisions/0011-update-awareness-and-support-policy.md)。

現行の番組プロジェクト `package.json`（`src/commands.js` の `initProject`）は `dependencies` に `cf: "~1.4.0"` と `rssspool: "<version>"` のみを書き出している。既存プロジェクトの足場同期は `src/deploy.js` の `planProjectScaffoldSync` に集約され、`upgrade` と `doctor`（`inspectScaffoldDrift`）の両方から利用されている。

ローカル実測（Linux x86_64、Node.js v24.24.0 / npm 11.21.3）で以下を確認済み：
- `esbuild@0.28.2` と `workerd@1.20261217.1` の `postinstall: node install.js` は、`--no-optional` 時のフォールバック取得・ハードリンク最適化・起動検証のみを行う。通常の `optionalDependencies`（プラットフォーム別バイナリ）が入る環境では `allowScripts: { "esbuild": false, "workerd": false }` でも `npm install --strict-allow-scripts`、`esbuild` バンドル、および `cf deploy --prebuilt --dry-run` / `cf workers check --prebuilt` が警告・エラーなしで完了する。
- `cf@1.4.0` → `miniflare@5.20261217.1` は `"ws": "8.23.1"` を固定しており、`ws` の 4 件の High 脆弱性（`8.0.0 - 8.23.3`）が報告される。`overrides` に `"miniflare": { "ws@>=8.0.0 <=8.23.3": "^8.23.4" }` を指定すると `ws@8.23.4` へ解決され、`npm audit` は 0 件となる。

## Goals / Non-Goals

**Goals:**
- 新規 `rssspool init` プロジェクトで `npm install`（`--strict-allow-scripts` 含む）と `npm audit` が警告・脆弱性ゼロで通る安全な既定 `package.json` を生成する。
- 既存プロジェクト（v1.0〜v1.3）も `doctor` で不足を検知でき、`upgrade` で非破壊に追従できるようにする。
- 利用者が既に明示した `allowScripts`（バージョンピン留め承認を含む）や `overrides` を絶対に上書き・競合させない。
- 新規外部依存を増やさず、配布物 19 ファイル構成を維持する。

**Non-Goals:**
- `--ignore-scripts` や `--dangerously-allow-all-scripts` のような全パッケージ一括許可・拒否の設定は導入しない。
- `.github/workflows/rssspool.yml` に `--strict-allow-scripts` を強制追加しない（既存利用者の独自依存や他パッケージ追加時に CI が予期せず壊れるのを防ぐため）。
- `upgrade` でローカル `cf` が互換レンジ内のときに強制的に `npm install` を自動実行しない（既存の非対話・オフライン互換を保ち、代わりに `overrides` 追記時の `npm install` 実行案内を出す）。

## Decisions

### 1. `allowScripts` は `esbuild: false` / `workerd: false`（明示拒否）を採用する

```json
"allowScripts": {
  "esbuild": false,
  "workerd": false
}
```

- **理由**:
  - `esbuild` と `workerd` は標準の `optionalDependencies` で各 OS/CPU のネイティブバイナリが導入され、実行時コード（`lib/main.js`）がそれを直接解決するため `postinstall` は不要である。
  - `false`（明示拒否）はサプライチェーン攻撃面を閉じつつ、npm 公式の `npm deny-scripts` と同じくバージョン非依存の name-only 形式で記録できるため、`cf`/`miniflare` のパッチ更新で `workerd` 版が変わっても警告が再発しない。
  - 他の未知パッケージに将来インストールスクリプトが追加された場合は引き続き npm が警告・ブロックしてくれる。
- **検討した代替案**:
  - **name-only 許可（`"esbuild": true, "workerd": true`）**: 将来もし侵害版が公開された際にインストールスクリプトを無条件実行してしまうため不採用。
  - **バージョン固定許可（`"esbuild@0.28.2": true, "workerd@1.20261217.1": true`）**: `cf@~1.4.0` → `miniflare@^5.20261207.0` は `workerd` のパッチ更新に自動追従するため、すぐにピンが外れて警告が再発し古いピンが残留するため不採用。
  - **`allowScripts` を生成せずドキュメント案内のみ**: 新規利用者が毎回警告に遭遇し、将来の npm 12 環境での体験が悪化するため不採用。

### 2. `overrides` は `miniflare` 配下の脆弱範囲に限定した semver 指定を採用する

```json
"overrides": {
  "miniflare": {
    "ws@>=8.0.0 <=8.23.3": "^8.23.4"
  }
}
```

- **理由**:
  - `ws` の脆弱性対象（`8.0.0 - 8.23.3`）かつ `miniflare` 配下だけに作用を限定できる。
  - 将来 `miniflare` が `ws@8.23.4+` や `ws@9.x` を採用した際は自動的に一致しなくなり、古い版へ誤って固定・ダウングレードする事故を防げる。
  - 解決先を `"^8.23.4"` とすることで、`8.23.x` の今後のパッチ修正にも自然追従できる。
- **検討した代替案**:
  - **`"overrides": { "miniflare": { "ws": "8.23.4" } }`**: 上流が将来 `ws` を `8.24.x` や `9.x` に上げた際に逆にダウングレードしてしまうため不採用。
  - **ルート一括 `"overrides": { "ws": "^8.23.4" }`**: 利用者が将来追加した別ツールの `ws` 依存に意図せず影響するため不採用。
  - **ドキュメント案内のみ**: 新規導入直後に `npm audit fix --force` が提案され、実行すると `cf@0.8.0` へ破壊的ダウングレードされる実害が大きいため不採用。

### 3. `planProjectScaffoldSync` の非破壊マージ規則

足場同期の定数（`standardProjectAllowScripts`・`standardProjectOverrides`）を `src/commands.js` 等で一元定義し、`initProject` と `planProjectScaffoldSync`（`upgrade`・`doctor`）で共有する。

- **`allowScripts` の判定・マージ**:
  - `pkg.allowScripts` が未定義なら新規オブジェクトを作成。オブジェクト以外の不正値（配列やプリミティブ）なら破壊を避けてスキップする。
  - 対象パッケージ `pkgName`（`esbuild`, `workerd`）について、既存キーの中に `key === pkgName` または `key.startsWith(`${pkgName}@`)` が **1 つでも存在すれば**（例: 利用者が `npm install-scripts approve esbuild` で追加した `"esbuild@0.28.2": true` や `"esbuild": true`）、追加しない。npm の `allowScripts` 仕様では `false` が `true` に勝つ（deny wins）ため、既存承認と同居させないことが必須である。
- **`overrides` の判定・マージ**:
  - `pkg.overrides` が未定義なら新規オブジェクトを作成。オブジェクト以外の不正値ならスキップする。
  - ルートに `ws` または `ws@...` のキーが既にある場合は利用者の全体指定を尊重して追加しない。
  - `pkg.overrides.miniflare` が未定義なら `{ "ws@>=8.0.0 <=8.23.3": "^8.23.4" }` を追加する。オブジェクトであれば、その中に `ws` または `ws@...` キーが 1 つも無い場合のみ追加する。文字列などオブジェクト以外（`miniflare` 自体の置換指定など）の場合は破壊を避けてスキップする。
- **差分報告と `npm install` 案内**:
  - `planProjectScaffoldSync` の戻り値に `addedAllowScripts`（文字列配列）と `addedOverrides`（文字列配列）を追加し、`upgrade` の計画表示・`doctor` の `warn_scaffold_drift` に含める。
  - `runUpgrade` では、`scaffold.addedOverrides.length > 0` かつ当該実行内で `npm install` を実行しなかった場合（`--dry-run` 除く）に、`overrides` を `node_modules` / `package-lock.json` へ反映するため `npm install` の実行を選択言語で案内する。

### 4. 本体リポジトリの整合と公開ガイド

- RssSpool 自身の `package.json` にも `allowScripts: { "esbuild": false, "workerd": false }` を追加し、`overrides` を `"miniflare": { "ws@>=8.0.0 <=8.23.3": "^8.23.4" }` へ統一する。
- `docs/operations.md` / `docs/operations_ja.md` の Troubleshooting 表（および必要に応じ `docs/quick-start.md` / `docs/quick-start_ja.md` の補足）に、`npm warn install-scripts`（`allowScripts`）と `ws` の `npm audit` 警告（`npm audit fix --force` を実行しない注意と `npm run upgrade` + `npm install` による安全な解消）を簡潔に追記する。

## Risks / Trade-offs

- **[Risk] `--no-optional` や非対応環境で `optionalDependencies` が入らず `esbuild` / `workerd` のバイナリ解決に失敗する** → `esbuild` と `workerd` 自身が `--no-optional` を外すよう明確なエラーを出力する。利用者が手動で `allowScripts` を変更・承認した場合も `upgrade` は上書きせず尊重するため回避経路は保たれる。
- **[Risk] macOS / Windows での `allowScripts: false` の実機検証が未実施** → `esbuild`・`workerd` の `lib/main.js` で macOS (`darwin-arm64` / `darwin-64`)・Windows (`win32-x64` / `win32-arm64`) も Linux と同じく `optionalDependencies` を直接 `require.resolve` する実装であることを確認済みだが、実機動作の確認範囲は Linux x86_64 として記録する。
- **[Risk] 既存テストが最小の `package.json` で「足場ズレなし」を前提としている箇所がある可能性** → `test/cli.test.js`・`test/deploy.test.js` を全件確認・更新し、`npm test` / `npm run test:workers` / クリーン環境 tarball 検証で回帰を防ぐ。

## Migration Plan

- 新規利用者: `npx rssspool init` 直後から自動で安全な `allowScripts`・`overrides` が適用される。
- 既存利用者（v1.0〜v1.3）: `npm run doctor` で足場更新の案内を受け、`npm run upgrade`（および案内された `npm install`）を実行することで非破壊に反映できる。ロールバックが必要な場合も `package.json` の該当 2 フィールドを削除するのみで副作用はない。
