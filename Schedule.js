// ============================================================
// 毎朝のお知らせの項目: 今日の予定
// ============================================================

/**
 * @param {string} today YYYY-MM-DD
 * @return {{ category: string, title: string, lines: string[] }|null}
 */
function todaysEventsItem(today) {
  const dayStart = new Date(`${today}T00:00:00+09:00`);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const tomorrow = Utilities.formatDate(dayEnd, MORNING_CONFIG.timeZone, 'yyyy-MM-dd');

  const { items } = Calendar.Events.list(CONFIG.calendarId, {
    timeMin: `${today}T00:00:00+09:00`,
    timeMax: `${tomorrow}T00:00:00+09:00`,
    singleEvents: true, // 繰り返しの予定を、1回ずつに分けて受け取る
    orderBy: 'startTime',
  });
  const lines = (items || [])
    .filter(event => !(event.attendees || []).some(({ self, responseStatus }) => self && responseStatus === 'declined'))
    // カレンダーのタイムゾーンが日本でないと、終日の予定は前後の日の分も返る
    .filter(({ start, end }) => !start.date || (start.date <= today && today < end.date))
    .map(event => `${eventTimeLabel(event, dayStart, dayEnd)}　${eventName(event)}`);

  return lines.length > 0 ? { category: 'calendar', title: '今日の予定', lines } : null;
}

/** 今日のいつの予定か。前の日から続く予定は、終わる時刻を出す */
function eventTimeLabel({ start, end }, dayStart, dayEnd) {
  if (start.date) return '終日';
  const format = date => Utilities.formatDate(date, MORNING_CONFIG.timeZone, 'HH:mm');
  const startsAt = new Date(start.dateTime);
  const endsAt = new Date(end.dateTime);
  if (startsAt >= dayStart) return format(startsAt);
  return endsAt < dayEnd ? `〜${format(endsAt)}` : '終日';
}
