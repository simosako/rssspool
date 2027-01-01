# Design

## Context

[ADR 0007](../../../../docs/decisions/0007-deployment-and-configuration.md) の npm 導入方針に従う。現在の配布物には Worker と publication.js がなく、src/worker.js はリポジトリ直下の設定と CSS を静的に読み込む。開発者向けの wrangler.site.jsonc は独自ドメイン、Cron、Publisher、SITE を定義する。[ADR 0003](../../../../docs/decisions/0003-cloudflare-architecture.md)、[ADR 0004](../../../../docs/decisions/0004-rss-synchronization.md)、[ADR 0005](../../../../docs/decisions/0005-static-site-generation.md) の同期・配信構成を維持する。

## Goals / Non-Goals

**Goals:** 番組ディレクトリで npm run doctor、npm run deploy、npm run sync を実行できるようにする。配信者が対象と費用を確認でき、初回と同一版の更新を安全に繰り返せることを実機で確かめる。

**Non-Goals:** 開発版からの移行、契約や課金の自動変更、ドメイン購入、自動撤去、常時監視、開発用ベンチマークの移行、多言語化、npm 公開。

## Decisions

1. **実行環境** — init が作る package.json に検証済みの cf を固定し、ローカルの実行ファイルを解決してシェルを介さず呼ぶ。グローバル版の探索や実行時の自動ダウンロードを避ける。API クライアントの独自実装は認証・デプロイの保守負担から見送る。
2. **ビルド** — 配布対象に必要な Worker モジュールを明示する。番組内の一時領域で rssspool.feed.json、rssspool.json、custom.css の検証済み入力からビルドする。設定値はデータとして渡し、node_modules を書き換えない。cf の設定形式とビルド依存は、CSS、SQLite、Cron、独自ドメイン、非公開 R2、代替公開 URL の無効化を含む最小構成で先に検証し、採用結果を ADR 0007 に記録する。
3. **診断と確認** — doctor と deploy が同じ検査を使う。読み取りだけで書き込み権限や無料枠残量を保証しない。対話時は deploy から cf のブラウザ認証に進み、候補が複数なら選択を求める。非対話の初回例は npm run deploy -- --domain podcast.example.com --yes とし、アカウント ID と API トークンは環境から受け取る。承認で衝突検査を省略しない。
4. **再実行** — 初回確認後にアカウント、ゾーン、ホスト名、リソース識別子と完了段階を番組別に記録する。作成直前と再実行時に実際の割り当てを照合し、名前だけの一致では既存リソースを採用しない。記録が不十分なら手動確認へ案内し、自動削除しない。Publisher のクラス、インスタンス名 show、バケットを固定し、旧開発版を引き継がない。
5. **秘密と同期** — 初回にランダムな PUBLISH_TOKEN を生成して Worker Secret として登録する。ローカル側は Git・配布対象外の利用者専用領域に限定し、自動実行では秘密管理サービス経由の環境入力にも対応する。紛失時は対象確認後の明示的な再登録手順を用意する。cf の出力を無加工で転送しない。deploy の最後と sync で、確認済みの独自ドメインの HTTPS POST /publish を共用し、転送を追わない。sync はローカルの未反映設定を送らない。
6. **反映確認** — 配布ビルドごとにランダムな非秘密のビルド識別子（buildId）を生成して Worker と Publisher DO の双方に埋め込む。deploy 後は POST /publish の前に、同じ HTTPS 宛先へ認証付きの読み取り専用 GET /publish（リダイレクト拒否）を期限付きで照会し、Worker と Publisher DO の双方が今回の buildId へ切り替わったことを確認する。未反映のまま期限を過ぎた場合は成功とせず sync の再実行を案内し、POST /publish を無条件に再送しない。deploy からの POST /publish でも x-rssspool-build-id ヘッダで識別子を照合し、Worker・DO いずれかが旧版なら公開処理を実行せず HTTP 412 で拒否する。通常閲覧では DO を呼び出さず、通常の sync と開発用 Worker には影響させない。

## Risks / Trade-offs

- 初回の証明書反映や通信の遅延、または再デプロイ直後の Worker・Publisher DO・シークレットの伝播遅延で反映確認が期限内に完了しない場合、作成済みリソースを知らせ、ログ確認と sync での再開を案内する。公開要求を無条件に繰り返さない。
- cf の依存サイズ、対応 Node.js、権限、出力形式の変化を配布物テストで確認する。成立しない場合は検証結果を残して設計を見直し、利用者に別 CLI の導入を要求しない。
- 模擬応答で確認できるのは CLI の挙動まで。Cloudflare Free での構築・再デプロイと過去回保持は実機検証を完了条件とする。
