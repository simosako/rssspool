# RssSpool ロードマップ

現在地：Step 1 `generate-local-podcast-site` の実装とブラウザ確認が完了。[ローカルで試す手順](../README.md#手元で試す)。次は Step 2 の Cloudflare への公開。

## Step 0 — 実現可能性の検証（完了）

2026-12-28 に [検証タスク 13 件](../openspec/changes/archive/2026-12-28-validate-cloudflare-architecture/tasks.md)を完了。Cloudflare Free で合成 RSS 5,000 件の分割生成を確認した。一括処理の制約、未検証の復旧動作や費用は[検証結果](step0-results.md)に記録した。[構成案](architecture.md)の採否は各機能を作る段階で決める。

## v1.0 — 静的サイトとメタデータの保存

| Step | 範囲 | 完了の目安 |
|---|---|---|
| 1 | ローカル生成 | RSS URL から番組紹介・一覧・各回を生成し、スマートフォンでも配信元の音声を再生できる |
| 2 | Cloudflare への公開 | 自分のドメインで生成済みサイトを閲覧でき、公開失敗時も前回のサイトが残る |
| 3 | 自動更新と永続化 | 新着や修正が自動で反映され、RSS から外れた過去回と既存 URL が残る |
| 4 | カスタマイズ | 配信者が設定と外観を変更できる |
| 5 | 導入手順とリリース | 別の配信者が手順に沿って自分の環境で公開・更新できる |

## 将来 — 音源アーカイブ

v1.0 は配信元の音源を参照する。音源の保存やミラー配信は[明示的な選択を伴う別機能](decisions/0006-media-storage.md)として扱う。一括取り込みの参考：[Castloop](https://github.com/simosako/castloop-v3)。
