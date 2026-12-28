# Proposal

## Why

配信者が自分の番組の RSS を指定し、サイトの見た目と再生の使い勝手を手元で確認できるようにする。

## What Changes

- 公開 RSS の URL を 1 つ指定して、番組紹介と一覧を載せたトップページ、各回の詳細ページ、共通 CSS を生成する。
- スマートフォンでも一覧から各回へ移動し、配信元の音声を再生できるようにする。

## Capabilities

### New Capabilities

- `podcast-site`: RSS から生成する静的サイトの表示、ページ間の移動、音声再生、再生成時の振る舞い。

### Modified Capabilities

## Impact

ローカル生成コマンド、標準テーマ、テストと README を追加・更新する。Cloudflare のリソースや認証情報は不要。公開、自動更新、過去回の永続化は後続の変更で扱う。
