// ============================================================
// LINE
// 送り先の登録と、Messaging API の呼び出し
// ============================================================

const MAX_ATTEMPTS = 3;
const LINE_USER_IDS_KEY = 'LINE_USER_IDS';
const LINE_DEV_TOKEN_KEY = 'LINE_DEV_CHANNEL_ACCESS_TOKEN';

function doPost(e) {
  const body = JSON.parse(e.postData.contents);

  body.events.forEach(event => {
    try {
      handleLineEvent(event);
    } catch (error) {
      // 1つの失敗で、残りの処理を止めない
      Logger.log(`LINEからの知らせの処理に失敗 [${event.type}]: ${error}`);
    }
  });

  return ContentService
    .createTextOutput(JSON.stringify({ status: 'ok' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleLineEvent(event) {
  const { type, userId } = event.source;
  if (event.type === 'follow') registerUser(userId);
  if (event.type === 'unfollow') unregisterUser(userId);

  // GASではLINEからの通信かを署名で確かめられないため、登録済みの人からの分だけに応える
  if (type !== 'user' || !getRegisteredUserIds().includes(userId)) return;
  if (event.type === 'message' && event.message.type === 'text') handleReminderMessage(event);
  if (event.type === 'postback') handleReminderPostback(event);
}

function registerUser(userId) {
  const users = getRegisteredUserIds();
  if (users.includes(userId)) return;
  users.push(userId);
  PropertiesService
    .getScriptProperties()
    .setProperty(LINE_USER_IDS_KEY, users.join(','));
}

function unregisterUser(userId) {
  const users = getRegisteredUserIds().filter(id => id !== userId);
  PropertiesService
    .getScriptProperties()
    .setProperty(LINE_USER_IDS_KEY, users.join(','));
}

function getRegisteredUserIds() {
  const value = PropertiesService
    .getScriptProperties()
    .getProperty(LINE_USER_IDS_KEY);
  if (!value) return [];
  return value.split(',').map(id => id.trim()).filter(Boolean);
}

/** 登録済みの全員に送る。1人に送れなくても、残りの人には送る */
function sendLineMessage(message) {
  getRegisteredUserIds().forEach(userId => {
    try {
      callLine('post', '/push', { to: userId, messages: [message] });
    } catch (error) {
      Logger.log(`LINE送信失敗 [userId=${userId}]: ${error}`);
    }
  });
}

/** 複数の人に1回だけ送る。同じキーの送信をLINEは1回しか受け付けないので、送り直しても二重に届かない */
function sendOnce(userIds, messages, retryKey) {
  withRetry(() => {
    try {
      callLine('post', '/multicast', { to: userIds, messages }, { retryKey });
    } catch (error) {
      if (error.status !== 409) throw error; // 409は、前の送信が届いていた印
    }
  });
}

/** 送られた文やボタンに返事をする。返事は、月の送信数に数えられない */
function replyToLine(replyToken, message) {
  callLine('post', '/reply', { replyToken, messages: [message] });
}

function textMessage(text) {
  return { type: 'text', text };
}

/**
 * 見た目の確認用に、開発用のチャネルの友だち全員に送る。本番のトークンでは送らない。
 * @param {Object[]} messages 5件まで
 */
function sendToDevChannel(messages) {
  const token = (PropertiesService.getScriptProperties().getProperty(LINE_DEV_TOKEN_KEY) || '').trim();
  if (!token || token === CONFIG.lineChannelAccessToken.trim()) {
    throw new Error(`Script Property '${LINE_DEV_TOKEN_KEY}' に、開発用のチャネルのトークンを設定してください`);
  }
  callLine('post', '/broadcast', { messages }, { token });
  Logger.log(`開発用のチャネルに送りました: ${messages.map(({ altText }) => altText).join(' / ')}`);
}

/**
 * LINE Messaging API を呼び出す。
 * @param {{ retryKey: string=, token: string= }=} extra token がなければ本番のチャネルを使う
 * @return {Object} 応答
 * @throws {Error} LINEが断ったときは、status に応答の番号が入る
 */
function callLine(method, path, body, { retryKey, token = CONFIG.lineChannelAccessToken } = {}) {
  const options = {
    method,
    headers: { Authorization: `Bearer ${token}` },
    muteHttpExceptions: true,
  };
  if (body) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
  }
  if (retryKey) {
    options.headers['X-Line-Retry-Key'] = retryKey;
  }
  const response = UrlFetchApp.fetch(`https://api.line.me/v2/bot/message${path}`, options);
  const status = response.getResponseCode();
  if (status !== 200) {
    const error = new Error(`LINEが ${status} を返しました: ${response.getContentText().slice(0, 200)}`);
    error.status = status;
    throw error;
  }
  return JSON.parse(response.getContentText());
}

/** 一時的な不具合なら、間を空けてやり直す。断られたとき（400番台）は、やり直しても変わらないのですぐ終える */
function withRetry(action) {
  for (let attempt = 1; ; attempt++) {
    try {
      return action();
    } catch (error) {
      const refused = error.status >= 400 && error.status < 500;
      if (refused || attempt >= MAX_ATTEMPTS) throw error;
      Utilities.sleep(attempt * 5000);
    }
  }
}
