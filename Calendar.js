// ============================================================
// 予定の変更のお知らせ
// Googleカレンダーの差分を調べ、追加・変更・削除をLINEで知らせる
// ============================================================

const EVENT_IDS_KEY_PREFIX = 'CALENDAR_EVENT_IDS_';
// 以前の保存先。1つの値に全部を入れていたため、予定が130件ほどで上限を超えていた
const OLD_EVENT_CACHE_KEY = 'CALENDAR_EVENT_CACHE';
// スクリプトプロパティの1つの値は9KBまで。余裕を残して分ける
const EVENT_IDS_MAX_LENGTH = 8000;

function initializeCalendarSync() {
  const scriptProperties = PropertiesService.getScriptProperties();
  const eventIds = new Set();
  let params = { showDeleted: true, maxResults: 2500 };

  do {
    const response = Calendar.Events.list(CONFIG.calendarId, params);

    (response.items || []).forEach(event => {
      eventIds.add(event.id);
    });

    if (response.nextSyncToken) {
      scriptProperties.setProperty(CONFIG.syncTokenPropertyKey, response.nextSyncToken);
    }

    params = response.nextPageToken
      ? { pageToken: response.nextPageToken, showDeleted: true, maxResults: 2500 }
      : null;
  } while (params);

  saveEventIds(eventIds);
  Logger.log('Calendar synchronization initialized.');
}

function checkCalendarUpdates() {
  const scriptProperties = PropertiesService.getScriptProperties();
  const syncToken = scriptProperties.getProperty(CONFIG.syncTokenPropertyKey);

  if (!syncToken) {
    throw new Error('initializeCalendarSync() を実行してください。');
  }

  const eventIds = loadEventIds();

  try {
    let params = { syncToken, showDeleted: true };

    do {
      const response = Calendar.Events.list(CONFIG.calendarId, params);

      (response.items || []).forEach(event => {
        if (event.status === 'cancelled') {
          // これまで把握していた予定だけを削除として通知する。
          // 繰り返し予定の1回分キャンセルや辞退した招待なども status:'cancelled' で
          // 流れてくるため、未把握のものを通知すると「削除していないのに削除通知」が頻発する。
          if (eventIds.has(event.id)) {
            sendLineMessage(buildDeletedEventMessage(event));
            eventIds.delete(event.id);
          }
          return;
        }

        const notificationType = eventIds.has(event.id) ? '予定変更' : '予定追加';
        sendLineMessage(buildEventMessage(event, notificationType));
        eventIds.add(event.id);
      });

      if (response.nextSyncToken) {
        scriptProperties.setProperty(CONFIG.syncTokenPropertyKey, response.nextSyncToken);
      }

      params = response.nextPageToken
        ? { pageToken: response.nextPageToken, showDeleted: true }
        : null;
    } while (params);

    saveEventIds(eventIds);

  } catch (error) {
    if (String(error).includes('410')) {
      scriptProperties.deleteProperty(CONFIG.syncTokenPropertyKey);
      throw new Error('SyncTokenが失効しました。initializeCalendarSync() を再実行してください。');
    }
    throw error;
  }
}

/** 見た目の確認用。追加・変更・削除の見本を、開発用のチャネルの友だちにだけ送る。GASエディタから実行する。 */
function testCalendarNotification() {
  const event = {
    id: 'sample',
    summary: '定例ミーティング（見本）',
    updated: new Date().toISOString(),
    location: '会議室',
    description: '資料を持っていく',
    htmlLink: 'https://calendar.google.com/',
    start: { dateTime: new Date().toISOString() },
    end: { dateTime: new Date(Date.now() + 3600000).toISOString() },
  };
  sendToDevChannel([
    buildEventMessage(event, '予定追加'),
    buildEventMessage(event, '予定変更'),
    buildDeletedEventMessage(event),
  ]);
}

// ---- 把握している予定の記録 ----

/** @return {Set<string>} これまでに把握した予定のID */
function loadEventIds() {
  const properties = PropertiesService.getScriptProperties();
  const ids = new Set();
  for (let i = 0; ; i++) {
    const chunk = properties.getProperty(EVENT_IDS_KEY_PREFIX + i);
    if (chunk === null) break;
    JSON.parse(chunk).forEach(id => ids.add(id));
  }
  // 以前の形の記録があれば引き継ぐ。次に保存したときに消える
  Object.keys(JSON.parse(properties.getProperty(OLD_EVENT_CACHE_KEY) || '{}')).forEach(id => ids.add(id));
  return ids;
}

/** 予定のIDを、1つの値の上限に収まるように分けて保存する */
function saveEventIds(ids) {
  const chunks = [[]];
  let length = 0;
  ids.forEach(id => {
    const added = JSON.stringify(id).length + 1;
    if (length + added > EVENT_IDS_MAX_LENGTH) {
      chunks.push([]);
      length = 0;
    }
    chunks[chunks.length - 1].push(id);
    length += added;
  });

  const properties = PropertiesService.getScriptProperties();
  chunks.forEach((chunk, i) => {
    const key = EVENT_IDS_KEY_PREFIX + i;
    const value = JSON.stringify(chunk);
    // 変更のない毎回の確認で、書き込みの回数を使わない
    if (properties.getProperty(key) !== value) properties.setProperty(key, value);
  });
  for (let i = chunks.length; properties.getProperty(EVENT_IDS_KEY_PREFIX + i) !== null; i++) {
    properties.deleteProperty(EVENT_IDS_KEY_PREFIX + i);
  }
  if (properties.getProperty(OLD_EVENT_CACHE_KEY) !== null) properties.deleteProperty(OLD_EVENT_CACHE_KEY);
}

// ---- 文面 ----

function buildEventMessage(event, title) {
  const isAllDay = event.start?.date && !event.start?.dateTime;
  const rows = isAllDay
    ? [['日程', formatAllDayRange(event.start.date, event.end.date)]]
    : [['開始', formatEventDateTime(event.start) || '-'], ['終了', formatEventDateTime(event.end) || '-']];
  if (event.location) rows.push(['場所', event.location]);
  if (event.description) rows.push(['説明', event.description.substring(0, 500)]);

  return buildCard({
    altText: `${title}: ${eventName(event)}`,
    sections: [{ category: 'calendar', title, lines: [eventName(event)], rows }],
    links: [{ label: '予定を開く', uri: event.htmlLink }],
  });
}

function buildDeletedEventMessage(event) {
  return buildCard({
    altText: `予定削除: ${eventName(event)}`,
    sections: [{ category: 'calendar', title: '予定削除', lines: [eventName(event)] }],
  });
}

function eventName(event) {
  return event.summary || '(タイトルなし)';
}

// ---- 日時の表示 ----

function formatEventDateTime(eventDate) {
  if (!eventDate) return '';
  const value = eventDate.dateTime || eventDate.date;
  if (!value) return '';
  return Utilities.formatDate(new Date(value), Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm');
}

function formatAllDayRange(start, end) {
  const startDate = new Date(start);
  const endDate = new Date(end);

  // Google仕様：endは「翌日（非包含）」なので1日戻す
  endDate.setDate(endDate.getDate() - 1);

  const format = d => Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy/MM/dd');
  const startStr = format(startDate);
  const endStr = format(endDate);

  return startStr === endStr ? `${startStr}（終日）` : `${startStr} 〜 ${endStr}`;
}
