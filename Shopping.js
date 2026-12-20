// ============================================================
// 毎朝のお知らせの項目: 今日の特売と、そろそろ買い時
// どちらも買い物リスト（pantry）の状態から決めるので、聞くのは1回で済ませる
// ============================================================

const PANTRY_URL_KEY = 'PANTRY_URL';

/**
 * @param {string} today YYYY-MM-DD
 * @return {Array<{ category: string, title: string, lines: string[], link: Object|undefined }|null>}
 */
function shoppingItems(today) {
  const { masterItems, cart = [], liffId } = fetchPantryState();
  const link = liffId ? { label: '買い物リストを開く', uri: `https://liff.line.me/${liffId}` } : undefined;
  const buildItem = (title, items) => (
    items.length > 0 ? { category: 'shopping', title, lines: items.map(({ name }) => name), link } : null
  );
  const isInCart = ({ name }) => cart.some(item => item.name === name);

  return [
    buildItem('今日の特売', masterItems.filter(({ deal }) => deal && deal.from <= today && today <= deal.to)),
    buildItem('そろそろ買い時', masterItems.filter(item => becomesDueToday(item) && !isInCart(item))),
  ];
}

/**
 * 今日、買い時になったか。毎朝同じ商品が並ばないよう、なった日だけ true にする。
 * 決まりは pantry の isDueSoon と同じ（間隔の3分の1前、最短2日前）。変えるときは両方をそろえる。
 * 間隔は2回買うと決まるので、それまでは出ない。
 */
function becomesDueToday({ avgCycle, daysAgo }) {
  if (!avgCycle || !daysAgo) return false;
  return daysAgo === Math.max(1, avgCycle - Math.max(2, Math.round(avgCycle / 3)));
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
    throw new Error(`買い物リスト（pantry）を読めません（${response.getResponseCode()}）`);
  });
}
