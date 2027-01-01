# Spec Delta

## ADDED Requirements

### Requirement: 番組サイトの表示言語の選択

配信者は `rssspool.json` の任意の `language` に `en` または `ja` を指定できる（SHALL）。省略時は RSS の `channel/language` の言語部分を大文字小文字を区別せずに判定し、欠落・不正・未対応なら英語を使う（MUST）。

#### Scenario: 設定と RSS の優先順位
- **WHEN** RSS が `ja-JP` で設定が `en` のサイトを生成する
- **THEN** 英語で表示し、指定を解除すると日本語に戻る

#### Scenario: 自動選択
- **WHEN** 設定を省略し、地域付きタグ、未対応の言語、言語のない RSS をそれぞれ使用する
- **THEN** `JA-jp` は日本語、`en-US`、`fr`、空欄、欠落、不正なタグは英語になる

#### Scenario: 不正な明示指定
- **WHEN** 設定に `ja-JP`、空文字、null など en と ja 以外の値を指定する
- **THEN** 設定エラーとして language と許容値を案内し、既存の出力と公開版を維持する

### Requirement: 表示言語の変更と差分公開

表示言語が変わった場合は公開対象の全 HTML を同じ言語で生成してから切り替え、変更のない CSS と各回の URL を維持する（MUST）。

#### Scenario: 未変更の RSS と指定解除
- **WHEN** 保存済み RSS が日本語で HTTP 304 が返り、英語の明示指定を解除する
- **THEN** トップ、追加一覧、RSS から外れた過去回を含む公開中の各回を日本語で再生成し、CSS は再利用する

#### Scenario: 配信元での言語変更
- **WHEN** 自動選択中に新しい RSS の言語だけが日本語から英語に変わる
- **THEN** 公開対象の全 HTML が英語になり、後から古い日本語の RSS が届いても表示言語は巻き戻らない

#### Scenario: 表示言語が同じ場合
- **WHEN** 定期同期で他の変更がなく、RSS の ja が ja-JP に変わるか、自動選択と同じ言語を明示する
- **THEN** HTML と CSS を書き直さない
