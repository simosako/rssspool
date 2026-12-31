# Proposal

## Why

各回の概要欄で紹介されたページをスマートフォンから直接開けない。RSS のタグ除去時に文言付きリンクの宛先も失われている。

## What Changes

- 各回の本文中の HTTP・HTTPS URL をリンクにし、既存リンクの表示文言と有効な宛先を保持する。
- 長い URL を折り返し、危険な属性や未対応の宛先を出力しない。
- 既存サイトにも反映し、宛先だけの修正も差分公開する。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

- `podcast-site` 各回の概要欄で開けるリンクと安全な表示の条件を追加する。

## Impact

RSS 解析、各回の保存データ、静的 HTML、差分判定、移行時の RSS 取得、テストと README が対象。番組紹介文、音源、各回の URL、設定は変更しない。
