# セキュリティ方針

[English (Original)](SECURITY.md)

## サポート対象バージョン

バグ修正およびセキュリティ修正の対象は、最新のマイナーリリースラインのみです。旧マイナーラインへのバックポートは原則行いません。`npm install rssspool@latest && npx rssspool upgrade` で最新版へ更新してください。

| バージョン | サポート対象 |
| --- | --- |
| `1.3.x`（最新マイナー） | 対象 |
| `< 1.3` | 対象外（更新推奨） |

バージョニング、互換性の約束、データベース移行方針、Node.js・`cf` の保守方針、非推奨ポリシーについては [サポート・互換性方針](docs/support_ja.md) を参照してください。

## 脆弱性の報告（非公開）

セキュリティ上の脆弱性を公開 Issue やプルリクエストに書かないでください。

- [GitHub の Security ページ](https://github.com/simosako/rssspool/security)で「Report a vulnerability」が利用できる場合は、そこから非公開で報告してください。
- 利用できない場合は、公開 Issue に**「非公開の報告先を希望」とだけ**記入し、メンテナーからの連絡案内をお待ちください。脆弱性の詳細、再現データ、ログは公開しないでください。

非公開の報告には、可能な範囲で次を含めてください。

- 使用したバージョン、タグ、またはコミット。
- ローカル生成と Cloudflare 公開のどちらで起きたか。
- 影響範囲、期待した結果、実際の結果。

実在番組の情報は合成データに置き換え、トークン、Cookie、署名付き URL、アカウント識別子は必ず除去してください。

## 通常の不具合・機能要望

セキュリティに関わらない不具合、ドキュメント修正、機能要望は [GitHub Issues](https://github.com/simosako/rssspool/issues) を使用し、[CONTRIBUTING_ja.md](CONTRIBUTING_ja.md) に従ってください。

## 配信者の方へ

- 取得元には公開を意図した RSS だけを指定してください。音声や画像の URL は公開 HTML に含まれ、フィード取得先はログやトレースに残る場合があります。
- `CLOUDFLARE_API_TOKEN`、`PUBLISH_TOKEN`、非公開フィード、署名付き URL を `rssspool.feed.json`、`rssspool.json`、`custom.css`、Git リポジトリ、スクリーンショットに残さないでください。
- R2 バケットは非公開のまま運用してください（`r2.dev` や R2 独自ドメインを有効にしないでください）。
- プロジェクト外の秘密保存先（`${XDG_STATE_HOME:-${XDG_CONFIG_HOME:-~/.config}}/rssspool/secrets/` または `RSSSPOOL_SECRET_DIR`）は OS 利用者本人だけが読める状態に保ってください。
- `PUBLISH_TOKEN` の漏えいが疑われる場合は `npm run deploy -- --rotate-publish-token` で交換してください。`CLOUDFLARE_API_TOKEN` の漏えいが疑われる場合は、直ちに Cloudflare ダッシュボードで失効させてください。
- `hiddenEpisodes` による非公開指定は、保存済みメタデータ、配信元のメディア、外部キャッシュを削除しません。公開完了後に HTTP 404 を確認してください。
- `custom.css` やデプロイする更新内容は信頼できるものだけを取り込んでください。
