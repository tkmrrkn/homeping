# homeping

> **home** + **ping** — 家のことを、LINE で知らせる。

Google カレンダーの予定の追加・変更・削除と、毎朝その日の予定・特売・買い時を、LINE に Flex Message で通知する Google Apps Script です。トークで頼んだことを、その時刻に知らせるリマインドもできます。

## 機能

- **予定追加**通知：タイトル・日時・場所・説明・カレンダーへのリンクを送信
- **予定変更**通知：同上
- **予定削除**通知：タイトルと削除日時を送信
- **毎朝のお知らせ**（使う場合のみ）：朝7時台に、今日知らせることを1通にまとめて送信。なければ送らない
  - 今日の予定：時刻と名前だけ。断った招待は出さない
  - 今日の特売：買い物リストの定番商品のうち、今日が特売のもの
  - そろそろ買い時：いつもの間隔から見て、買い時になったもの。なった日に1回だけ出す。2回買った商品から対象になり、もう買うものに入っていれば出さない
- **リマインド**：トークで「明日18時 牛乳を買う」と頼むと、その時刻に頼んだ本人へ送信
- LINE Bot の友だち追加／ブロックに応じた通知対象ユーザーの自動管理

## アーキテクチャ

```
[Google カレンダー]        [買い物リスト pantry]
        │ 変更検知・今日の予定     │ 今日の特売・買い時
        │ （Sync Token 方式）      │ （毎朝1回聞きに行く）
        ▼                          ▼
[Google Apps Script]  ←── 時間駆動トリガー（定期実行）
        │
        │ Flex Message
        ▼
  [LINE Messaging API]
        │
        ▼
   [LINE ユーザー]
```

変更検知には Calendar API の **Sync Token** を使用します。差分のみを取得するため、API 呼び出しが効率的です。

## セットアップ

### 1. 前提条件

- Google アカウント
- LINE Developers アカウント
- [Node.js](https://nodejs.org/) のインストール
- [clasp](https://github.com/google/clasp) のインストール（ローカルからのデプロイに必要）

```bash
npm install -g @google/clasp
```

### 2. LINE Bot の作成

1. [LINE Developers Console](https://developers.line.biz/) でプロバイダーとチャンネル（Messaging API）を作成
2. **チャンネルアクセストークン（長期）** を発行・控える
3. Webhook URL は後で設定します

### 3. Google Apps Script プロジェクトの作成

1. [Google Apps Script](https://script.google.com/) で新規プロジェクトを作成
2. スクリプト ID を控える（プロジェクト設定画面で確認できます）

> **補足**: Google Calendar API は `appsscript.json` に設定済みのため、`clasp push` 時に自動で有効化されます。

### 4. ローカル環境の準備

```bash
# clasp でログイン
clasp login

# .clasp.json.example をコピーして設定
cp .clasp.json.example .clasp.json
# .clasp.json を編集して scriptId を設定

# コードをデプロイ
clasp push
```

### 5. スクリプト プロパティの設定

GAS プロジェクトの「プロジェクトの設定」→「スクリプト プロパティ」に以下を追加します。

| プロパティ名 | 説明 |
|---|---|
| `CALENDAR_ID` | 監視するカレンダーの ID（例: `primary` または `xxx@group.calendar.google.com`） |
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE チャンネルアクセストークン（長期） |

### 6. 初期化

GAS エディタで `initializeCalendarSync` を実行します。既存の全予定を取得して Sync Token を保存します。

> **注意**: 初回実行時は Google カレンダーへのアクセス許可を求められます。

### 7. Webhook URL の設定

GAS プロジェクトをウェブアプリとしてデプロイし、発行された URL を LINE Developers Console の Webhook URL に設定します。

- 「次のユーザーとして実行」: 自分
- 「アクセスできるユーザー」: 全員（匿名を含む）

### 8. トリガーの設定

GAS の「トリガー」から `checkCalendarUpdates` を時間駆動で定期実行するよう設定します（例: 1分ごと）。

### 9. LINE Bot を友だち追加

LINE で Bot を友だち追加すると、自動でユーザー ID が登録されて通知が届くようになります。

### 10. 毎朝のお知らせの設定（使う場合のみ）

買い物リスト（pantry）のウェブアプリが動いていることが前提です。

1. スクリプト プロパティ `PANTRY_URL` に、pantry のウェブアプリ URL（`https://script.google.com/macros/s/.../exec`）を設定します。
2. GAS エディタで `Morning.js` の `setupMorningTrigger` を実行し、権限を承認します。今日知らせる内容・送り先の人数・今月の送信数を実行ログに出し、毎朝7時台のお知らせを登録します。LINE には何も送りません。

> **注意**: このファイルを追加すると、自動実行を登録する権限が増えます。`clasp push` のあとは、すぐに 2 を実行してください。承認するまで、予定の通知も止まることがあります。

- 期間が数日の特売は、終わる日まで毎朝入ります。
- 送るのは1日1回だけです。一時的な不具合のときは、二重に届かない方法で送り直します。

> **補足**: LINE の送信数は、届いた人数で数えます。無料のプランでは月200通までで、予定の通知と合わせて数えます。超えると、どちらも届かなくなります。

### 11. リマインドの設定（使う場合のみ）

1. Webhook URL に使っているデプロイを、新しいバージョンに更新します。トークへの返事は、デプロイした時点のコードで動くためです。
2. LINE Developers Console で「Webhook の利用」がオンになっていることを確かめます。「Webhook の再送」はオフのままにします。
3. LINE Official Account Manager の応答メッセージがオンなら、二重に返事が届かないようオフにします。

時刻に知らせる自動実行は、最初に頼んだときに登録されます。

### リマインドの使い方

| 送る文 | 届く時 |
|---|---|
| `明日18時 牛乳を買う` | 次の日の 18:00 |
| `12/25 午後6時 ケーキ` / `金曜 20時 電話` / `30分後 火を止める` | その日時 |
| `明日 牛乳を買う` / `明日の夜 電話` | 時刻がなければ朝 8:00。朝は 8:00、昼は 12:00、夕方は 17:00、夜は 20:00 |
| `毎日 21時 薬` / `平日 7時 ゴミ` / `毎週金曜 20時 ゴミ` / `毎月25日 10時 振込` | 繰り返し。その日がない月は、最後の日 |
| `明日18時 みんなに 鍋をする` | 家族全員に届く。「全員に」「家族全員に」でもよい。そのあとは空白を空ける |
| `一覧` / `リスト` | 自分が登録した分を見て、取り消せる |

- 届いたカードの「1時間後にもう一度」で、押した人にだけもう一度知らせます。
- 登録や一覧の返事は、LINE の月の送信数に数えられません。時刻のお知らせは、届いた人数で数えます。
- 送れなかったときは 10 分おきに 3 回まで試し、だめなら GAS の通知メールで知らせます。
- 時刻から 1 分ほど遅れて届くことがあります。

### 12. リッチメニューの設定（使う場合のみ）

LINE Official Account Manager の「リッチメニュー」で、横に3つ並ぶ「小」のテンプレートを選び、`assets/rich-menu.png` をアップロードします。

| ボタン | タイプ | 入れるもの |
|---|---|---|
| A 買い物リスト | リンク | 買い物リスト（pantry）の LIFF の URL |
| B カレンダー | リンク | `https://calendar.google.com/calendar/r?openExternalBrowser=1`（LINE の外のブラウザで開く） |
| C リマインド | テキスト | `一覧` |

画像を変えるときは、`assets/rich-menu.html` を直し、2500×843 で画像にします。

### 見た目を確かめるには

スクリプト プロパティ `LINE_DEV_CHANNEL_ACCESS_TOKEN` に開発用のチャネルのトークンを設定し、次の関数を実行します。開発用のチャネルを友だち追加している人にだけ届きます。

- `Morning.js` の `testMorningNotification`：毎朝のお知らせ。今日の内容か、なければ見本
- `Calendar.js` の `testCalendarNotification`：予定の追加・変更・削除の見本
- `Reminder.js` の `testReminderNotification`：リマインドの登録・お知らせ・一覧の見本。見本のボタンは、押しても動きません

### 毎朝のお知らせに項目を足すには

1. 項目のファイルを作り、`Schedule.js` の `todaysEventsItem` と同じ形の関数を書きます。今日知らせることがなければ `null` を返します。
2. `Morning.js` の `morningItems` に、その関数を加えます。

1通にまとめて送るので、項目を増やしても LINE の送信数は増えません。1つの項目が失敗しても、残りの項目は届きます。

## テスト

```bash
npm test
```

予定の通知・毎朝のお知らせ・リマインドを、通信を模擬して検証します。

## ファイル構成

```
.
├── Config.js               # 設定の読み込み
├── Calendar.js             # 予定の変更の通知
├── Morning.js              # 毎朝のお知らせ（項目を集めて1通で送る）
├── Schedule.js             # 毎朝のお知らせの項目：今日の予定
├── Shopping.js             # 毎朝のお知らせの項目：今日の特売と、そろそろ買い時
├── Reminder.js             # リマインドの登録・一覧・取り消し・お知らせ
├── ReminderTime.js         # リマインドの日時の読み取り
├── Card.js                 # 送るカードの見た目（どのお知らせも共通）
├── Common.js               # 今の日時・待ち合わせ・やり直しなど、共通の道具
├── Line.js                 # LINE からの受け取りと、LINE への送信
├── assets/                 # リッチメニューの画像と、その元の HTML
├── tests/                  # テストと、テスト用の簡易 GAS 環境
├── package.json            # テストの実行
├── .claspignore            # GAS に送るファイルの指定
├── appsscript.json         # GAS プロジェクト設定
├── .clasp.json.example     # clasp 設定テンプレート
└── .gitignore
```

## スクリプト プロパティ一覧

| プロパティ名 | 設定方法 | 説明 |
|---|---|---|
| `CALENDAR_ID` | 手動設定 | 監視対象カレンダー ID |
| `LINE_CHANNEL_ACCESS_TOKEN` | 手動設定 | LINE チャンネルアクセストークン |
| `PANTRY_URL` | 手動設定 | 買い物リスト（pantry）のウェブアプリ URL。毎朝のお知らせを使う場合のみ |
| `LINE_DEV_CHANNEL_ACCESS_TOKEN` | 手動設定 | 開発用のチャネルのトークン。見た目を確かめる場合のみ |
| `MORNING_NOTIFY_STATE` | 自動管理 | 毎朝のお知らせを送った日の記録 |
| `CALENDAR_SYNC_TOKEN` | 自動管理 | 差分取得用 Sync Token |
| `CALENDAR_EVENT_IDS_0`〜 | 自動管理 | 把握している予定の ID。追加か変更かの判定に使う。1つの値は 9KB までなので、分けて保存する |
| `REMINDER_〜` | 自動管理 | 登録したリマインド。1件ずつ保存し、済むと消える |
| `LINE_USER_IDS` | 自動管理 | 通知対象ユーザー ID（カンマ区切り） |

## 主要な関数

| 関数名 | 説明 |
|---|---|
| `initializeCalendarSync()` | 初期化。全予定を取得して Sync Token を保存する |
| `checkCalendarUpdates()` | 差分チェックと LINE 通知（トリガーから定期実行） |
| `setupMorningTrigger()` | 毎朝のお知らせの設定を確かめ、毎朝の実行を登録する |
| `notifyMorning()` | 今日知らせることがあれば LINE に通知（トリガーから毎朝実行） |
| `testMorningNotification()` | 毎朝のお知らせの見た目を、開発用のチャネルで確かめる |
| `sendDueReminders()` | 時刻になったリマインドを送る（自動実行） |
| `testReminderNotification()` | リマインドの見た目を、開発用のチャネルで確かめる |
| `doPost(e)` | LINE Webhook エンドポイント（友だち追加/ブロックと、リマインドの頼みを処理） |
| `testCalendarNotification()` | 予定の通知の見た目を、開発用のチャネルで確かめる |

## トラブルシューティング

**`initializeCalendarSync() を実行してください。` というエラーが出る**
→ GAS エディタで `initializeCalendarSync` を実行してください。

**`SyncTokenが失効しました。` というエラーが出る**
→ Sync Token の有効期限が切れています。`initializeCalendarSync` を再実行してください。

**通知が届かない**
→ `LINE_USER_IDS` プロパティに値が入っているか確認してください。LINE Bot を友だち追加すると自動登録されます。

## ライセンス

MIT
