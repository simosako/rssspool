# Step 19 検証記録

## 概要

- 検証日: 2027-01-01 UTC
- 対象: `verify-public-installation`（開始時コミット `9890f69b9632f91ca3e4aa8e70a30045ea9e7c88`）
- 実行環境: Linux x86_64、Node.js 24.24.0、npm 11.21.3
- 配布物: `rssspool-1.0.0.tgz`、17 ファイル、68,173 bytes
- Cloudflare 認証: 作業開始時から環境に設定済みの API トークンとアカウント ID。認証設定の変更・トークン発行は行っていない。
- RSS: 実在番組・音源を使わない合成番組と、検証専用 Worker が返す合成 RSS・カバー画像・無音 WAV。

## クリーン環境と公開ガイド

リポジトリ外の一時ディレクトリに tarball を導入した。検証用 PATH からグローバル `cf` と Wrangler を除外し、英語版・日本語版ガイドの `init` → `npm install` → `npm run preview` を実行して `dist/index.html` を生成した。日本語 CLI × 英語サイト、英語 CLI × 日本語サイトでサイト言語と CLI 言語が独立し、RSS の番組名・各回タイトルが翻訳されないことを確認した。

`rssspool.json` の `title`、`podcastLabel` の変更と非表示、`accentColor`、`siteUrl`、`episodesPerPage`、`hiddenEpisodes`、`language`、および `custom.css` を変更してプレビューへの反映を確認した。

README の GitHub / raw.githubusercontent.com URL 29 件はすべて HTTP 404 だった。GitHub API でリポジトリが private であることを確認したため、匿名アクセスの HTTP 200 条件は未達である。公開設定・main 更新はこの作業範囲では行っていない。tarball と英日ガイドによるローカル導入は完了したが、この条件のため OpenSpec task 1.1 は未完了のまま残す。

## Cloudflare 実機

### 開始前一覧

開始前の読み取り専用一覧は Worker 3、Durable Object namespace 1、R2 bucket 2、zone 2。検証用サイトホストと合成 RSS ホストの DNS record はそれぞれ 0 件だった。

未認証の `doctor` は非ゼロ終了で未認証を示し、ブラウザログインを開始しなかった。認証済みの `doctor` は読み取り専用で専用ホストの DNS・Worker・R2・DO 衝突がないことを確認した。`npm run deploy -- --dry-run --domain <検証ホスト>` は成功した。対話確認で中止した初回 deploy はクラウドリソース、ローカル deploy state、秘密ファイルを作らなかった。承認済みの非対話実行では `--yes` を指定した。

### 初回公開・同期

初回 deploy は専用ホストに非公開 R2 bucket、SQLite-backed `Publisher` Durable Object、Custom Domain、15 分 Cron、秘密を作成し、HTTP 202 の分割公開を受付けた。公開完了後、トップ、`style.css`、`page-2.html`、`page-3.html`、各回ページ、合成音声 URL が HTTP 200 を返した。全 27 回、概要欄リンク、OGP、`lang`、カスタム CSS を確認した。`workers.dev` と preview URL は無効で、秘密ファイルはプロジェクト外の隔離ディレクトリに置かれ、ディレクトリ 0700・ファイル 0600 だった。

合成 RSS に第 28 回を追加して第 1 回を RSS から外し、手動 `npm run sync` を実行した。第 28 回が公開され、RSS から外れた第 1 回は SQLite に保持されて元の URL で HTTP 200 を返した。続いて第 29 回を追加し第 2 回を RSS から外したところ、2027-01-01 12:00 UTC の実 Cron で自動同期され、第 29 回がトップに現れた。Cron schedules API には `*/15 * * * *` が1件登録されていることを確認した。

設定を日本語表示に変更し、`hiddenEpisodes` に第 2 回のパスを指定、ラベルを非表示、タイトル・アクセント色・CSSを更新した。Worker build の反映待ちで初回 deploy が HTTP 412 になったため、運用ガイドの案内どおり `npm run sync` を再実行した。分割公開の HTTP 202 完了後に設定が反映され、対象回は一覧から消え HTTP 404、ほかの過去回は保持された。合成 RSS は同じ ETag に対する HTTP 304 も返すようにし、条件付き取得時の設定変更反映を確認した。

不正な `rssspool.json` は deploy 前に拒否された。壊れた RSS に対する手動 sync は HTTP 502 で失敗し、公開トップの SHA-256 は失敗前後で一致した。

### 一時停止・撤去

Cron schedule を削除し、schedule が 1 件から 0 件になったことと、サイトが HTTP 200 のまま維持されたことを確認した。その後、検証用 Worker を削除した。Worker とともに DO namespace・Custom Domain・DNS record が消えたことを API で確認した。専用 R2 bucket の 72 オブジェクトを全削除してから bucket を削除し、合成 RSS Worker も削除した。edge 反映待ちの後、両ホストへの到達もなくなった。

撤去後の一覧は開始前と一致した（Worker 3、Durable Object namespace 1、R2 bucket 2、zone 2）。両ホストの DNS record、検証用 Worker、DO namespace、R2 bucket は 0 件。検証用秘密、deploy state、tarball、ログ、RSS fixture、一時ディレクトリも削除した。API トークンは新規発行・変更・失効していない。

## 実装修正

実機では deploy 後の Cron schedules が 0 件だった。Worker config に schedule を含めても、deploy が実際の trigger apply を呼んでいなかった。`cf workers triggers deploy --prebuilt` を Worker deploy 後に実行するよう修正し、deploy 回帰テストを追加した。修正 tarball で再デプロイした後、Cron schedules API と 12:00 UTC の自動同期で確認した。公開ガイドの手順修正は不要だった。

## 確認範囲と未確認範囲

- 確認済み: Linux x86_64 / Node.js 24 / npm 11、API トークン、合成 RSS、初回公開、HTTP 202、手動同期、実 Cron、過去回保持、HTTP 304 の設定反映、非公開 404、障害時の公開維持、一時停止、撤去。
- 未確認: macOS、Windows、実デスクトップの OAuth ログイン、API トークンの厳密な最小権限、Cloudflare Free での大規模ページ分割計測、実 SNS のカード表示、npm レジストリ経由の導入。
- npm 公開、GitHub Release、tag、PR、merge は行っていない。

## 自動検証

- `npm test`: 75 / 75 成功
- `npm run test:workers`: 70 / 70 成功（benchmark 2、site 68）
- `OPENSPEC_TELEMETRY=0 openspec validate --all --strict`: 7 / 7 成功
- `git diff --check`: 成功
