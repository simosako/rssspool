# Design

## Context

[ADR 0007](../../../../docs/decisions/0007-deployment-and-configuration.md) の配布方針を更新する。[ADR 0005](../../../../docs/decisions/0005-static-site-generation.md) の生成処理を利用する。

## Goals / Non-Goals

Node.js 24 と npm だけでローカル確認まで進める。配信者は公開可能な RSS のみ指定する。常駐サーバー、Cloudflare 導入、翻訳基盤、npm への公開は対象外。

## Decisions

- bin と files を明示した単一パッケージを使い、プロジェクト側の npm scripts からローカル依存を呼ぶ。グローバル導入や Git の履歴は不要。
- RSS の保存先は利用者プロジェクト内で明確にし、外観設定と区別する。入力をシェルコードに埋め込まない。初期化は通信や npm install を自動実行せず、次のコマンドを表示する。
- 既存の生成処理を共有し、カレントディレクトリの設定とパッケージ内の標準 CSS を使う。従来の npm run generate も維持する。

## Risks / Trade-offs

公開前はレジストリから当該版を取得できない。テストでは tarball を利用し、合成 RSS とリポジトリ外の作業先で配布漏れを検知する。公開に必要な Worker の設定分離は Step 16 で検証する。
