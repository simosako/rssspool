# RssSpool のアーキテクチャ

[Step 2](roadmap.md) では認証付きの手動公開で DO が Step 1 の共通処理を呼び出す。全 HTML と CSS を非公開 R2 に保存してから公開版を切り替える。独自ドメインの Worker は閲覧時に公開版とファイルを R2 から読み、画像と音源はブラウザが配信元から取得する。

Step 7 では次の経路で更新・配信・旧版整理する。手動公開と定期実行は同じ DO を使い、閲覧時には DO を呼ばない。

```text
Cron（15分ごと）または認証済み POST /publish
  → Worker → Publisher DO ↔ 配信元 RSS
                  ↔ Alarm（変更分が残れば予約、1回最大20件）
                  ↕ SQLite（番組・全回・取得情報・公開済み指紋・保護版・所有キー台帳・作業計画）
                  → R2（変更ファイルと対応表 manifest.json の保存後に current を切り替え）
                  → R2 削除（定期実行の末尾で非参照の所有キーを最大500件ずつ削除）
ブラウザ → Worker → R2（current → manifest.json → 実体ファイル、切り替え競合時は1回再解決）
```

`rssspool.json`（表示名・アクセント色・`hiddenEpisodes`）と `custom.css` を Worker に同梱し、ローカル生成と設定検証を共有する。SQLite には非公開指定を含む全回を保持し、描画前に同じ条件で公開対象を絞る。最後の公開成功版（`published_files`）と描画入力指紋を比較して変更ファイルだけを生成・保存し、全変更ファイルと `${version}/manifest.json` の保存後に `current`（`{"format":2,"version":"..."}`）へ切り替える。旧形式（`format: 1`）の `current` も読み取りを維持し、移行時は旧版を直前版として保護する。

定期実行の公開完了時および未変更時（HTTP 304 等）に、R2 の `current` と台帳の一致を再検証した上で、公開中・直前版・作業中のいずれからも参照されない所有キーだけを段階削除する。削除失敗時は公開成功を維持し、ログに記録して次回再試行する。

以下は画像保存を含む将来の構成案。[Step 0 で部分的に検証した](step0-results.md)。

```text
GitHub private repository (config, CSS, assets)
                     |
                     v
                  Deploy
                     |
Cron Trigger --> Worker --> Durable Object <--> Podcast RSS
                              |    ^    |
                              |    |    +--> Alarm (pending work)
                              |    |             |
                              |    +-------------+
                              |
                       SQLite + Hono JSX
                              |
                              v
                         R2 (site, images)
                              |
                              v
                        Delivery / CDN
                              |
                              v
                           Browser --> Original audio URL
```

## データの保存先

| 保存先 | 内容 | 更新の契機 |
|---|---|---|
| GitHub | RSS URL、外観設定、カスタム CSS、独自素材 | 利用者が編集 |
| DO 内蔵 SQLite | 番組・各回の情報、元の音源 URL、画像キー、最終確認日時、公開済みの版、処理進捗 | RSS 同期・公開処理 |
| R2 | 生成済み HTML、CSS、JavaScript、取得した番組・各回の画像 | 新規登録、内容・テーマの変更 |
| 配信元 | v1.0 の音源 | 配信者が管理 |

## 初回登録と更新

1. デプロイ時に設定を検証する。初回同期の起動方法は自動更新の実装時に決める。
2. Cron から Worker が番組の DO を呼ぶ。利用可能なら ETag や Last-Modified を使い、取得した RSS を解析して前回の記録と比較する。
3. 既存の各回を識別し、変更と処理待ちの作業を SQLite に保存する。掲載範囲から外れた回は消さない。取得失敗や不正な XML を空の番組として扱わない。
4. 必要な画像を取得し、DO 内で Hono JSX を使って静的 HTML を生成する。初回や全ページの再生成は分割し、未完了分を Alarm で続行する。
5. R2 への書き込みと公開を確認してから公開済みの版を記録する。次回の Cron は RSS が未変更でも未完了の作業を確認する。

通常の閲覧では DO を呼び出さない。トップ、各回、前後リンク、一覧、サイトマップなど、変更が波及する範囲を検証する。テーマ変更だけでも再生成できるよう、RSS の更新状態と設定の版を別に扱う。

## 失敗時と公開境界

- 生成途中のファイルで公開中のサイトを壊さない。公開先の切り替え、キャッシュ更新、失敗時の復旧を一緒に検証する。
- RSS の説明文は HTML を含み得る。許可する要素と URL を制限し、画像取得先やリダイレクト、サイズも検証する。
- サイトで公開するファイルと内部状態を分離する。認証情報、未公開データ、取得した生の RSS を公開領域に置かない。
- R2 のカスタムドメインでのキャッシュと Worker 経由の配信を比較する。後者では閲覧ごとの Worker 実行が無料枠に与える影響も計測する。

## 設計判断

`Accepted` は合意済みの方針、`Proposed` は採用候補を表す。実装の完了状況は[ロードマップ](roadmap.md)で管理する。

| ADR | 状態 | 判断 |
|---|---|---|
| [0001](decisions/0001-product-scope.md) | Accepted | 対象ユーザーと製品範囲 |
| [0002](decisions/0002-language-and-framework.md) | Proposed | JavaScript と Hono JSX |
| [0003](decisions/0003-cloudflare-architecture.md) | Proposed | Cloudflare の構成と無料枠 |
| [0004](decisions/0004-rss-synchronization.md) | Proposed | RSS 同期と中断後の再開 |
| [0005](decisions/0005-static-site-generation.md) | Proposed | DO での静的生成と R2 への公開 |
| [0006](decisions/0006-media-storage.md) | Accepted | 音源モードと v1.0 の範囲 |
| [0007](decisions/0007-deployment-and-configuration.md) | Proposed | 導入・設定・更新方法 |
| [0008](decisions/0008-episode-urls.md) | Accepted | エピソードの識別と公開 URL |
