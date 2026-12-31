# Proposal

## Why

Step 7 までの実機検証は合成 RSS と短時間の操作に限られており、実際の配信サービスの RSS を使った標準設定復帰後 24 時間の継続運用、スマートフォンでの実体験、および利用量試算と実測の差が未確認である。Step 9 の v1.0 リリース判断の前に、配信者の許可を得た実番組「OTF Talk」で導入から標準復帰後 24 時間の運用・撤去までを通し検証し、手順書と運用資料の不足を洗い出したい。

## What Changes

- 公開リポジトリの最新コミットから新規チェックアウトし、[README.md](../../../../README.md#cloudflare-で公開する) の手順に沿って実番組「OTF Talk」（公開 RSS: `https://anchor.fm/s/f95e6290/podcast/rss`、36 件）を Cloudflare Free の専用リソースへ導入する。
- 標準表示はスマートフォン実機と幅 360 px の Chromium で一覧・各回・カバー画像・配信元音声の再生を確認し、幅 360 px の Chromium で外観カスタマイズ（`title`、`accentColor`、`custom.css`）を確認する。
- 標準設定への復帰後、既定の 15 分間隔 Cron で 24 時間継続運用し、実配信元に対する定期同期（Weak ETag による HTTP 304 を含む応答傾向）、`hiddenEpisodes` による非公開と再公開、旧版自動削除（GC）の収束、および期間中に配信元 RSS が更新された場合はその自動反映を観測・記録する。
- 検証前後の Cloudflare 利用量（`benchmark/check-usage.js` 等）と [benchmark/usage-estimation.js](../../../../benchmark/usage-estimation.js) の試算値を比較し、実測との差・計測限界・導入手順の改善点を `docs/step8-results.md`、`README.md`、`docs/roadmap.md`（必要に応じて関連 ADR・`docs/usage-estimation.md`）へ反映する。
- 検証完了後に今回の検証用リソース（Cron、独自ドメイン、DNS レコード、Worker、DO 名前空間、R2 バケット、一時トークン）を撤去し、残存 0 件を確認する。本番運用への移行は v1.0 判断後に別途行う。
- 新機能追加、製品仕様の変更、v1.0 タグ・GitHub Release 作成は含めない。

## Capabilities

### New Capabilities

### Modified Capabilities

## Impact

既存の `podcast-site`、`site-publication`、`feed-sync`、`site-customization`、`usage-estimation` の実運用における挙動とドキュメントの整合性を検証する。リポジトリの変更対象は手順書（`README.md`）と検証記録・運用資料（`docs/`）に限る。検証中に製品コードの修正や仕様変更が必要と判明した場合は別変更として切り出す。公開ファイルには番組名（OTF Talk）と公開 RSS URL を記載し、検証用ホスト名、Cloudflare アカウント識別子、認証トークンは記載しない。
