# Proposal

## Why

[Step 8 の検証](../../../docs/step8-results.md#新着が一時的に末尾へ移った原因)では、第 37 回の公開後に新着前と同じ ETag が一時的に返り、一覧の先頭と再生リンクが第 36 回に戻った。配信元や CDN から取得する順番と RSS の更新順が一致しないと、説明文やリンクの修正も巻き戻り得る。

## What Changes

- 同じ RSS URL で、保存済みの基準より古い channel/lastBuildDate を持つ応答を手動・定期同期の両方で取り込まない。
- 同時刻や比較できない場合は通常の同期を続け、配信者による並び替えや修正を反映する。
- 古い応答を受けても保存済みの内容から設定変更と公開の再試行を進める。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

- `feed-sync` 取得した RSS の採否と、古い応答を受けた場合の同期状態の保持を定める。

## Impact

RSS 解析、Publisher の SQLite に保存する取得条件、同期処理、Node・Workers テスト、README が対象。新規の Cloudflare リソース、依存パッケージ、利用者設定は不要。履歴のないローカル生成と一覧の並べ方は変更しない。
