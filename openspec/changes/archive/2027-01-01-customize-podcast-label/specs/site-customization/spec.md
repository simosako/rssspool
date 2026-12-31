# Spec Delta

## ADDED Requirements

### Requirement: トップの番組ラベル

配信者は `rssspool.json` の任意の文字列 `podcastLabel` でトップの番組名の上にあるラベルを変更・非表示にできる（SHALL）。ローカル生成と Cloudflare 公開で同じ検証と表示規則を使う（MUST）。

#### Scenario: 既定表示と設定解除
- **WHEN** podcastLabel を省略するか、変更・非表示の設定を削除する
- **THEN** 従来と同じ「PODCAST」と標準の装飾を表示する

#### Scenario: 独自の文言
- **WHEN** podcastLabel に「  Radio & <音声>  」を指定する
- **THEN** 前後の空白を除いた「Radio & <音声>」を大文字小文字を保ったテキストとして表示し、タグとして解釈しない
- **AND** 標準 CSS ではアクセント色と先頭の「●」を維持し、幅 360 px でも長い文言を折り返して読める

#### Scenario: ラベルの非表示
- **WHEN** podcastLabel が空文字または空白だけの文字列である
- **THEN** ラベル要素を出力せず、標準 CSS の「●」やラベル用の空行も残さない

#### Scenario: 定期更新での変更
- **WHEN** RSS が HTTP 304 を返し、ラベルの表示内容だけが変更・非表示・既定表示への復帰で変わる
- **THEN** 次の公開完了時にトップの HTML だけを再生成し、各回の HTML と CSS を再利用する
- **AND** 番組名、共有メタデータ、一覧の掲載順、再生リンクは変わらない

#### Scenario: 同じ表示への変更
- **WHEN** 他に変更がなく、省略から明示的な「PODCAST」に変えるか、ラベルの前後の空白だけを変更する
- **THEN** 定期更新で公開版を切り替えず、HTML と CSS を書き直さない

#### Scenario: 不正な値
- **WHEN** podcastLabel に null、真偽値、数値、配列またはオブジェクトを指定する
- **THEN** podcastLabel の設定エラーを知らせ、前回の生成物や公開版を維持する
