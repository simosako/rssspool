# Proposal

## Why

現在の HTML には共有用のメタデータがなく、トップと各回のリンクを共有したときにどの説明や画像が選ばれるかを配信者が指定できない。既存の番組情報を使って、リンクを開く前に番組や各回の内容が分かるようにする。

## What Changes

- トップと各回の静的 HTML にページごとの Open Graph と X 向けのカード情報を加える。
- 任意の公開サイト URL を設定すると、各ページの共有用 URL を絶対 URL で出力する。未設定の既存サイトでもタイトルや説明を出力する。
- 各回の og:image と twitter:image にはその回の有効な `itunes:image` を優先し、未指定・無効なら番組カバーを使う。トップとページ本体の画像は番組カバーのままにする。
- 既存サイトでは RSS を再取得し、移行後は各回の画像 URL の変更を差分公開に反映する。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

- `podcast-site` トップと各回の共有用メタデータ、安全な表示と欠落時の扱いを追加する。
- `site-customization` 公開サイト URL の設定、検証、変更と解除の動作を追加する。

## Impact

RSS 解析、各回の画像 URL の保存、HTML 生成、設定の読み込み、公開時の変更検知と描画入力指紋、テスト、README を更新する。新しい Cloudflare リソースや画像の複製は不要。ラベルの設定と一覧のページ分割は別の Change で扱う。
