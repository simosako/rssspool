# Proposal

## Why

配信者が開発リポジトリを複製せず、自分の番組の設定と CSS を維持しながらサイトを試せるようにする。

## What Changes

- 単一の npm パッケージ rssspool に初期化とローカルプレビューの CLI を含める。
- 配布ファイルを限定し、実際の配布物を一時ディレクトリに導入して検証する。

## Capabilities

### New Capabilities

- npm-cli

### Modified Capabilities

なし。

## Impact

Node.js 24、npm 配布設定、ローカル生成とテストが対象。既存のソース導入と Worker は維持する。レジストリ公開や Cloudflare の操作は行わない。
