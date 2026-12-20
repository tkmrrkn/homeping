// ============================================================
// 設定
// ============================================================

const CONFIG = (() => {
  const properties = PropertiesService.getScriptProperties();

  function requireProperty(key) {
    const value = properties.getProperty(key);
    if (!value) {
      throw new Error(`Script Property '${key}' が設定されていません`);
    }
    return value;
  }

  return {
    calendarId: requireProperty('CALENDAR_ID'),
    lineChannelAccessToken: requireProperty('LINE_CHANNEL_ACCESS_TOKEN'),
    syncTokenPropertyKey: 'CALENDAR_SYNC_TOKEN',
  };
})();
