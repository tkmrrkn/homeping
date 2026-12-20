/**
 * 予定の通知と、LINEの友だち追加／ブロックの処理を、簡易GAS環境で検証する。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGas, response } = require('./fake-gas');

const EVENT = {
  id: 'e1', status: 'confirmed', summary: '歯医者', updated: '2026-12-20T01:00:00Z', htmlLink: 'https://calendar.google.com/e1',
  start: { dateTime: '2026-12-21T01:00:00Z' }, end: { dateTime: '2026-12-21T02:00:00Z' },
};

function createApp(change = {}) {
  const properties = {
    CALENDAR_ID: 'primary', LINE_CHANNEL_ACCESS_TOKEN: 'test-token', LINE_USER_IDS: 'U1,U2',
    CALENDAR_SYNC_TOKEN: 'sync1', CALENDAR_EVENT_IDS_0: '[]', ...change,
  };
  const world = { pages: [], asked: [], sent: [], devSent: [], line: () => response(200) };
  const { gas } = createGas(properties, (url, options) => {
    if (url === 'https://api.line.me/v2/bot/message/broadcast') {
      world.devSent.push({ token: options.headers.Authorization, ...JSON.parse(options.payload) });
      return response(200);
    }
    assert.equal(url, 'https://api.line.me/v2/bot/message/push');
    assert.equal(options.method, 'post');
    assert.equal(options.contentType, 'application/json');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    world.sent.push(JSON.parse(options.payload));
    return world.line(world.sent.length);
  }, (calendarId, params) => {
    world.asked.push({ calendarId, ...params });
    const page = world.pages.shift();
    if (page instanceof Error) throw page;
    return page;
  });
  const check = (...items) => {
    world.pages.push({ items, nextSyncToken: 'sync2' });
    gas.checkCalendarUpdates();
  };
  return { gas, world, properties, check };
}

const titles = world => world.sent.map(({ messages }) => messages[0].altText);
const texts = ({ messages }) => JSON.stringify(messages).match(/"text":"[^"]*"/g).map(t => t.slice(8, -1));

test('新しい予定は追加、知っている予定は変更として、登録済みの全員に送る', () => {
  const { world, properties, check } = createApp();
  check({ ...EVENT, location: '駅前', description: '保険証' });
  assert.deepEqual(world.sent.map(s => s.to), ['U1', 'U2']);
  assert.deepEqual(texts(world.sent[0]), [
    'カレンダー', '予定追加', '歯医者', '開始', '2026/12/21 10:00', '終了', '2026/12/21 11:00',
    '場所', '駅前', '説明', '保険証',
  ]);
  assert.equal(world.sent[0].messages[0].contents.footer.contents[0].action.uri, EVENT.htmlLink);
  assert.equal(properties.CALENDAR_SYNC_TOKEN, 'sync2');

  check(EVENT);
  assert.deepEqual(titles(world).slice(2), ['予定変更: 歯医者', '予定変更: 歯医者']);
});

test('終日の予定は、終わりの日を1日戻して表示する', () => {
  const { world, check } = createApp();
  check({ ...EVENT, start: { date: '2026-12-21' }, end: { date: '2026-12-22' } });
  check({ ...EVENT, start: { date: '2026-12-21' }, end: { date: '2026-12-24' } });
  assert.ok(texts(world.sent[0]).includes('2026/12/21（終日）'));
  assert.ok(texts(world.sent[2]).includes('2026/12/21 〜 2026/12/23'));
});

test('削除は、知っている予定だけを知らせる', () => {
  const { world, properties, check } = createApp({ CALENDAR_EVENT_IDS_0: '["e1"]' });
  check({ ...EVENT, status: 'cancelled' }, { ...EVENT, id: 'unknown', status: 'cancelled' });
  assert.deepEqual(titles(world), ['予定削除: 歯医者', '予定削除: 歯医者']);
  assert.equal(properties.CALENDAR_EVENT_IDS_0, '[]');
});

test('1人に送れなくても、もう1人には送り、予定の確認を続ける', () => {
  for (const fail of [() => { throw new Error('Timeout'); }, () => response(429)]) {
    const { world, properties, check } = createApp();
    world.line = count => (count === 1 ? fail() : response(200));
    check(EVENT);
    assert.deepEqual(world.sent.map(s => s.to), ['U1', 'U2']);
    assert.equal(properties.CALENDAR_EVENT_IDS_0, '["e1"]');
  }
});

test('初期化では、全ページの予定を覚えるだけで、何も送らない', () => {
  const { gas, world, properties } = createApp();
  world.pages.push({ items: [EVENT], nextPageToken: 'p2' }, { items: [{ ...EVENT, id: 'e2' }], nextSyncToken: 'sync9' });
  gas.initializeCalendarSync();
  assert.equal(properties.CALENDAR_EVENT_IDS_0, '["e1","e2"]');
  assert.equal(properties.CALENDAR_SYNC_TOKEN, 'sync9');
  assert.equal(world.asked[1].pageToken, 'p2');
  assert.equal(world.sent.length, 0);
});

test('Sync Tokenがないか失効していれば、初期化を促す', () => {
  assert.throws(() => createApp({ CALENDAR_SYNC_TOKEN: '' }).gas.checkCalendarUpdates(), /initializeCalendarSync/);

  const { gas, world, properties } = createApp();
  world.pages.push(new Error('API error 410'));
  assert.throws(() => gas.checkCalendarUpdates(), /失効/);
  assert.equal(properties.CALENDAR_SYNC_TOKEN, undefined);
});

test('友だち追加で登録し、ブロックで外す', () => {
  const { gas, properties } = createApp();
  const post = (type, userId) => gas.doPost({ postData: { contents: JSON.stringify({ events: [{ type, source: { userId } }] }) } });
  post('follow', 'U3');
  post('follow', 'U3');
  assert.equal(properties.LINE_USER_IDS, 'U1,U2,U3');
  post('unfollow', 'U1');
  assert.equal(post('message', 'U9'), '{"status":"ok"}');
  assert.equal(properties.LINE_USER_IDS, 'U2,U3');
});

test('予定が2000件あっても、すべて覚えられる', () => {
  const { gas, world, properties, check } = createApp();
  const events = Array.from({ length: 2000 }, (_, i) => ({ ...EVENT, id: `abcdefghijklmnopqrstuv${i}_20261221T010000Z` }));
  world.pages.push({ items: events, nextSyncToken: 'sync1' });
  gas.initializeCalendarSync();
  check(events[0], events[1999]);
  assert.deepEqual([...new Set(titles(world))], ['予定変更: 歯医者']);

  check({ ...events[1999], status: 'cancelled' });
  check(events[1999]);
  assert.deepEqual([...new Set(titles(world).slice(4))], ['予定削除: 歯医者', '予定追加: 歯医者']);

  // 減ったときに、使わなくなった分を残さない
  world.pages.push({ items: [EVENT], nextSyncToken: 'sync1' });
  gas.initializeCalendarSync();
  assert.deepEqual(Object.keys(properties).filter(key => key.startsWith('CALENDAR_EVENT_')), ['CALENDAR_EVENT_IDS_0']);
});

test('以前の形で覚えた予定を引き継ぎ、古い記録は消す', () => {
  const { world, properties, check } = createApp({
    CALENDAR_EVENT_IDS_0: null, CALENDAR_EVENT_CACHE: '{"e1":{"updated":"x"},"e2":{"updated":"x"}}',
  });
  check(EVENT);
  assert.equal(titles(world)[0], '予定変更: 歯医者');
  assert.equal(properties.CALENDAR_EVENT_IDS_0, '["e1","e2"]');
  assert.ok(!('CALENDAR_EVENT_CACHE' in properties));
});

test('見た目の確認は、追加・変更・削除の3つを開発用のチャネルにだけ送る', () => {
  const { gas, world } = createApp({ LINE_DEV_CHANNEL_ACCESS_TOKEN: 'dev-token' });
  gas.testCalendarNotification();
  assert.equal(world.sent.length, 0);
  assert.equal(world.devSent.length, 1);
  assert.equal(world.devSent[0].token, 'Bearer dev-token');
  assert.deepEqual(world.devSent[0].messages.map(m => m.altText.split(':')[0]), ['予定追加', '予定変更', '予定削除']);
  assert.throws(() => createApp().gas.testCalendarNotification(), /LINE_DEV_CHANNEL_ACCESS_TOKEN/);
});
