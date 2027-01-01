# Design

## Context

[準備記録](../../../../docs/release-preparation.md) と [ADR 0005](../../../../docs/decisions/0005-static-site-generation.md) に基づき、PR #7 のマージコミット 4293305 を使う。

## Goals / Non-Goals

- 既存サイトに影響を与えず、表示、差分更新、復旧、実行負荷を確認する。長期観測や音源複製は行わない。

## Decisions

- 新規クローンを使用し、実番組用と合成データ用の状態を隔離する。検証専用の公開先、保存先、認証情報を使い、公開前の一覧と撤去後を照合する。

## Risks / Trade-offs

- 無料枠の消費や証明書の反映待ちを記録し、未計測の項目と確認済みの範囲を区別する。
