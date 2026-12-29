# Design

## Context

`src/site.js` は番組名を `show.title` から表示する。CLI は CSS をコピーし、Worker は同じ CSS をテキストとして取り込む。現在の DO は公開待ちがない状態で HTTP 304 を受けると生成を省略する。

## Goals / Non-Goals

**Goals:** 設定の検証と表示処理を共有し、RSS 由来の保存データと表示設定を分ける。

**Non-Goals:** RSS URL の移行、独自素材、テンプレート差し替え、CSS の構文検査、GitHub 連携。

## Decisions

1. **ルートに `rssspool.json` と `custom.css` を同梱する。** 初期内容は `{}` と空の CSS。CLI と Worker が同じファイルを取り込む。[ADR 0007](../../../../docs/decisions/0007-deployment-and-configuration.md) の YAML 案に対し、今回はパーサーを追加せずに済む JSON を提案する。RSS URL は従来の CLI 引数と `RSS_URL` を維持する。
2. **設定項目は任意の `title` と `accentColor`。** 例：`{"title":"夜のラジオ","accentColor":"#245abc"}`。空白だけの名前、文字列以外の値、`#RRGGBB` 形式に合わない色、未知のキーは拒否する。生成時だけ番組名を置き換え、既存の HTML エスケープを使う。
3. **既存の `style.css` にまとめる。** 番組ラベルと一覧・ナビゲーションのホバー色に CSS 変数を使う。既定色を維持し、指定色、追加 CSS の順に出力する。公開パスや R2 のファイル数は増えない。
4. **公開成功時の表示設定を記録する。** 表示名と完成した CSS から算出したハッシュを DO の SQLite に独立して保存する。前回と異なる場合は 304 でも保存済みの番組と過去回から生成する。[ADR 0005](../../../../docs/decisions/0005-static-site-generation.md) に沿って `current` 切り替え後にだけハッシュを更新し、公開待ちを解除する。毎回の強制生成を避け、既存の手動公開は維持する。

## Risks / Trade-offs

- 追加 CSS は外部参照や読みにくい配色を含み得る → 配信者が管理する公開情報として扱い、RSS から取り込まない。公開前のプレビュー手順を案内する。
- 設定変更時も全件生成の制約を受ける → 保存失敗時は旧版と前回のハッシュを保ち、次の同期で再試行する。

## Migration Plan

既存環境ではハッシュ未記録を変更ありとして初回だけ再生成する。設定を戻すときは `{}` と空の CSS で再デプロイする。従来の RSS データは変更しない。
