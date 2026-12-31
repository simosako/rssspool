# Proposal

## Why

[OTF Talk の実機確認](../../../docs/step8-results.md#スマートフォン実機での確認)で、トップの番組名の上にある「PODCAST」を番組に合わせて変更したり、非表示にしたりしたいという要望が挙がった。現在は HTML に固定されている。

## What Changes

- `rssspool.json` に任意の文字列 `podcastLabel` を追加する。省略で従来の「PODCAST」、空文字で装飾を含め非表示にする。
- ローカル生成と公開サイトで同じ設定を使い、定期更新ではラベルだけの変更でトップの HTML だけを再生成する。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

- `site-customization` トップのラベルの表示、非表示、設定解除、検証と差分反映の条件を追加する。

## Impact

共通設定、トップの描画、一覧の描画入力指紋、テスト、README が対象。番組名、各回のページ、共有メタデータ、RSS 解析、公開 URL は変えない。依存パッケージや Cloudflare リソースは追加しない。
