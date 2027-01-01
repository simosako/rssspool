## MODIFIED Requirements

### Requirement: 各回の URL の維持
同じ識別子の回は命名規則とその回の命名に使う正規化済みの値が変わらない限り、既存の割当を維持する（SHALL）。変わった場合は再計算し、改名前の URL は別の回への再割当も明示した転送もなければ廃止する（MUST）。

#### Scenario: タイトル修正と新着追加
- **WHEN** 既定規則で GUID を維持してタイトルを修正し、別の回を先頭に追加する
- **THEN** 修正前の URL で新しいタイトルが表示される

#### Scenario: 番号訂正
- **WHEN** 同じ GUID の第56回を第57回に訂正し、新しいパスが空いている
- **THEN** /ep57.html で同じ回を閲覧でき、一覧も共有 URL も更新され、未転送の /ep56.html は 404 になる

### Requirement: 各回の非公開指定
配信者は rssspool.json の hiddenEpisodes に安定した非公開用キー（id: と小文字16進数32桁）または従来の相対パスを配列で指定し、指定した回を生成対象から除外できる（SHALL）。省略時と空配列では全回を対象にする。

#### Scenario: 先頭回を除外して再生成する
- **WHEN** 先頭回を非公開にして再生成する
- **THEN** その回の既存ファイルも一覧のリンクも残らず、再生案内は次の公開回を指す

#### Scenario: 全回が非公開
- **WHEN** 全回のキーを指定して生成する
- **THEN** 番組紹介と CSS は残り、各回へのリンクや再生案内は表示されない

#### Scenario: 不正な指定
- **WHEN** 配列以外の値、または有効なキーでも従来の episodes/<小文字16進数32桁>.html でもない値を指定する
- **THEN** 設定エラーを知らせ、前回の生成物を変更しない

#### Scenario: 改名しても非公開を維持
- **WHEN** 従来のパスまたは対応するキーで非公開にした後に番号や命名規則を変更する
- **THEN** 一覧、旧 URL、新 URL、転送元からその回を取得できず、解除後は新しい URL で公開される

## ADDED Requirements

### Requirement: 各回のパス生成
既定では有効な正整数の itunes:season と itunes:episode を使い、番号がないときは GUID（欠落時は音声 URL）由来の小文字16進数12桁の短縮 ID を使う（SHALL）。RSS の並び順を番号の代用にしてはならない（MUST）。

#### Scenario: シーズンと番号の組合せ
- **WHEN** 番号56についてシーズンなしとシーズン2の回を生成する
- **THEN** /ep56.html と /s2-ep56.html になる
- **WHEN** 番号が欠落または不正で短縮 ID が 4f2a839c12b7 の場合
- **THEN** シーズンなしでは /4f2a839c12b7.html、シーズン2では /s2-4f2a839c12b7.html になる

#### Scenario: パスの重複
- **WHEN** /s2-ep56.html が割当済みで別の回も同じ候補になる
- **THEN** 先の割当を保ち、新しい回には /s2-ep56-4f2a839c12b7.html のように短縮 ID を付加する
- **AND** 同時追加では識別子順に決定し、接尾辞でも重複するときは上書きせず生成を中止する

### Requirement: 命名テンプレート
rssspool.json の episodeUrlPattern で {id}、{year}、{month}、{day}、{episode}、{season}、{slug} と固定文字を組み合わせたサイト内の .html パスを指定できる（SHALL）。

#### Scenario: 日付と番号
- **WHEN** /{year}/{month}/ep{episode}.html で公開日が2024年11月の第8回を生成する
- **THEN** /2024/11/ep8.html となり、深い階層でも CSS と一覧へのリンクが機能する
- **AND** 必要な値がない回は /{id}.html にフォールバックする

#### Scenario: 使用する値だけを反映
- **WHEN** /s{season}/{slug}.html でタイトル由来の slug が変わる
- **THEN** その回のパスを再計算し、番号のみの訂正では変えない

#### Scenario: 不正な規則
- **WHEN** 未知の変数、外部 URL、親ディレクトリ参照、予約パスを含む設定を使う
- **THEN** 設定エラーを通知し、既存出力を維持する
