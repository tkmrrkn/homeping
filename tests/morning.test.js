/**
 * 毎朝のお知らせと、その項目（今日の予定・今日の特売・そろそろ買い時）を、メモリ上の簡易GAS環境で検証する。通信はすべて模擬する。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGas, response } = require('./fake-gas');

const PANTRY = 'https://script.google.com/macros/s/test/exec';
const MULTICAST = 'https://api.line.me/v2/bot/message/multicast';
const BROADCAST = 'https://api.line.me/v2/bot/message/broadcast';
const textsOf = message => JSON.stringify(message.contents.body).match(/"text":"[^"]*"/g).map(t => t.slice(8, -1));
const item = (name, from, to = from) => ({ name, deal: from ? { from, to } : null });
const bought = (name, avgCycle, daysAgo) => ({ name, deal: null, avgCycle, daysAgo });
const timed = (summary, start, end) => ({ summary, start: { dateTime: `${start}:00+09:00` }, end: { dateTime: `${end}:00+09:00` } });
const allDay = (summary, start, end) => ({ summary, start: { date: start }, end: { date: end } });

/** pantryとLINEをまねたアプリ。world の中身は、テストの途中で書き換えられる */
function createApp(change = {}) {
  const properties = {
    CALENDAR_ID: 'primary', LINE_CHANNEL_ACCESS_TOKEN: 'test-token', LINE_USER_IDS: 'U1,U2', PANTRY_URL: PANTRY, ...change,
  };
  const world = {
    now: new Date('2026-12-20T07:20:00+09:00'),
    items: [item('卵', '2026-12-20')],
    cart: [],
    events: [],
    listed: [],
    liffId: '123-abc',
    pantry: () => response(200, { ok: true, data: { masterItems: world.items, cart: world.cart, liffId: world.liffId } }),
    line: () => response(200),
    pantryCalls: 0,
    sent: [],
    devSent: [],
  };
  const { gas, triggers } = createGas(properties, (url, options) => {
    if (url === `${PANTRY}?api=state`) return world.pantry(++world.pantryCalls);
    if (url === MULTICAST) {
      world.sent.push({ ...options, body: JSON.parse(options.payload) });
      return world.line(world.sent.length);
    }
    if (url === BROADCAST) {
      world.devSent.push({ ...options, body: JSON.parse(options.payload) });
      return response(200);
    }
    if (url.endsWith('/quota')) return world.quota || response(200, { type: 'limited', value: 200 });
    if (url.endsWith('/quota/consumption')) return response(200, { totalUsage: 40 });
    throw new Error(`想定していない通信: ${url}`);
  }, (calendarId, params) => {
    world.listed.push({ calendarId, ...params });
    if (world.events instanceof Error) throw world.events;
    return { items: world.events };
  });
  gas.currentDate = () => world.now;
  return { gas, world, properties, triggers };
}

test('今日買えるものだけを、1通にまとめて登録済みの全員に送る', () => {
  const { gas, world } = createApp();
  world.items = [
    item('卵', '2026-12-20'), item('牛乳', '2026-12-18', '2026-12-21'),
    item('明日から', '2026-12-21'), item('昨日まで', '2026-12-18', '2026-12-19'), item('特売なし'),
  ];
  gas.notifyMorning();

  assert.equal(world.sent.length, 1);
  const { headers, body } = world.sent[0];
  assert.equal(headers.Authorization, 'Bearer test-token');
  assert.deepEqual(body.to, ['U1', 'U2']);
  const [message] = body.messages;
  assert.equal(message.altText, '今日の特売: 卵、牛乳');
  assert.deepEqual(textsOf(message), ['買い物', '今日の特売', '卵', '牛乳']);
  assert.equal(message.contents.footer.contents[0].action.uri, 'https://liff.line.me/123-abc');
});

test('今日の特売がなければ送らない', () => {
  const { gas, world } = createApp();
  world.items = [item('卵', '2026-12-21'), item('牛乳')];
  gas.notifyMorning();
  assert.equal(world.sent.length, 0);
});

test('同じ日に何度動いても1回だけ送り、次の日はまた送る', () => {
  const { gas, world } = createApp();
  world.items = [item('卵', '2026-12-20', '2026-12-21')];
  gas.notifyMorning();
  gas.notifyMorning();
  assert.equal(world.sent.length, 1);

  world.now = new Date('2026-12-21T07:20:00+09:00');
  gas.notifyMorning();
  assert.equal(world.sent.length, 2);
  assert.notEqual(world.sent[0].headers['X-Line-Retry-Key'], world.sent[1].headers['X-Line-Retry-Key']);
});

test('朝以外は送らない', () => {
  const { gas, world } = createApp();
  for (const time of ['00:30', '06:59', '09:00', '23:00']) {
    world.now = new Date(`2026-12-20T${time}:00+09:00`);
    gas.notifyMorning();
  }
  assert.equal(world.sent.length, 0);
});

test('LINEの一時的な不具合では同じキーで送り直し、二重に届かないようにする', () => {
  const { gas, world } = createApp();
  world.line = count => {
    if (count === 1) throw new Error('Timeout');
    return response(count === 2 ? 500 : 409); // 409は、前の送信が届いていた印
  };
  gas.notifyMorning();
  assert.equal(world.sent.length, 3);
  assert.equal(new Set(world.sent.map(s => s.headers['X-Line-Retry-Key'])).size, 1);

  gas.notifyMorning();
  assert.equal(world.sent.length, 3, '送れた扱いにする');
});

test('月の上限などで断られたら、繰り返さずエラーで知らせる', () => {
  const { gas, world } = createApp();
  world.line = () => response(429, { message: 'You have reached your monthly limit.' });
  assert.throws(() => gas.notifyMorning(), /429.*monthly limit/);
  assert.equal(world.sent.length, 1);
});

test('pantryが一度失敗しても聞き直し、だめなら黙らずに知らせる', () => {
  const { gas, world } = createApp();
  const ok = world.pantry;
  world.pantry = count => (count === 1 ? response(200, '<html>エラー</html>') : ok());
  gas.notifyMorning();
  assert.equal(world.sent.length, 1);

  for (const broken of [response(200, '<html></html>'), response(500), response(200, { ok: false, error: '故障' })]) {
    const app = createApp();
    app.world.pantry = () => broken;
    assert.throws(() => app.gas.notifyMorning(), /pantry/);
    assert.equal(app.world.pantryCalls, 3);
    assert.equal(app.world.sent.length, 0);
  }
});

test('LIFF IDがなければ、ボタンを付けずに送る', () => {
  const { gas, world } = createApp();
  world.liffId = '';
  gas.notifyMorning();
  assert.equal(world.sent[0].body.messages[0].contents.footer, undefined);
});

test('毎日7時の実行を1つだけ登録し、LINEには何も送らない', () => {
  const { gas, world, triggers } = createApp();
  triggers.push({ getHandlerFunction: () => 'checkCalendarUpdates' });
  gas.setupMorningTrigger();
  gas.setupMorningTrigger();
  assert.deepEqual(triggers.map(t => t.getHandlerFunction()), ['checkCalendarUpdates', 'notifyMorning']);
  assert.equal(triggers[1].atHour, 7);
  assert.equal(triggers[1].inTimezone, 'Asia/Tokyo');
  assert.equal(world.sent.length, 0);
});

test('設定が足りないか間違っていれば、登録せずに知らせる', () => {
  const check = (change, pattern, prepare = () => {}) => {
    const app = createApp(change);
    prepare(app.world);
    assert.throws(() => app.gas.setupMorningTrigger(), pattern);
    assert.equal(app.triggers.length, 0);
  };
  check({ PANTRY_URL: '' }, /PANTRY_URL/);
  check({ LINE_USER_IDS: '' }, /送り先/);
  check({}, /401/, world => { world.quota = response(401, { message: 'Authentication failed' }); });
});

const REMINDER = () => ({ category: 'shopping', title: 'そろそろ買い時', lines: ['洗剤'] });

test('項目が複数あっても、1人に1通だけにまとめて送る', () => {
  const { gas, world } = createApp();
  const shopping = gas.shoppingItems;
  const link = () => ({ ...REMINDER(), link: { label: '買い物リストを開く', uri: 'https://liff.line.me/123-abc' } });
  gas.morningItems = () => [shopping, () => null, link];
  gas.notifyMorning();

  assert.equal(world.sent.length, 1);
  const { messages } = world.sent[0].body;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].altText, '今日の特売: 卵 / そろそろ買い時: 洗剤');
  const { footer } = messages[0].contents;
  assert.deepEqual(textsOf(messages[0]), ['買い物', '今日の特売', '卵', 'そろそろ買い時', '洗剤']);
  assert.equal(footer.contents.length, 1, '同じ行き先のボタンは1つにする');
});

test('1つの項目が失敗しても残りは送り、失敗はエラーで知らせる', () => {
  const { gas, world } = createApp();
  gas.morningItems = () => [() => { throw new Error('壊れた項目'); }, REMINDER];
  assert.throws(() => gas.notifyMorning(), /壊れた項目/);
  assert.equal(world.sent.length, 1);

  gas.notifyMorning();
  assert.equal(world.sent.length, 1, '送れた分を、もう一度送らない');
});

test('見た目の確認は、時刻に関係なく開発用のチャネルにだけ送り、本番の記録を変えない', () => {
  const { gas, world, properties } = createApp({ LINE_DEV_CHANNEL_ACCESS_TOKEN: 'dev-token' });
  world.now = new Date('2026-12-20T15:00:00+09:00');
  gas.testMorningNotification();
  assert.equal(world.sent.length, 0);
  assert.equal(world.devSent.length, 1);
  assert.equal(world.devSent[0].headers.Authorization, 'Bearer dev-token');
  assert.equal(world.devSent[0].body.messages[0].altText, '今日の特売: 卵');
  assert.equal(properties.MORNING_NOTIFY_STATE, undefined);

  world.items = [];
  gas.testMorningNotification();
  assert.match(world.devSent[1].body.messages[0].altText, /見本/, '知らせることがない日は見本を送る');
});

test('開発用のトークンがないか本番と同じなら、確認用の送信をしない', () => {
  for (const token of ['', 'test-token', ' test-token ']) {
    const { gas, world } = createApp({ LINE_DEV_CHANNEL_ACCESS_TOKEN: token });
    assert.throws(() => gas.testMorningNotification(), /LINE_DEV_CHANNEL_ACCESS_TOKEN/);
    assert.equal(world.sent.length + world.devSent.length, 0);
  }
});

// ---- 今日の予定 ----

test('今日の予定・特売・買い時を、この順で1通にまとめる', () => {
  const { gas, world } = createApp();
  world.events = [timed('歯医者', '2026-12-20T10:00', '2026-12-20T11:00')];
  world.items = [item('卵', '2026-12-20'), bought('洗剤', 30, 20)];
  gas.notifyMorning();

  const [message] = world.sent[0].body.messages;
  assert.deepEqual(textsOf(message), [
    'カレンダー', '今日の予定', '10:00　歯医者', '買い物', '今日の特売', '卵', 'そろそろ買い時', '洗剤',
  ]);
  assert.equal(message.contents.footer.contents.length, 1);
  assert.equal(world.pantryCalls, 1, '買い物リストに聞くのは1回だけ');
});

test('今日の予定は、日本の今日の分だけを、繰り返しも含めて聞く', () => {
  const { gas, world } = createApp();
  gas.todaysEventsItem('2026-12-31');
  assert.deepEqual(world.listed, [{
    calendarId: 'primary',
    timeMin: '2026-12-31T00:00:00+09:00',
    timeMax: '2027-01-01T00:00:00+09:00',
    singleEvents: true,
    orderBy: 'startTime',
  }]);
});

test('終日の予定と、日をまたぐ予定の書き方', () => {
  const { gas, world } = createApp();
  world.events = [
    allDay('旅行', '2026-12-19', '2026-12-21'),
    allDay('昨日の行事', '2026-12-19', '2026-12-20'),
    allDay('明日の行事', '2026-12-21', '2026-12-22'),
    timed('夜勤', '2026-12-19T22:00', '2026-12-20T07:30'),
    timed('出張', '2026-12-19T09:00', '2026-12-22T18:00'),
    timed('忘年会', '2026-12-20T18:30', '2026-12-21T00:30'),
    { start: { dateTime: '2026-12-20T20:00:00+09:00' }, end: { dateTime: '2026-12-20T21:00:00+09:00' } },
  ];
  assert.deepEqual([...gas.todaysEventsItem('2026-12-20').lines], [
    '終日　旅行', '〜07:30　夜勤', '終日　出張', '18:30　忘年会', '20:00　(タイトルなし)',
  ]);
});

test('断った招待は出さず、予定がなければ項目ごと出さない', () => {
  const { gas, world } = createApp();
  world.events = [{
    ...timed('断った会', '2026-12-20T10:00', '2026-12-20T11:00'),
    attendees: [{ self: true, responseStatus: 'declined' }],
  }];
  assert.equal(gas.todaysEventsItem('2026-12-20'), null);
});

test('予定を読めなくても、買い物のお知らせは届く', () => {
  const { gas, world } = createApp();
  world.events = new Error('カレンダーの不具合');
  assert.throws(() => gas.notifyMorning(), /カレンダーの不具合/);
  assert.deepEqual(textsOf(world.sent[0].body.messages[0]), ['買い物', '今日の特売', '卵']);
});

// ---- そろそろ買い時 ----

test('そろそろ買い時は、買い物リストと同じ決まりで、その日になった1回だけ出す', () => {
  // [購入の間隔, 出す日（最後に買ってから）]。間隔の3分の1前、最短2日前
  for (const [avgCycle, dueDay] of [[30, 20], [14, 9], [7, 5], [4, 2], [2, 1], [1, 1]]) {
    const { gas, world } = createApp();
    const days = [];
    for (let daysAgo = 0; daysAgo <= avgCycle + 5; daysAgo++) {
      world.items = [bought('洗剤', avgCycle, daysAgo)];
      if (gas.shoppingItems('2026-12-20').some(Boolean)) days.push(daysAgo);
    }
    assert.deepEqual(days, [dueDay], `${avgCycle}日ごと`);
  }
});

test('1回しか買っていないものと、もう買うものに入っているものは、買い時に出さない', () => {
  const { gas, world } = createApp();
  world.items = [bought('ガム', null, 8), bought('洗剤', 30, 20), bought('牛乳', 7, 5)];
  world.cart = [{ name: '洗剤' }];
  gas.notifyMorning();
  assert.deepEqual(textsOf(world.sent[0].body.messages[0]), ['買い物', 'そろそろ買い時', '牛乳']);
});
