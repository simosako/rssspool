# Proposal

## Why

現在は静的サイトの言語属性と案内が日本語固定で、CLI のヘルプとエラーには英語と日本語が混在する。配信者が使い慣れた言語で操作しながら、番組のリスナーに合わせた言語でサイトを公開できるようにする。

## What Changes

- サイトは `rssspool.json` の `language`、RSS の `channel/language`、英語の順に表示言語を決める。従来は言語指定のない RSS でも日本語だったため、日本語を維持するには `"language": "ja"` を指定する。
- トップ、追加一覧、各回の言語属性と固定文言を英日両言語に対応させる。番組の原文、利用者のラベル、URL は保持する。
- CLI は `--lang`、`RSSSPOOL_LANG`、OS ロケール、英語の順に操作言語を決める。初期化から公開・診断まで一貫して案内する。
- 表示言語が変わったときは公開対象の全 HTML を更新し、変更のない CSS を再利用する。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

- `site-customization` — 表示言語の選択と同期時の反映。
- `podcast-site` — 各ページの言語属性、固定文言、アクセシビリティと原文の保持。
- `npm-cli` — サイトから独立した操作言語の選択、案内、エラー表示。

## Impact

RSS 解析・保存、設定検証、ローカル生成と Worker の描画、差分公開、CLI、npm 配布物とテストが対象。追加の翻訳ライブラリやクラウドリソースは不要。公開ガイドの英日整備は Step 18 で扱う。
