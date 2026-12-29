# ADR 0007: GitHub を利用した導入と設定管理

## Status

Proposed

Step 0 の[結果](../step0-results.md)には手動操作と権限、利用枠の試算を記録した。利用者向け導入手順や GitHub 連携の実証は未完了のため Proposed を維持する。

## Context

設定変更に専用管理画面を要求せず、GitHub のブラウザ編集でもローカルでの編集でも運用できるようにしたい。利用者が本体を更新しても独自の CSS や設定を維持できる必要がある。

## Decision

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

## Open Questions

本体を npm パッケージで提供するか。Cloudflare の Git 連携、GitHub Actions、Wrangler のどれを導入手順に使うか。R2 作成、DO のマイグレーション、初回同期、設定変更の反映をどこまで自動化できるか。

## References

- [Workers Builds の Git 連携](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/)
- [ADR 0003: Cloudflare の構成](0003-cloudflare-architecture.md)
