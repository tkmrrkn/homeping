// ============================================================
// リマインドの日時の読み取り
// 「明日18時 牛乳を買う」のような文を、日時と内容に分ける
// ============================================================

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const JST_OFFSET_MS = 9 * 60 * MINUTE_MS;
const WEEKDAYS = '日月火水木金土';

// 「家族に」は、「家族に 電話する」のように内容のことが多いので含めない
const EVERYONE_PATTERN = '(?:家族)?(?:みんな|全員)[にへ]';

/** 時刻が書かれていないときの時刻（時） */
const DEFAULT_HOURS = { 朝: 8, 午前: 8, 昼: 12, 午後: 12, 夕方: 17, 夜: 20, 晩: 20, 深夜: 24 };
const DEFAULT_HOUR = 8;

/**
 * 日付の書き方。上から順に試す。read は、次のどれかを返す。
 *   repeat: 繰り返し / day: 日の番号 / matches: 次に当てはまる日を探す条件
 * @type {Array<{ pattern: string, read: function(string[], number): Object }>}
 */
const DATE_FORMATS = [
  { pattern: '毎(日|朝|晩)', read: ([, word]) => ({ repeat: { type: 'daily' }, period: word === '日' ? '' : word }) },
  { pattern: '毎?平日', read: () => ({ repeat: { type: 'weekday' } }) },
  {
    pattern: '毎週([日月火水木金土](?:[・、]?[日月火水木金土])*)(?:曜日?)?',
    read: ([, days]) => ({ repeat: { type: 'weekly', days: [...days].map(day => WEEKDAYS.indexOf(day)).filter(day => day >= 0) } }),
  },
  { pattern: '毎月(?:(\\d{1,2})日|末日?)', read: ([, date]) => ({ repeat: { type: 'monthly', date: date ? Number(date) : 31 } }) },
  { pattern: '(今日|本日)', read: (_, today) => ({ day: today, isToday: true }) },
  { pattern: '今[夜晩]', read: (_, today) => ({ day: today, period: '夜' }) },
  { pattern: '(?:明後日|あさって)', read: (_, today) => ({ day: today + 2 }) },
  { pattern: '(?:明日|あした|あす)', read: (_, today) => ({ day: today + 1 }) },
  { pattern: '(\\d{1,3})日後', read: ([, count], today) => ({ day: today + Number(count) }) },
  { pattern: '(\\d{1,2})週間後', read: ([, count], today) => ({ day: today + Number(count) * 7 }) },
  {
    pattern: '(\\d{1,2})[/月](\\d{1,2})日?',
    read: ([, month, date]) => ({ matches: day => day.month === Number(month) && day.date === Number(date) }),
  },
  {
    // 週は月曜日から始まるものとして数える
    pattern: '(今週|来週|再来週)の?([日月火水木金土])曜日?',
    read: ([, week, weekday], today) => {
      const fromMonday = weekdayIndex => (weekdayIndex + 6) % 7;
      const monday = today - fromMonday(toJstDay(today).weekday);
      return { day: monday + ['今週', '来週', '再来週'].indexOf(week) * 7 + fromMonday(WEEKDAYS.indexOf(weekday)) };
    },
  },
  { pattern: '([日月火水木金土])曜日?', read: ([, weekday]) => ({ matches: day => day.weekday === WEEKDAYS.indexOf(weekday) }) },
  { pattern: '(\\d{1,2})日(?![分間目])', read: ([, date]) => ({ matches: day => day.date === Number(date) }) },
];

const PERIOD_PATTERN = '(午前|午後|朝|昼|夕方|夜|晩|深夜)';
const CLOCK_PATTERN = '(?:(\\d{1,2})[時じ](?!間)(?:(\\d{1,2})分|(半))?|(\\d{1,2}):(\\d{2})|(正午))';

/**
 * @param {string} text 送られた文
 * @param {number} now 今の時刻（ミリ秒）
 * @return {{ at: number, repeat: Object|null, content: string, everyone: boolean }|{ error: string }}
 *   error は、unknown（日時がない）・noTime（時刻が要る）・past（過ぎている）・noContent（内容がない）のどれか
 */
function parseReminder(text, now) {
  const trimmed = text.trim();
  const toEveryone = trimmed.match(new RegExp(`^${EVERYONE_PATTERN}[\\s、]*`));
  if (toEveryone) {
    const parsed = parseWhenAndContent(trimmed.slice(toEveryone[0].length), now);
    if (parsed.error !== 'unknown') return parsed.error ? parsed : { ...parsed, everyone: true };
  }
  return parseWhenAndContent(trimmed, now);
}

function parseWhenAndContent(text, now) {
  // 文字の位置がずれないよう、1文字を1文字に置き換える
  const plain = text
    .replace(/[０-９]/g, digit => String.fromCharCode(digit.charCodeAt(0) - 0xFEE0))
    .replace(/：/g, ':')
    .replace(/／/g, '/')
    .replace(/\s/g, ' ');

  const front = readWhen(plain, now);
  const readFront = () => {
    if (front.error) return { error: front.error };
    const rest = text.slice(front.length).replace(/^[\s、]+/, '').trim();
    const content = rest.replace(new RegExp(`^${EVERYONE_PATTERN}[\\s、]+`), '');
    if (!content) return { error: 'noContent' };
    return { at: front.at, repeat: front.repeat, content, everyone: content !== rest };
  };
  // 「3時のおやつを買う 明日15時」の「3時の」は、内容の一部かもしれないので後に回す
  if (front && !front.isUnsure) return readFront();

  // 「牛乳を買う 明日18時」のように、日時が後ろにある文
  for (const { index } of plain.matchAll(/ +/g)) {
    const tail = plain.slice(index).trim();
    const when = readWhen(tail, now);
    if (when && when.length === tail.length) {
      if (when.error) return { error: when.error };
      return { at: when.at, repeat: when.repeat, content: text.slice(0, index).trim(), everyone: false };
    }
  }
  return front ? readFront() : { error: 'unknown' };
}

/**
 * 文の先頭にある日時を読む。
 * @return {{ length: number, at: number, repeat: Object|null, isUnsure: boolean }|{ length: number, error: string }|null} 日時で始まらなければ null
 */
function readWhen(text, now) {
  let position = 0;
  const take = pattern => {
    const match = new RegExp(pattern, 'y');
    match.lastIndex = position;
    const found = match.exec(text);
    if (found) position = match.lastIndex;
    return found;
  };
  let date = null;
  const finish = result => {
    const particle = take('(?:までに|に|から|の)')?.[0];
    return { length: position, isUnsure: particle === 'の' && !date, ...result };
  };

  const later = take('(?:(\\d{1,3})分|(\\d{1,2})時間(半)?)後');
  if (later) {
    const [, minutes, hours, half] = later;
    const wait = minutes ? Number(minutes) : Number(hours) * 60 + (half ? 30 : 0);
    // 頼んだ長さより早く知らせないよう、分の途中は切り上げる
    return finish({ at: Math.ceil(now / MINUTE_MS) * MINUTE_MS + wait * MINUTE_MS, repeat: null });
  }

  const today = toDayNumber(now);
  for (const { pattern, read } of DATE_FORMATS) {
    const found = take(pattern);
    if (found) {
      date = read(found, today);
      take('[(（][日月火水木金土][)）]');
      break;
    }
  }
  const dateEnd = position;

  take('[ 、]*の?[ 、]*');
  const period = take(PERIOD_PATTERN)?.[1];
  const periodEnd = position;
  take('[ の]*');
  const clock = take(CLOCK_PATTERN);

  let minutes;
  if (clock) {
    minutes = readClock(clock, period || date?.period);
    if (minutes === null) return null;
  } else {
    if (!date) return null;
    // 「明日の朝食」の「朝」のように、言葉の途中なら時間帯と読まない
    const isWordEnd = () => /^(?:$|[ 、]|までに|に)/.test(text.slice(position));
    position = periodEnd;
    const usesPeriod = Boolean(period) && isWordEnd();
    if (!usesPeriod) position = dateEnd;
    // 「明日葉」のように、言葉の途中なら日付と読まない。繰り返しの言葉は、続けて書いても読む
    if (!isWordEnd() && !date.repeat) return null;
    const usedPeriod = usesPeriod ? period : date.period;
    if (date.isToday && !usedPeriod) return finish({ error: 'noTime' });
    minutes = (DEFAULT_HOURS[usedPeriod] ?? DEFAULT_HOUR) * 60;
  }

  if (date?.repeat) {
    const repeat = { ...date.repeat, minutes };
    const at = nextOccurrence(repeat, now);
    return at ? finish({ at, repeat }) : null;
  }
  if (date?.day !== undefined) {
    const at = toTime(date.day, minutes);
    return finish(at > now ? { at, repeat: null } : { error: 'past' });
  }
  const at = findNext(date ? date.matches : () => true, minutes, now);
  return at ? finish({ at, repeat: null }) : null;
}

/** @return {number|null} 0時からの分。時刻としておかしければ null */
function readClock([, hourText, minuteText, half, colonHour, colonMinute, noon], period) {
  if (noon) return 12 * 60;
  let hour = Number(hourText ?? colonHour);
  const minute = half ? 30 : Number(minuteText ?? colonMinute ?? 0);
  if (hour > 24 || minute > 59) return null;

  const isNight = ['夜', '晩', '深夜'].includes(period);
  if (isNight && (hour <= 4 || hour === 12)) hour = hour === 12 ? 24 : hour + 24; // 夜12時や夜1時は、次の日
  else if ((isNight || ['午後', '夕方'].includes(period)) && hour < 12) hour += 12;
  else if (period === '昼' && hour <= 4) hour += 12;
  else if (period === '午前' && hour === 12) hour = 0;
  return hour * 60 + minute;
}

// ---- 繰り返し ----

/** @return {number|null} 次に知らせる時刻 */
function nextOccurrence(repeat, after) {
  const matches = {
    daily: () => true,
    weekday: ({ weekday }) => weekday >= 1 && weekday <= 5,
    weekly: ({ weekday }) => repeat.days.includes(weekday),
    // その日がない月は、最後の日にする
    monthly: ({ date, lastDate }) => repeat.date >= 1 && repeat.date <= 31 && date === Math.min(repeat.date, lastDate),
  }[repeat.type];
  return findNext(matches, repeat.minutes, after);
}

function describeRepeat({ type, days, date, minutes }) {
  const name = {
    daily: () => '毎日',
    weekday: () => '平日',
    weekly: () => `毎週${days.map(day => WEEKDAYS[day]).join('・')}曜`,
    monthly: () => (date === 31 ? '毎月末日' : `毎月${date}日`),
  }[type]();
  return `${name} ${formatMinutes(minutes)}`;
}

// ---- 日付の計算（日本時間） ----

/** 1970年1月1日から数えた、日本での日の番号 */
function toDayNumber(time) {
  return Math.floor((time + JST_OFFSET_MS) / DAY_MS);
}

function toTime(dayNumber, minutes) {
  return dayNumber * DAY_MS - JST_OFFSET_MS + minutes * MINUTE_MS;
}

function toJstDay(dayNumber) {
  const day = new Date(dayNumber * DAY_MS);
  return {
    month: day.getUTCMonth() + 1,
    date: day.getUTCDate(),
    weekday: day.getUTCDay(),
    lastDate: new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate(),
  };
}

/** 条件に合う日のうち、after より後で一番近い時刻を探す。1年以内になければ null */
function findNext(matches, minutes, after) {
  const today = toDayNumber(after);
  // 「夜1時」は前の日の分になるので、昨日から調べる
  for (let day = today - 1; day <= today + 366; day++) {
    const at = toTime(day, minutes);
    if (at > after && matches(toJstDay(day))) return at;
  }
  return null;
}

/** @return {string} 例: 12/21（月）18:00 */
function formatReminderTime(time) {
  const { month, date, weekday } = toJstDay(toDayNumber(time));
  const minutes = Math.round((time - toTime(toDayNumber(time), 0)) / MINUTE_MS);
  return `${month}/${date}（${WEEKDAYS[weekday]}）${formatMinutes(minutes)}`;
}

function formatMinutes(minutes) {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}
