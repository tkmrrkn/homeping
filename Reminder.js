// ============================================================
// リマインド
// トークで「明日18時 牛乳を買う」と頼むと、その時刻にLINEで知らせる
// ============================================================

// 1件ずつ別の値に保存する。1つの値の上限（9KB）に当たらず、同時に変えても他の分を消さない
const REMINDER_KEY_PREFIX = 'REMINDER_';
const REMINDER_MAX_LENGTH = 100;
const REMINDER_MAX_PER_USER = 50;
const REMINDER_MAX_LISTED = 10;
const REMINDER_MAX_FAILURES = 3;
const REMINDER_FAILURE_WAIT_MS = 10 * 60 * 1000;
const REMINDER_SNOOZE_MS = 60 * 60 * 1000;
// 自動実行は数秒早く動くことがある
const REMINDER_EARLY_MS = 30 * 1000;

const REMINDER_LIST_PATTERN = /^(?:リマインドの?)?(?:一覧|リスト)(?:を?(?:見せて|見る|見たい))?$/;

const REMINDER_USAGE = '「明日18時 牛乳を買う」のように、日時と内容を送ると、その時刻に知らせます。\n\n'
  + '・毎週金曜 20時 ゴミ出し\n・30分後 火を止める\n・明日18時 みんなに 鍋をする（家族全員に届きます）\n\n'
  + '登録した分は「一覧」で見られます。';
const REMINDER_ERRORS = {
  unknown: REMINDER_USAGE,
  noTime: '時刻も付けてください。\n例：今日18時 牛乳を買う',
  past: 'その日時はもう過ぎています。これからの日時を送ってください。',
  noContent: '内容も付けてください。\n例：明日18時 牛乳を買う',
};

// ---- トークへの返事 ----

/** トークに文が送られたとき */
function handleReminderMessage({ source: { userId }, message, replyToken, webhookEventId }) {
  const text = message.text.trim();
  replyToLine(replyToken, REMINDER_LIST_PATTERN.test(text)
    ? buildReminderList(loadReminders().filter(reminder => reminder.userId === userId))
    : registerReminderText(userId, text, webhookEventId));
}

/** カードのボタンが押されたとき */
function handleReminderPostback({ source: { userId }, postback, replyToken }) {
  const { action, id, content } = JSON.parse(postback.data);
  if (action === 'cancel') replyToLine(replyToken, cancelReminder(userId, id));
  if (action === 'snooze') {
    replyToLine(replyToken, registerReminder({
      // 2回押しても1件になるよう、押した人とお知らせから決める
      id: `${id}-${userId.slice(-6)}`,
      userId,
      content,
      everyone: false,
      at: reminderNow() + REMINDER_SNOOZE_MS,
      repeat: null,
    }));
  }
}

/** @return {Object} 返事 */
function registerReminderText(userId, text, eventId) {
  const { error, ...parsed } = parseReminder(text, reminderNow());
  if (error) return textMessage(REMINDER_ERRORS[error]);
  if (parsed.content.length > REMINDER_MAX_LENGTH) {
    return textMessage(`内容は${REMINDER_MAX_LENGTH}文字までにしてください。`);
  }
  // LINEが同じ知らせを送り直しても、1件になる
  return registerReminder({ id: eventId || Utilities.getUuid(), userId, ...parsed });
}

/** @return {Object} 返事 */
function registerReminder(reminder) {
  return withReminderLock(() => {
    const others = loadReminders().filter(({ id, userId }) => userId === reminder.userId && id !== reminder.id);
    if (others.length >= REMINDER_MAX_PER_USER) {
      return textMessage(`登録できるのは1人${REMINDER_MAX_PER_USER}件までです。「一覧」から、要らないものを取り消してください。`);
    }
    saveReminder({ ...reminder, retryKey: Utilities.getUuid(), failures: 0 });
    scheduleNextReminder();
    return buildReminderRegistered(reminder);
  });
}

/** @return {Object} 返事 */
function cancelReminder(userId, id) {
  return withReminderLock(() => {
    const reminder = loadReminders().find(saved => saved.id === id && saved.userId === userId);
    if (!reminder) return textMessage('このリマインドは、もうありません。');
    deleteReminder(id);
    scheduleNextReminder();
    return buildCard({
      altText: `取り消しました: ${reminder.content}`,
      sections: [{ category: 'reminder', title: '取り消しました', lines: [reminder.content] }],
    });
  });
}

// ---- お知らせ ----

/** 一番早いリマインドの時刻に動く自動実行 */
function sendRemindersOnTime() {
  sendDueReminders();
}

/** 時刻になったリマインドを送る。sendRemindersOnTime が動かなかったときのため、1時間ごとにも動く */
function sendDueReminders() {
  const errors = [];
  try {
    loadReminders()
      .filter(({ at }) => at <= reminderNow() + REMINDER_EARLY_MS)
      .forEach(reminder => {
        let failed = false;
        try {
          sendReminder(reminder);
        } catch (error) {
          failed = true;
          errors.push(error.message);
        }
        withReminderLock(() => finishReminder(reminder, failed));
      });
  } finally {
    withReminderLock(scheduleNextReminder);
  }
  // 失敗をGASの通知メールで知らせる
  if (errors.length > 0) throw new Error(errors.join(' / '));
}

function sendReminder(reminder) {
  // ブロックした人には送らない
  const users = getRegisteredUserIds().filter(userId => reminder.everyone || userId === reminder.userId);
  if (users.length > 0) sendOnce(users, [buildReminderCard(reminder)], reminder.retryKey);
}

/** 送ったあとの記録。繰り返しなら次の回に進め、そうでなければ消す。送れなければ、少し待ってもう一度送る */
function finishReminder(reminder, failed) {
  const saved = loadReminders().find(({ id }) => id === reminder.id);
  // 送っている間に、取り消されたか、別の実行が先に進めた
  if (!saved || saved.retryKey !== reminder.retryKey) return;

  const failures = failed ? saved.failures + 1 : 0;
  if (failed && failures < REMINDER_MAX_FAILURES) {
    saveReminder({ ...saved, failures, at: reminderNow() + REMINDER_FAILURE_WAIT_MS });
    return;
  }
  const next = saved.repeat && nextOccurrence(saved.repeat, Math.max(reminderNow(), saved.at));
  if (next) saveReminder({ ...saved, failures: 0, at: next, retryKey: Utilities.getUuid() });
  else deleteReminder(saved.id);
}

/**
 * 一番早いリマインドの時刻に、自動実行を1つだけ登録する。
 * 1分ごとに確かめるより、GASの1日の実行時間の上限を使わない。
 */
function scheduleNextReminder() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers
    .filter(trigger => trigger.getHandlerFunction() === 'sendRemindersOnTime')
    .forEach(trigger => ScriptApp.deleteTrigger(trigger));
  if (!triggers.some(trigger => trigger.getHandlerFunction() === 'sendDueReminders')) {
    ScriptApp.newTrigger('sendDueReminders').timeBased().everyHours(1).create();
  }
  const [next] = loadReminders();
  if (next) {
    ScriptApp.newTrigger('sendRemindersOnTime')
      .timeBased()
      .at(new Date(Math.max(next.at, reminderNow() + 1000)))
      .create();
  }
}

// ---- 記録 ----

/** @return {Object[]} 早い順 */
function loadReminders() {
  return Object.entries(PropertiesService.getScriptProperties().getProperties())
    .filter(([key]) => key.startsWith(REMINDER_KEY_PREFIX))
    .map(([, value]) => JSON.parse(value))
    .sort((a, b) => a.at - b.at);
}

function saveReminder(reminder) {
  PropertiesService.getScriptProperties().setProperty(REMINDER_KEY_PREFIX + reminder.id, JSON.stringify(reminder));
}

function deleteReminder(id) {
  PropertiesService.getScriptProperties().deleteProperty(REMINDER_KEY_PREFIX + id);
}

function withReminderLock(action) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    return action();
  } finally {
    lock.releaseLock();
  }
}

/** 今の時刻。テストで差し替えられるよう関数にしている */
function reminderNow() {
  return Date.now();
}

// ---- 文面 ----

function buildReminderRegistered({ id, content, at, repeat, everyone }) {
  return buildCard({
    altText: `登録しました: ${content}`,
    sections: [{
      category: 'reminder',
      title: '登録しました',
      lines: [content],
      rows: [
        ...(repeat ? [['日時', describeRepeat(repeat)], ['次回', formatReminderTime(at)]] : [['日時', formatReminderTime(at)]]),
        ...(everyone ? [['届く人', '家族全員']] : []),
      ],
    }],
    links: [cancelButton(id)],
  });
}

function buildReminderCard({ id, content, at }) {
  // 回ごとに別の値にする。ボタンの値は300文字までなので、短くする
  const firedId = `S${id.slice(-8)}${Math.round(at / 60000).toString(36)}`;
  return buildCard({
    altText: content,
    sections: [{ category: 'reminder', title: content, lines: [] }],
    links: [{ label: '1時間後にもう一度', data: JSON.stringify({ action: 'snooze', id: firedId, content }) }],
  });
}

function buildReminderList(reminders) {
  if (reminders.length === 0) return textMessage(`登録したリマインドはありません。\n\n${REMINDER_USAGE}`);

  const listed = reminders.slice(0, REMINDER_MAX_LISTED);
  const rest = reminders.length - listed.length;
  const sections = listed.map(({ id, content, at, repeat }) => ({
    category: 'reminder',
    title: content,
    lines: [repeat ? describeRepeat(repeat) : formatReminderTime(at)],
    button: cancelButton(id),
  }));
  if (rest > 0) sections.push({ category: 'reminder', title: `ほかに${rest}件あります`, lines: [] });
  return buildCard({ altText: `リマインドの一覧（${reminders.length}件）`, sections });
}

function cancelButton(id) {
  return { label: '取り消す', data: JSON.stringify({ action: 'cancel', id }) };
}

/** 見た目の確認用。登録・お知らせ・一覧の見本を、開発用のチャネルの友だちにだけ送る。GASエディタから実行する。 */
function testReminderNotification() {
  const at = reminderNow() + REMINDER_SNOOZE_MS;
  const once = { id: 'sample-1', content: '牛乳を買う（見本）', at, repeat: null, everyone: false };
  const weekly = { ...once, id: 'sample-2', content: 'ゴミ出し（見本）', repeat: { type: 'weekly', days: [5], minutes: 1200 } };
  sendToDevChannel([buildReminderRegistered(once), buildReminderCard(once), buildReminderList([once, weekly])]);
}
