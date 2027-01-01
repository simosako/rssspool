# Proposal

## Why

[候補の実機検証](../../../../docs/release-candidate.md)で R2 の内部エラーによる公開中断が 20 回発生した。次回の Cron まで待つと初回公開が長引く。

## What Changes

- 公開時の R2 書き込みで内部エラー 10001 を受けた場合に、失敗した操作だけを最大 3 回再試行する。
- 再試行を安全に記録し、上限後は既存の失敗・再開処理に戻す。

## Capabilities

### New Capabilities

なし。

### Modified Capabilities

- site-publication

## Impact

公開用 DO、ログ、テスト、運用文書が対象。新しいリソースや設定は不要。再試行分の書き込みと待ち時間が増える。
