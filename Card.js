// ============================================================
// LINEに送るカード
// どのお知らせも同じ見た目になるよう、カードは必ずここで組み立てる
// 文字の大きさ・色・余白は LINE Design System に合わせる（https://designsystem.line.me/LDSM）
// ============================================================

const CARD_STYLE = {
  text: '#111111',
  subText: '#616161',
  line: '#DFDFDF',
  green: '#06C755',
  margin: '16px',
};

/** お知らせの種類。色だけでは見分けにくい人もいるため、必ず名前と一緒に出す。色は LINE の色の一覧から選ぶ */
const CARD_CATEGORIES = {
  shopping: { name: '買い物', color: '#06C755' },
  calendar: { name: 'カレンダー', color: '#4270ED' },
  reminder: { name: 'リマインド', color: '#464F69' },
};

/**
 * @param {Object} card
 * @param {string} card.altText 通知とトークの一覧に出る文
 * @param {Array<{ category: string, title: string, lines: string[], rows?: Array<[string, string]>, button?: Object }>} card.sections
 *   category は CARD_CATEGORIES のどれか、lines は主な内容、rows は［見出し, 値］の補足、button はその項目だけのボタン
 * @param {Array<{ label: string, uri?: string, data?: string }>=} card.links uri はページを開き、data は homeping に返す
 * @return {Object} Flex Message
 */
function buildCard({ altText, sections, links = [] }) {
  const { margin } = CARD_STYLE;
  const bubble = {
    type: 'bubble',
    body: {
      type: 'box',
      layout: 'vertical',
      paddingAll: margin,
      spacing: margin,
      contents: sections.flatMap((section, i) => [
        ...(i > 0 ? [{ type: 'separator', color: CARD_STYLE.line }] : []),
        // 同じ種類が続くときは、最初だけに出す
        buildCardSection(section, section.category !== sections[i - 1]?.category),
      ]),
    },
  };
  if (links.length > 0) {
    bubble.footer = {
      type: 'box',
      layout: 'vertical',
      paddingAll: margin,
      paddingTop: 'none',
      spacing: '8px',
      // 緑のボタンは1つだけにする決まり
      contents: links.map((link, i) => ({
        type: 'button',
        ...(i === 0 && link.uri ? { style: 'primary', color: CARD_STYLE.green } : { style: 'secondary' }),
        action: buildCardAction(link),
      })),
    };
  }
  return { type: 'flex', altText: altText.slice(0, 1500), contents: bubble };
}

/** ページを開くボタンか、押したことを homeping に返すボタン。返すときは、押した言葉をトークに残す */
function buildCardAction({ label, uri, data }) {
  return uri ? { type: 'uri', label, uri } : { type: 'postback', label, data, displayText: label };
}

function buildCardSection({ category, title, lines, rows = [], button }, showsCategory) {
  const text = (value, size, color = CARD_STYLE.text) => ({ type: 'text', text: value, size, color, wrap: true });
  // 同じまとまりの中は、まとまりどうし（8px）より詰める
  const group = contents => ({ type: 'box', layout: 'vertical', spacing: '4px', contents });
  return {
    type: 'box',
    layout: 'vertical',
    spacing: '8px',
    contents: [
      ...(showsCategory ? [buildCategoryMark(category)] : []),
      { ...text(title, '19px'), weight: 'bold' },
      ...(lines.length > 0 ? [group(lines.map(line => text(line, '16px')))] : []),
      ...(rows.length > 0 ? [group(rows.map(([label, value]) => ({
        type: 'box',
        layout: 'baseline',
        contents: [
          { ...text(label, '14px', CARD_STYLE.subText), flex: 0 },
          { ...text(value, '14px'), flex: 1, margin: CARD_STYLE.margin },
        ],
      })))] : []),
      ...(button ? [{ type: 'button', style: 'secondary', height: 'sm', action: buildCardAction(button) }] : []),
    ],
  };
}

/** 色の丸と、種類の名前 */
function buildCategoryMark(category) {
  if (!CARD_CATEGORIES[category]) throw new Error(`お知らせの種類 '${category}' がありません`);
  const { name, color } = CARD_CATEGORIES[category];
  return {
    type: 'box',
    layout: 'horizontal',
    alignItems: 'center',
    spacing: '6px',
    contents: [
      { type: 'box', layout: 'vertical', width: '10px', height: '10px', cornerRadius: '5px', backgroundColor: color, contents: [] },
      { type: 'text', text: name, size: '13px', color: CARD_STYLE.subText, flex: 1 },
    ],
  };
}
