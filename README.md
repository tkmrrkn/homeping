# calping

> **cal**endar + **ping** — カレンダーが変わったら、LINE で知らせる。

Google カレンダーの予定追加・変更・削除を検知し、LINE に Flex Message で通知する Google Apps Script です。

## 機能

- **予定追加**通知：タイトル・日時・場所・説明・カレンダーへのリンクを送信
- **予定変更**通知：同上
- **予定削除**通知：タイトルと削除日時を送信
- LINE Bot の友だち追加／ブロックに応じた通知対象ユーザーの自動管理

## アーキテクチャ

```
[Google カレンダー]
        │ 変更検知（Sync Token 方式）
        ▼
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

## ファイル構成

```
.
├── Config.js               # 設定の読み込み
├── Calendar.js             # 予定の変更の通知
├── Line.js                 # 送り先の登録と、LINE への送信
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
| `CALENDAR_SYNC_TOKEN` | 自動管理 | 差分取得用 Sync Token |
| `CALENDAR_EVENT_IDS_0`〜 | 自動管理 | 把握している予定の ID。追加か変更かの判定に使う。1つの値は 9KB までなので、分けて保存する |
| `LINE_USER_IDS` | 自動管理 | 通知対象ユーザー ID（カンマ区切り） |

## 主要な関数

| 関数名 | 説明 |
|---|---|
| `initializeCalendarSync()` | 初期化。全予定を取得して Sync Token を保存する |
| `checkCalendarUpdates()` | 差分チェックと LINE 通知（トリガーから定期実行） |
| `doPost(e)` | LINE Webhook エンドポイント（友だち追加/ブロックを処理） |
| `testNotification()` | テスト通知の送信 |

## トラブルシューティング

**`initializeCalendarSync() を実行してください。` というエラーが出る**
→ GAS エディタで `initializeCalendarSync` を実行してください。

**`SyncTokenが失効しました。` というエラーが出る**
→ Sync Token の有効期限が切れています。`initializeCalendarSync` を再実行してください。

**通知が届かない**
→ `LINE_USER_IDS` プロパティに値が入っているか確認してください。LINE Bot を友だち追加すると自動登録されます。

## ライセンス

MIT
