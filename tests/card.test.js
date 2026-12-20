/**
 * どのお知らせも、同じ見た目のカードで届くことを確かめる。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGas } = require('./fake-gas');

const { gas } = createGas({ CALENDAR_ID: 'primary', LINE_CHANNEL_ACCESS_TOKEN: 'test-token' });
const EVENT = {
  summary: '歯医者', htmlLink: 'https://calendar.google.com/', location: '駅前', description: '保険証',
  start: { dateTime: '2026-12-21T01:00:00Z' }, end: { dateTime: '2026-12-21T02:00:00Z' },
};
const LINK = { label: '開く', uri: 'https://example.com/a' };
const CARDS = {
  予定: gas.buildEventMessage(EVENT, '予定追加'),
  削除: gas.buildDeletedEventMessage(EVENT),
  特売: gas.buildMorningMessage([{ category: 'shopping', title: '今日の特売', lines: ['卵'], link: LINK }]),
};
/** 入れ子のすべての部品を並べる */
const parts = node => [node, ...(node.contents || []).flatMap(parts)];

test('余白・見出し・本文・ボタンの見た目が、どのカードでも同じになる', () => {
  const looks = Object.values(CARDS).map(({ contents: { body, footer } }) => {
    const [, title, { contents: [{ text: _, ...main }], spacing }] = body.contents[0].contents.map(({ text, ...style }) => style);
    const { action, ...button } = footer ? footer.contents[0] : {};
    return { padding: body.paddingAll, title, main, spacing, button: footer && button };
  });
  assert.deepEqual(looks[0], looks[2]);
  assert.deepEqual({ ...looks[1], button: looks[0].button }, looks[0]);
});

test('LINE Design Systemの決まりを守る', () => {
  const luminance = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  for (const { contents: { body, footer } } of Object.values(CARDS)) {
    assert.equal(body.paddingAll, '16px');
    for (const text of parts(body).filter(part => part.type === 'text')) {
      assert.ok(parseInt(text.size, 10) >= 12, '12より小さい文字を使わない');
      assert.ok(1.05 / (luminance(text.color) + 0.05) >= 3, '白い背景で読める濃さにする');
    }
    if (footer) assert.equal(footer.contents[0].color, '#06C755');
  }
});

test('ボタンが複数あっても、緑は1つだけにする', () => {
  const { contents } = gas.buildMorningMessage([
    { category: 'shopping', title: 'A', lines: ['1'], link: LINK }, { category: 'shopping', title: 'B', lines: ['2'], link: { ...LINK, uri: 'https://example.com/b' } },
  ]);
  assert.deepEqual(contents.footer.contents.map(b => b.style), ['primary', 'secondary']);
});

test('何のお知らせかを、色の印と文字の両方で示す', () => {
  const marks = card => parts(card.contents.body).filter(part => part.backgroundColor).map(part => part.backgroundColor);
  const names = card => parts(card.contents.body).filter(part => part.text).map(part => part.text);
  assert.deepEqual([marks(CARDS.特売), names(CARDS.特売)[0]], [['#06C755'], '買い物']);
  for (const card of [CARDS.予定, CARDS.削除]) {
    assert.deepEqual([marks(card), names(card)[0]], [['#4270ED'], 'カレンダー']);
  }
});

test('1通に同じ種類が続くときは、種類を1回だけ示す', () => {
  const section = (category, title) => ({ category, title, lines: ['1'] });
  const card = gas.buildMorningMessage([section('shopping', 'A'), section('shopping', 'B'), section('calendar', 'C')]);
  assert.deepEqual(parts(card.contents.body).filter(part => part.text).map(part => part.text),
    ['買い物', 'A', '1', 'B', '1', 'カレンダー', 'C', '1']);
});

test('種類の書き間違いは、送る前にエラーにする', () => {
  assert.throws(() => gas.buildMorningMessage([{ category: 'shoping', title: 'A', lines: ['1'] }]), /shoping/);
});

test('商品どうしの間隔は、見出しとの間隔より狭くする', () => {
  const [section] = CARDS.特売.contents.body.contents;
  assert.ok(parseInt(section.contents.at(-1).spacing, 10) < parseInt(section.spacing, 10));
});
