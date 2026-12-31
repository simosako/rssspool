# Design

## Context

動機と検証範囲は [proposal.md](proposal.md) を参照。

[ADR 0003](../../../../docs/decisions/0003-cloudflare-architecture.md)（Cloudflare 構成）、[ADR 0004](../../../../docs/decisions/0004-rss-synchronization.md)（RSS 定期同期と再開）、[ADR 0005](../../../../docs/decisions/0005-static-site-generation.md)（差分公開と旧版削除）、[ADR 0007](../../../../docs/decisions/0007-deployment-and-configuration.md)（導入と設定管理）の方針は Step 7 までに実装され、[Step 7 検証記録](../../../../docs/step7-results.md) で合成 RSS 100・1,000・5,000 件の動作を確認済みである。

今回対象とする実番組「OTF Talk」（`https://anchor.fm/s/f95e6290/podcast/rss`、配信者本人の許可済み）を事前確認したところ、2026-12-30 時点で以下の特性を持つ。

- エピソード数：36 件（XML 約 204 KB、全件 GUID・音声 URL・番組カバー画像あり）
- 生成サイズ：`index.html` 8,245 B、各回 HTML 平均 2,616 B（最小 1,986 B / 最大 4,092 B）
- 初回公開バッチ数：20 件上限のため 2 バッチ（初回呼び出し + Alarm 1 回）となり、実番組で分割公開の経路も通る
- 配信元の条件付き取得：Anchor（Spotify for Creators）は `Vary: Authorization, Accept-Encoding` と Weak ETag（`W/"..."`）を返し、同一クライアントでの再取得で HTTP 304 を確認済み

## Goals / Non-Goals

**Goals:**

- 公開済みコミットと [README.md](../../../../README.md#cloudflare-で公開する) だけを用いて、実番組の導入・更新・個別非公開/再公開・撤去を通し検証し、手順の不足や誤解しやすい箇所を改善する。
- 実配信元に対する既定 15 分間隔 Cron の継続運用（標準設定復帰後 24 時間）を通じて、定期同期、差分公開、旧版自動削除（GC）、スマートフォン閲覧・音声再生の挙動を観測・記録する。
- 運用前後の Cloudflare 利用量と [benchmark/usage-estimation.js](../../../../benchmark/usage-estimation.js)（[利用量試算ガイド](../../../../docs/usage-estimation.md)）の試算を比較し、実測との差と計測限界を整理する。

**Non-Goals:**

- 製品コードへの新機能追加や仕様変更、検証用管理エンドポイントの組み込み。
- 本番サイトとしての恒久運用（撤去手順の検証まで含め、本番化は v1.0 判断後に別途実施）。
- 大規模実番組（数千件）や複数ホスティングサービス間の網羅比較。

## Decisions

1. **公開コミットからの新規チェックアウトと無改変デプロイ**
   - 作業用の一時ディレクトリへ公開済みコミット（`8555505` 以降）を新規クローンし、[README.md](../../../../README.md#cloudflare-で公開する) の手順どおりに `npm ci`・`wrangler.site.local.jsonc` 作成・`--dry-run`・R2 作成・デプロイを行う。製品版コード（`src/worker.js` 等）は一切改変しない。
   - 観測は Worker ログ（`publication_accepted`、`publication_completed`、`gc_completed`、`gc_failed`、`scheduled_publication_failed` 等）、R2 オブジェクト一覧、HTTP 確認、スマートフォン確認、および `node benchmark/check-usage.js` で行う。
   - 代替案：既存作業ディレクトリでのデプロイや計測用エンドポイントの追加は、配信者の導入体験や手順の欠落を見落とすため採用しない。

2. **段階的な設定変更と標準復帰後 24 時間の観測（既定 15 分間隔 Cron）**
   - **導入と初期確認**: `node benchmark/check-usage.js` で開始前のベースラインを記録後、未使用サブドメインと専用 R2 バケットで初回デプロイ・公開を実施する（36 件 = 2 バッチ、想定 R2 PUT 40 回）。完了後、スマートフォン（実機および幅 360 px Chromium）で一覧・各回・カバー画像・配信元音声の再生を確認する。
   - **外観カスタマイズと定期反映**: 表示名は全回のページタイトルと一覧へのリンクに含まれるため、まず `title` だけを変え、全回の HTML の再生成を確認する。続いて表示名を維持し、`accentColor` と `custom.css` だけを変更して全回の HTML の再利用を確認する。各段階で再デプロイ後に手動公開せず 15 分間隔の Cron を待ち、幅 360 px の Chromium（モバイル表示）と HTTP 応答で表示・再生・URL を、R2 一覧と対応表で参照先を照合する。
   - **個別非公開・再公開と旧版自動削除**: 公開中の任意 1 回のパスを `hiddenEpisodes` に追加して再デプロイし、次回 Cron 後に一覧から除外され GET・HEAD とも HTTP 404 になること・他回が正常閲覧できることを確認する。次に `hiddenEpisodes` から外して再デプロイし、次回 Cron 後に同じ URL が HTTP 200 で復帰することを確認する。さらに複数回の版送り後に R2 オブジェクト数が公開中 + 直前版 + `current` へ GC で収束することを R2 一覧と `gc_completed` ログで確認する。
   - **継続自動更新の安定性確認**: 外観・非公開設定を標準状態に戻し、復帰版の公開完了から 24 時間継続稼働させ、15 分間隔 Cron での実 RSS 取得と日次リセット（00:00 UTC）を跨いだ連続稼働にエラーがないか確認する。期間中に配信元 RSS が更新された場合は新着・修正の自動反映も記録し、未発生の場合はその旨を明記する。
   - **利用量比較と撤去（終了時）**: 終了時に `node benchmark/check-usage.js` で利用量を再採取し、OTF Talk 36 件の試算ベースライン（標準復帰後 24 時間の Cron は 96 回。導入・設定変更分は別に集計し、初回 PUT 40 回、RSS 不変なら表示名変更 39 PUT、色・CSS 変更 3 PUT、非公開 3 PUT、再公開 4 PUT、標準復帰 40 PUT、標準復帰後の Cron 由来 R2 Class B 約 96 回 + 閲覧 3 GET/ファイル、月換算モデルでは Workers 196 回/ピーク日・R2 Class A 56 回/月・Class B 4,920 回/月・R2 容量 0.0002 GB-month）と突き合わせる。最後に README の停止・撤去手順どおり全専用リソースを削除し、残存 0 件を確認する。
   - 代替案：1 分間隔 Cron への短縮や数時間での打ち切りは、配信元キャッシュ期限・日次境界・実利用量増分の観測が不十分になるため採用しない。

3. **公開ドキュメントに記載する情報の境界**
   - 配信者本人の許可に基づき、番組名「OTF Talk」と公開 RSS URL（`https://anchor.fm/s/f95e6290/podcast/rss`）は OpenSpec および `docs/step8-results.md` に記録する。
   - 検証用ホスト名、Cloudflare アカウント ID、API トークン、`PUBLISH_TOKEN`、端末固有パス等の機微情報は公開ファイルに一切含めない。

## Risks / Trade-offs

- **配信元（Anchor / Varnish）の ETag 変動やキャッシュ遅延** → `Vary: Authorization, Accept-Encoding` やエッジ差により ETag が変わって HTTP 200 が返る可能性がある。200 応答時でも Step 7 の描画入力指紋により不要な R2 PUT や版切り替えが起きないかを確認し、実測の応答傾向を `docs/step8-results.md` に記録する。
- **利用量計測のアカウント合算・遅延・未取得項目** → `benchmark/check-usage.js` の Billing API と GraphQL は遅延・サンプリング・アカウント内他用途との合算を含み、SQLite 課金行数や DO 実課金 GB-s は取得できない。実測値・モデル試算・未取得項目を区別して記録し、無料枠内であることを過度に断定しない。
- **検証期間中に実 RSS の更新が発生しない可能性** → 検証のためだけに公開中番組の RSS を改変することは必須としない。実 RSS 更新が未発生の場合は、実 RSS への継続同期と設定・`hiddenEpisodes` 変更での差分公開を検証済み範囲とし、実配信元での新着・説明修正の反映は未発生（Step 5 の合成 RSS 検証済み）として制約に明記する。
- **検証中に製品コードの不具合や仕様不足が発見された場合** → 再現条件と影響を `docs/step8-results.md` に記録し、製品コードや仕様の変更は別 OpenSpec change として切り出す。本 change では手順書（`README.md`）と運用資料の改善のみを行う。
