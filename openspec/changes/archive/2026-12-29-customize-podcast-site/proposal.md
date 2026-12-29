# Proposal

## Why

現在は番組名を RSS から取得し、すべての番組に共通の CSS を使う。配信者が RSS や本体のソースを編集せず、自分の番組に合わせてサイトの表示を変えられるようにする。

## What Changes

- 表示用の番組名とアクセント色を個別に指定でき、さらに `custom.css` でスタイルを上書きできる。未設定なら従来の表示を保つ。
- ローカルで確認した設定を Cloudflare でも使い、再デプロイ後は RSS が未更新でも過去回まで反映する。
- 独自素材の配信、管理画面、導入の自動化は対象外とする。

## Capabilities

### New Capabilities

- `site-customization`: 配信者による表示設定と CSS の指定、変更・解除の反映。

### Modified Capabilities

## Impact

共通の HTML・CSS 生成、ローカル生成、DO の公開判定、設定例と README を更新する。既存の RSS 指定方法、公開 URL、配信元の音源、Cloudflare リソースは維持する。
