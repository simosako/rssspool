# Proposal

## Why

既存サイトからの移行時に、配信者が過去のリンクを維持しつつ、各回の番号を読める URL で公開できるようにする。v1.0 配布前に、番号訂正と命名規則の変更で URL が変わる条件を定める。

## What Changes

- **BREAKING** 既定の各回パスを番号・シーズン優先に変更する。番号欠落時は短縮 ID、重複時は既存割当を優先して接尾辞を使う。
- **BREAKING** 同一 GUID でも命名入力の訂正や `episodeUrlPattern` の変更で改名する。全 HTML を再生成し、旧 URL の転送は任意の `redirects.txt` で明示する。
- SQLite に識別子とパスの対応を保持し、非公開指定を改名から独立させる。ローカルで移行用 CSV を出力する。
- 既存 DNS からの切替、ネイキッドドメインの転送、切り戻しの英日ガイドを追加する。正規表現による抽出は v1.0 の対象外とする。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

- `podcast-site` — 命名、重複解決、改名、非公開指定。
- `feed-sync` — 保存済み過去回を含む割当と再計算。
- `site-publication` — 公開版の切替と旧パスの転送。
- `npm-cli` — ローカル対応表と移行設定の検証・反映。

## Impact

RSS 解析、SQLite、静的生成、Worker の配信、R2 の公開対応表、CLI、テスト、配布物と公開ガイドを更新する。新しい外部サービスや依存は予定しない。Step 19 の検証以降に配布内容が変わるため、Step 20 前に再検証する。
