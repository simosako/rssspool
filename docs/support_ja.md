# サポート・互換性方針

[English (Original)](support.md)

この文書では、RssSpool のサポート対象バージョン、更新時の互換性の約束、データベース移行やランタイム更新の扱い、非推奨ポリシー、およびプラットフォーム境界を説明します。

## サポート対象バージョンとセキュリティ修正

バグ修正およびセキュリティ修正の対象は、**最新のマイナーリリースライン**（現行 `1.2.x`）のみです。旧マイナーライン（`< 1.2`）へのバックポートは原則行いません。

- 最新のサポート対象バージョン表と脆弱性の非公開報告手順は [SECURITY_ja.md](../SECURITY_ja.md) を参照してください。
- 手元とクラウドの差分や新バージョンの有無は `npm run doctor` で確認できます。更新には `npm install rssspool@latest && npx rssspool upgrade` を実行します。
- 更新前（特にメジャー更新時）は必ず [CHANGELOG_ja.md](../CHANGELOG_ja.md) を確認してください。

## バージョニングと互換性（SemVer）

RssSpool は [セマンティックバージョニング](https://semver.org/lang/ja/) に従います。

| 更新種別 | 変更内容の目安 |
| --- | --- |
| **パッチ**（`1.2.x`） | バグ修正、セキュリティ修正、ドキュメント修正、安全な内部改善。設定ファイル、CLI オプション、各回 URL の破壊的変更は行いません。 |
| **マイナー**（`1.x.0`） | 後方互換な新機能、任意の設定項目、新規 CLI オプション、非破壊の診断警告、および明示承認ゲート付きの順方向 Durable Object SQLite スキーマ移行を含み得ます。既存設定と公開済み各回 URL は維持します。 |
| **メジャー**（`x.0.0`） | 設定形式、CLI 仕様、生成 URL、Node.js 最小要件、または移行パスの破壊的変更を含み得ます。更新前に必ず [CHANGELOG_ja.md](../CHANGELOG_ja.md) と移行手順を確認してください。 |

## Durable Object SQLite 移行とダウングレード方針

- **順方向のみの移行:** Durable Object SQLite のスキーマ版は専用の `schema_version` テーブルで管理し、`blockConcurrencyWhile` 内で `v1 -> v2 -> ...` の順に原子的に適用します。**逆マイグレーション（ダウングレード）は提供していません。**
- **不可逆移行の確認ゲート:** スキーマ版が上がる更新（または目標版が `v2` 以上でクラウド実状態を確認できない場合）では、`deploy` と `upgrade` がアップロード前に警告します。対話実行では明示的な確認、非対話実行では `--yes` に加えて `--allow-schema-upgrade` の指定が必要です。
- **ダウングレード拒否:** クラウドのスキーマ版がローカルの RssSpool より新しい場合、`deploy` と `upgrade` はオプションを問わずアップロードを拒否します。Worker 実行時にも旧版は書き込み・公開を HTTP 426（`schema_downgrade_rejected`）で拒否し、R2 からの既存静的サイト配信（`GET`/`HEAD`）を継続します。
- **クラウド実状態の都度確認:** `doctor`・`deploy`・`upgrade` は `compatibilityDate` や `doSchemaVersion` を `.rssspool-state/deploy.json` にキャッシュせず、毎回認証付き `GET /publish` から取得します。

復旧手順の詳細は[運用ガイド](operations_ja.md#スキーマ移行確認ゲートとダウングレード制約)を参照してください。

## ランタイムと依存ツールの保守方針

- **Node.js:** 最小要件は `package.json` の `engines.node`（現行 `>=24`）で定義し、未満の環境では停止します。将来、旧下限での稼働を維持したまま推奨ラインを引き上げる場合は、`npm run doctor` が事前に更新を促す警告を表示します。Node.js の奇数版判定や EOL 日付テーブルのコード保持は行いません。
- **Cloudflare CLI（`cf`）:** 各プロジェクトの `package.json` で検証済みパッチ追従レンジ（現行 `~1.4.0`）を指定します。RssSpool はプロジェクト内の `node_modules/cf` のみを使用し、PATH 上のグローバル `cf` は使用しません。`npm run upgrade` が `dependencies.cf` を非破壊で同期します。
- **Workers `compatibility_date`:** ビルド時の互換日は RssSpool に同梱されます（現行 `2026-12-28`）。RssSpool 更新で互換日が変わった場合、`npm run upgrade` で再デプロイするまで `npm run doctor` が差分を警告します。
- **任意の GitHub Actions 運用:** [GitHub Actions 運用ガイド](github-actions_ja.md)を使う場合、Dependabot が `rssspool` と `cf` を `rssspool-runtime` グループで週次更新します。ローカル単独運用でも `npm run doctor` で npm レジストリの最新安定版を確認できます（`--no-update-check`、`CI`、`RSSSPOOL_NO_UPDATE_CHECK=1`、`NO_UPDATE_NOTIFIER=1` で抑止可能）。

## 非推奨（Deprecation）方針

公開済みの設定項目、CLI コマンド、CLI オプション、または URL 形式を廃止する場合:

1. 原則として廃止前に**最低 1 マイナーバージョン以上**の事前告知を [CHANGELOG_ja.md](../CHANGELOG_ja.md) と関連ガイドに掲載し、代替手段や移行手順を案内します。
2. 緊急のセキュリティ対応を除き、実際の削除は次期メジャーバージョンで行います（緊急変更の場合はリリースノートに理由と対処手順を明記します）。

## プラットフォーム境界と未検証の範囲

- **Cloudflare プラットフォーム:** RssSpool は Cloudflare Free プランを目標としていますが、料金体系、無料枠、R2 の利用条件、Workers / Durable Objects の仕様変更は Cloudflare 側で管理されます。事前に[料金ガイド](costs_ja.md)と[免責事項](../DISCLAIMER_ja.md)をご確認ください。
- **外部メディアホスト:** v1.x では音声・画像は配信元の URL をそのまま参照するため、再生可否は配信元サーバーに依存します。
- **未検証の範囲:** 現在の通し検証は Linux x86_64・Node.js 24 および[運用ガイド](operations_ja.md)記載の範囲が対象です。macOS / Windows、デスクトップのブラウザ OAuth ログイン、厳密な最小 API トークン権限の組み合わせ、および Cloudflare Free 実機での大規模ページ分割計測は未検証です。
