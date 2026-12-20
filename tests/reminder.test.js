/**
 * リマインドの登録・一覧・取り消し・お知らせを、メモリ上の簡易GAS環境で検証する。通信はすべて模擬する。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGas, response } = require('./fake-gas');

const textsOf = message => JSON.stringify(message.contents ?? message).match(/"text":"[^"]*"/g).map(t => t.slice(8, -1));
const parts = node => [node, ...(node.contents || []).flatMap(parts)];
const buttonsOf = ({ contents: { body, footer } }) => (
  [body, footer].filter(Boolean).flatMap(parts).filter(part => part.type === 'button')
);

function createApp() {
  const properties = { CALENDAR_ID: 'primary', LINE_CHANNEL_ACCESS_TOKEN: 'test-token', LINE_USER_IDS: 'U1,U2' };
  const world = { now: Date.parse('2026-12-20T15:10:00+09:00'), replies: [], sent: [], devSent: [], line: () => response(200) };
  const { gas, triggers } = createGas(properties, (url, options) => {
    const request = { ...options, body: JSON.parse(options.payload) };
    if (url.endsWith('/reply')) { world.replies.push(request.body); return response(200); }
    if (url.endsWith('/broadcast')) { world.devSent.push(request); return response(200); }
    if (url.endsWith('/multicast')) { world.sent.push(request); return world.line(world.sent.length); }
    throw new Error(`想定していない通信: ${url}`);
  });
  gas.currentDate = () => new Date(world.now);
  let count = 0;
  const post = event => {
    const before = world.replies.length;
    gas.doPost({ postData: { contents: JSON.stringify({ events: [event] }) } });
    return world.replies.slice(before).map(reply => reply.messages[0])[0];
  };
  const base = userId => ({ replyToken: 'r', webhookEventId: `EVENT${++count}`, source: { type: 'user', userId } });
  return {
    gas, world, properties, triggers,
    say: (text, userId = 'U1', change = {}) => post({ ...base(userId), type: 'message', message: { type: 'text', text }, ...change }),
    press: (button, userId = 'U1') => post({ ...base(userId), type: 'postback', postback: { data: button.action.data } }),
    goTo: time => { world.now = Date.parse(`${time}:00+09:00`); gas.sendDueReminders(); },
    saved: () => Object.keys(properties).filter(key => key.startsWith('REMINDER_')).map(key => JSON.parse(properties[key])),
    onTime: () => triggers.filter(t => t.getHandlerFunction() === 'sendRemindersOnTime'),
  };
}

test('頼むと日時を確かめる返事が届き、その時刻に頼んだ本人だけに知らせる', () => {
  const { world, say, goTo, saved } = createApp();
  const reply = say('明日18時 牛乳を買う');
  assert.deepEqual(textsOf(reply), ['リマインド', '登録しました', '牛乳を買う', '日時', '12/21（月）18:00']);
  assert.equal(world.sent.length, 0);

  goTo('2026-12-21T17:58');
  assert.equal(world.sent.length, 0);
  goTo('2026-12-21T18:00');
  assert.deepEqual(world.sent[0].body.to, ['U1']);
  assert.deepEqual(textsOf(world.sent[0].body.messages[0]), ['リマインド', '牛乳を買う']);
  assert.equal(world.sent[0].body.messages[0].altText, '牛乳を買う');
  assert.deepEqual(saved(), [], '済んだら消す');
  goTo('2026-12-21T18:01');
  assert.equal(world.sent.length, 1);
});

test('「みんなに」なら、登録済みの全員に知らせる', () => {
  const { world, say, goTo } = createApp();
  assert.deepEqual(textsOf(say('明日18時 みんなに 鍋をする')).slice(-2), ['届く人', '家族全員']);
  goTo('2026-12-21T18:00');
  assert.deepEqual(world.sent[0].body.to, ['U1', 'U2']);
});

test('繰り返しは、知らせたあと次の回に進む', () => {
  const { world, say, goTo, saved } = createApp();
  const reply = say('毎週金曜 20時 ゴミ');
  assert.deepEqual(textsOf(reply).slice(-4), ['日時', '毎週金曜 20:00', '次回', '12/25（金）20:00']);
  goTo('2026-12-25T20:00');
  assert.equal(saved()[0].at, Date.parse('2027-01-01T20:00:00+09:00'));
  goTo('2027-01-01T20:00');
  assert.equal(world.sent.length, 2);
  assert.notEqual(world.sent[0].headers['X-Line-Retry-Key'], world.sent[1].headers['X-Line-Retry-Key']);
});

test('少し早く動いても、同じ回を二度知らせない', () => {
  const { world, gas, say, goTo } = createApp();
  say('毎日 18時 薬');
  world.now = Date.parse('2026-12-20T17:59:45+09:00');
  gas.sendDueReminders();
  goTo('2026-12-20T18:00');
  assert.equal(world.sent.length, 1);
});

test('一覧には自分の分だけが早い順に出て、そこから取り消せる', () => {
  const { say, press, saved } = createApp();
  say('12/25 10時 ケーキ');
  say('明日18時 牛乳');
  say('明日18時 ないしょ', 'U2');
  const list = say('一覧');
  assert.deepEqual(textsOf(list), ['リマインド', '牛乳', '12/21（月）18:00', 'ケーキ', '12/25（金）10:00']);

  const [cancel] = buttonsOf(list);
  assert.match(press(cancel, 'U2').text, /ありません/, '他の人は取り消せない');
  assert.equal(saved().length, 3);
  assert.deepEqual(textsOf(press(cancel)), ['リマインド', '取り消しました', '牛乳']);
  assert.deepEqual(saved().map(r => r.content).sort(), ['ないしょ', 'ケーキ']);
  assert.match(press(cancel).text, /ありません/);
});

test('一覧は、ほかの言い方でも出せる', () => {
  const { say, saved } = createApp();
  say('明日18時 牛乳');
  for (const text of ['一覧', 'リスト', ' リスト ', 'リマインド一覧', 'リマインドのリスト', '一覧を見せて', 'リスト見せて', '一覧を見る']) {
    assert.ok(textsOf(say(text)).includes('牛乳'), text);
  }
  assert.match(say('買い物リスト').text, /明日18時/, '買い物リストは、リマインドの一覧ではない');
  say('明日18時 リスト');
  assert.equal(saved().length, 2, '日時があれば登録する');
});

test('一覧に何もなければ、頼み方を伝える', () => {
  assert.match(createApp().say('一覧').text, /明日18時/);
});

test('登録が多くても、一覧は10件までにして残りの数を伝える', () => {
  const { say } = createApp();
  for (let i = 1; i <= 12; i++) say(`明日${i}時 用事${i}`);
  const list = say('一覧');
  assert.equal(buttonsOf(list).length, 10);
  assert.ok(textsOf(list).includes('ほかに2件あります'));
});

test('「1時間後にもう一度」は、押した人だけに、1時間後に1回だけ知らせる', () => {
  const { world, say, press, goTo } = createApp();
  say('明日18時 みんなに 鍋をする');
  goTo('2026-12-21T18:00');
  const [snooze] = buttonsOf(world.sent[0].body.messages[0]);
  world.now = Date.parse('2026-12-21T18:05:00+09:00');
  assert.ok(textsOf(press(snooze, 'U2')).includes('12/21（月）19:05'));
  press(snooze, 'U2');
  goTo('2026-12-21T19:05');
  assert.equal(world.sent.length, 2);
  assert.deepEqual(world.sent[1].body.to, ['U2']);
});

test('ボタンに入れる値は、内容が一番長くてもLINEの上限の300文字に収まる', () => {
  const { gas, world, say, goTo } = createApp();
  say(`明日18時 ${'"'.repeat(100)}`);
  goTo('2026-12-21T18:00');
  const [snooze] = buttonsOf(world.sent[0].body.messages[0]);
  assert.ok(snooze.action.data.length <= 300, String(snooze.action.data.length));
  assert.ok(gas);
});

test('読めない文や長すぎる内容には、登録せずに理由を返す', () => {
  const { say, saved } = createApp();
  assert.match(say('ありがとう').text, /明日18時/);
  assert.match(say('今日 牛乳').text, /時刻/);
  assert.match(say('今日10時 牛乳').text, /過ぎて/);
  assert.match(say('明日18時').text, /内容/);
  assert.match(say(`明日18時 ${'あ'.repeat(101)}`).text, /100文字/);
  assert.equal(saved().length, 0);
});

test('1人50件までにする', () => {
  const { say, saved } = createApp();
  for (let i = 0; i < 50; i++) say('明日18時 用事');
  assert.match(say('明日18時 用事').text, /50件/);
  assert.equal(saved().length, 50);
});

test('登録済みでない人・グループ・文字以外には応えない', () => {
  const { world, say, saved } = createApp();
  say('明日18時 牛乳', 'U9');
  say('明日18時 牛乳', 'U1', { source: { type: 'group', groupId: 'G', userId: 'U1' } });
  say('', 'U1', { message: { type: 'sticker' } });
  assert.equal(world.replies.length + saved().length, 0);
});

test('LINEが同じ知らせを二度送ってきても、1件だけ登録する', () => {
  const { say, saved } = createApp();
  say('明日18時 牛乳', 'U1', { webhookEventId: 'SAME' });
  say('明日18時 牛乳', 'U1', { webhookEventId: 'SAME' });
  assert.equal(saved().length, 1);
});

test('自動実行は、一番早い時刻の1つと、動かなかったときのための1時間ごとの1つだけにする', () => {
  const { triggers, say, press, goTo, onTime } = createApp();
  triggers.push({ getHandlerFunction: () => 'checkCalendarUpdates' });
  say('12/25 10時 ケーキ');
  say('明日18時 牛乳');
  assert.equal(onTime().length, 1);
  assert.equal(onTime()[0].at.getTime(), Date.parse('2026-12-21T18:00:00+09:00'));
  assert.equal(triggers.filter(t => t.getHandlerFunction() === 'sendDueReminders').length, 1);

  goTo('2026-12-21T18:00');
  assert.equal(onTime()[0].at.getTime(), Date.parse('2026-12-25T10:00:00+09:00'));
  press(buttonsOf(say('一覧'))[0]);
  assert.equal(onTime().length, 0);
  assert.ok(triggers.some(t => t.getHandlerFunction() === 'checkCalendarUpdates'));
});

test('送れなければ10分後に同じキーで試し、3回だめならあきらめて知らせる', () => {
  const { world, say, goTo, saved, gas } = createApp();
  say('明日18時 牛乳');
  say('明日18時 電話', 'U2');
  world.line = () => response(429, { message: 'monthly limit' });
  for (const time of ['18:00', '18:10', '18:20']) {
    assert.throws(() => goTo(`2026-12-21T${time}`), /429/);
  }
  assert.equal(world.sent.length, 6, '1件が失敗しても、残りも試す');
  assert.equal(new Set(world.sent.map(s => s.headers['X-Line-Retry-Key'])).size, 2);
  assert.equal(saved().length, 0);
  gas.sendDueReminders();
  assert.equal(world.sent.length, 6);
});

test('1つの知らせの処理に失敗しても、残りは処理する', () => {
  const { gas, world } = createApp();
  const event = text => ({ type: 'message', replyToken: 'r', webhookEventId: text, source: { type: 'user', userId: 'U1' }, message: { type: 'text', text } });
  gas.doPost({ postData: { contents: JSON.stringify({ events: [{ type: 'follow' }, event('明日18時 牛乳')] }) } });
  assert.equal(world.replies.length, 1);
});

test('見た目の確認は、開発用のチャネルにだけ送り、何も登録しない', () => {
  const { gas, world, properties, saved } = createApp();
  properties.LINE_DEV_CHANNEL_ACCESS_TOKEN = 'dev-token';
  gas.testReminderNotification();
  assert.equal(world.devSent[0].body.messages.length, 3);
  assert.equal(world.sent.length + saved().length, 0);
});

test('リマインドのカードに、緑のボタンや空の箱を作らない', () => {
  const { gas, world, say, goTo } = createApp();
  const cards = [say('明日18時 牛乳'), say('一覧')];
  goTo('2026-12-21T18:00');
  cards.push(world.sent[0].body.messages[0]);
  for (const card of cards) {
    assert.ok(buttonsOf(card).every(b => b.style !== 'primary'));
    const boxes = parts(card.contents.body).filter(p => p.type === 'box' && !p.backgroundColor);
    assert.ok(boxes.every(b => b.contents.length > 0));
  }
  assert.ok(gas);
});
