// ============================================================
// 毎朝のお知らせの項目: 今日の特売
// 買い物リスト（pantry）に、今日買える定番商品の特売を聞く
// ============================================================

const PANTRY_URL_KEY = 'PANTRY_URL';

/**
 * @param {string} today YYYY-MM-DD
 * @return {{ category: string, title: string, lines: string[], link: Object|undefined }|null}
 */
function todaysDealsItem(today) {
  const { masterItems, liffId } = fetchPantryState();
  const names = masterItems
    .filter(({ deal }) => deal && deal.from <= today && today <= deal.to)
    .map(({ name }) => name);
  if (names.length === 0) return null;

  return {
    category: 'shopping',
    title: '今日の特売',
    lines: names,
    link: liffId ? { label: '買い物リストを開く', uri: `https://liff.line.me/${liffId}` } : undefined,
  };
}

/** 買い物リストの今の状態を読み込む */
function fetchPantryState() {
  const url = (PropertiesService.getScriptProperties().getProperty(PANTRY_URL_KEY) || '').trim();
  if (!url) {
    throw new Error(`Script Property '${PANTRY_URL_KEY}' が設定されていません`);
  }

  return withRetry(() => {
    const response = UrlFetchApp.fetch(`${url}?api=state`, { muteHttpExceptions: true });
    try {
      // GASは、失敗しても200でHTMLを返すことがある
      const body = JSON.parse(response.getContentText());
      if (body.ok && Array.isArray(body.data.masterItems)) return body.data;
    } catch (error) {
      // 下でまとめて知らせる
    }
    throw new Error(`買い物リスト（pantry）から特売を読めません（${response.getResponseCode()}）`);
  });
}
