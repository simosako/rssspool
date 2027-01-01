# ADR 0007: GitHub を利用した導入と設定管理

## Status

Proposed

Step 0 の[結果](../step0-results.md)には手動操作と権限、利用枠の試算を記録した。利用者向け導入手順や GitHub 連携の実証は未完了のため Proposed を維持する。

## Context

設定変更に専用管理画面を要求せず、GitHub のブラウザ編集でもローカルでの編集でも運用できるようにしたい。利用者が本体を更新しても独自の CSS や設定を維持できる必要がある。

## Decision

Step 13 では `rssspool.json` に任意の正の安全な整数 `episodesPerPage`（`Number.isSafeInteger(v) && v >= 1`）を追加し、ローカル生成と Worker で共通の `appearance` で検証する。省略が無効化（全件表示）を兼ねるため別の有効フラグは設けず、省略時はテーマの直列化や既存指紋を変えずに Step 12 との互換性を保つ。0、負数、小数、安全な整数の範囲外、文字列、真偽値、null、配列、オブジェクトなどの不正値は設定エラーとして前回の生成物・公開版を維持する。HTTP 304 の定期更新でも指定・変更・解除を反映して一覧だけを更新・撤去し、各回の URL・HTML と `style.css` を再利用する。Step 12 以前および Step 6 への切り戻しでは旧実装が `page-N.html` を配信できないため、切り戻し前に `episodesPerPage` を省略して再デプロイし、全件表示への公開完了（`/page-2.html` が 404）を確認する制約を README に明記した。

Step 12 では `rssspool.json` に任意の文字列 `podcastLabel` を追加し、ローカル生成と Worker で共通の `appearance` で検証・正規化（前後の空白除去）する。省略と明示的な `"PODCAST"`（前後の空白差を含む）は同じ既定値として扱い、非表示は空文字（空白だけの文字列も正規化後は空文字）で表して別フラグとの矛盾を避ける。文字列以外は設定エラーとして前回の生成物・公開版を維持する。既定表示ではテーマの直列化と一覧の描画入力指紋（`indexFingerprint`）に新しい項目を追加せず Step 11 と互換にし、既定と異なる場合だけ空文字も含めて反映する。これによりラベルだけの変更・非表示・設定解除は HTTP 304 でもトップの HTML（`index.html`）だけを再生成し、各回の HTML と `style.css` を再利用する。

Step 11 では `rssspool.json` に任意の `siteUrl`（パス・クエリ・フラグメント・認証情報を含まない HTTPS オリジン、末尾スラッシュは正規化）を追加し、ローカル生成と Worker で共通の検証を行う。既存サイトを止めないため必須にはせず、未設定時は `og:url` のみを省略して RSS URL や仮のホスト名で補わない。不正値では設定エラーとして前回の生成物・公開版を維持する。`siteUrl` の追加・変更・解除時は HTTP 304 でも公開対象の全 HTML を一括更新・除去し、`style.css` を再利用する。

Step 7 では `rssspool.json` に `hiddenEpisodes`（公開ページパス `episodes/<小文字16進数32桁>.html` の配列）を追加し、ローカル生成と Worker で共通の検証・正規化（重複排除・ソート・未知パスの保持）を行う。GUID のない回でも音源 URL を設定ファイルに書かずに指定できる一方、旧実装（Step 6）は `hiddenEpisodes` を解釈できないため、非公開指定中の旧実装での再同期を禁止する切り戻し手順を README に明記した。

Step 4 では `rssspool.json` に任意の表示名とアクセント色を記述し、`custom.css` でスタイルを追加する。JSON なら専用パーサーを追加せずローカルと Worker で同じ設定を検証できる。RSS URL は CLI 引数または Worker の `RSS_URL` で指定する。

公開テンプレートから利用者が独自のプライベートリポジトリを作成する案を優先する。本体の配布と利用者の設定を分離する。

設定や本体の変更時に Cloudflare へデプロイする。通常の RSS 同期は Cloudflare 側で自律的に行う。資格情報はリポジトリに保存しない。

## Alternatives Considered

- YAML：コメントを記述できるが、現在の表示設定は 2 項目であり、パーサーの追加を見送った。

- 本体全体を複製：導入しやすいが、上流の更新と独自変更が衝突しやすい。
- 専用 CLI を必須にする：対話的な初期化を提供できるが、各 OS への配布・認証・更新の保守が増える。
- 専用 Web 管理画面：入力を補助できるが、認証、権限管理、設定の永続化が必要になる。

## Consequences

GitHub と Cloudflare のアカウントが必要になる。ブラウザだけで完結できる手順と、利用者が手動で行う操作の境界を明示する。ローカルプレビューは任意の開発支援として検討する。

## Step 14 — 配布と検証

v1.0 は Git から導入し、公開用の設定を複製して Wrangler でデプロイする。npm への公開は行わない。GitHub Actions は資格情報なしでテストだけを実行する。検証用 Worker の設定は benchmark に置き、番組の公開操作と分ける。

## Open Questions

R2 作成、DO のマイグレーション、初回同期、設定変更の反映をどこまで自動化できるか。

## References

- [Workers Builds の Git 連携](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/)
- [ADR 0003: Cloudflare の構成](0003-cloudflare-architecture.md)
