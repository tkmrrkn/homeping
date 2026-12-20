// ============================================================
// 毎朝のお知らせ
// 各項目に「今日知らせることはあるか」を聞き、あるものだけを1通にまとめて送る
// ============================================================

const MORNING_CONFIG = {
  timeZone: 'Asia/Tokyo',
  hour: 7,
  statePropertyKey: 'MORNING_NOTIFY_STATE',
};

/**
 * 毎朝知らせる項目。この順に並ぶ。増やすときは、次の形の関数を作ってここに加える。
 *   (today: 'YYYY-MM-DD') => { category, title, lines: string[], link?: { label, uri } }
 * category は、Card.js の CARD_CATEGORIES から選ぶ。今日知らせることがなければ null を返す。
 * 1回の読み込みで複数の項目が決まるときは、配列にして返してもよい。
 */
function morningItems() {
  return [todaysEventsItem, shoppingItems];
}

/**
 * 設定を確かめてから、毎朝の自動実行を登録する。GASエディタから最初に1回だけ実行する。LINEには何も送らない。
 */
function setupMorningTrigger() {
  const users = getRegisteredUserIds();
  if (users.length === 0) {
    throw new Error('送り先がありません。LINEの公式アカウントを友だち追加してください。');
  }
  const { sections, errors } = collectMorningSections(morningToday());
  if (errors.length > 0) throw new Error(errors.join(' / '));
  const quota = callLine('get', '/quota');
  const usage = callLine('get', '/quota/consumption');

  ScriptApp.getProjectTriggers()
    .filter(trigger => trigger.getHandlerFunction() === 'notifyMorning')
    .forEach(trigger => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger('notifyMorning')
    .timeBased()
    .everyDays(1)
    .atHour(MORNING_CONFIG.hour)
    .inTimezone(MORNING_CONFIG.timeZone)
    .create();

  Logger.log(`今日知らせる内容: ${summarizeSections(sections) || 'なし'}`);
  Logger.log(`送り先: ${users.length}人`);
  Logger.log(`LINEの今月の送信数: ${usage.totalUsage}通 / 上限: ${quota.type === 'limited' ? `${quota.value}通` : 'なし'}`);
  Logger.log(`毎朝${MORNING_CONFIG.hour}時台のお知らせを登録しました。`);
}

/** 今日知らせることがあれば送る（毎朝の自動実行） */
function notifyMorning() {
  // 夜中に届かないよう、朝だけ送る。自動実行は少し遅れることがあるため、次の1時間まで認める
  const hour = Number(Utilities.formatDate(morningNow(), MORNING_CONFIG.timeZone, 'H'));
  if (hour < MORNING_CONFIG.hour || hour > MORNING_CONFIG.hour + 1) return;

  const users = getRegisteredUserIds();
  if (users.length === 0) return;

  const today = morningToday();
  const retryKey = beginMorningNotification(today);
  if (!retryKey) return; // 今日はもう送った

  const { sections, errors } = collectMorningSections(today);
  if (sections.length > 0) {
    withRetry(() => {
      try {
        callLine('post', '/multicast', { to: users, messages: [buildMorningMessage(sections)] }, { retryKey });
      } catch (error) {
        if (error.status !== 409) throw error; // 409は、前の送信が届いていた印
      }
    });
    saveMorningState({ day: today, retryKey, sent: true });
  }
  // 送れる分を送ってから、失敗をGASの通知メールで知らせる
  if (errors.length > 0) throw new Error(errors.join(' / '));
}

/**
 * 見た目の確認用。今日の内容（なければ見本）を、開発用のチャネルの友だちにだけ今すぐ送る。GASエディタから実行する。
 */
function testMorningNotification() {
  const { sections, errors } = collectMorningSections(morningToday());
  if (errors.length > 0) throw new Error(errors.join(' / '));
  if (sections.length === 0) {
    sections.push({ category: 'shopping', title: '今日の特売（見本）', lines: ['牛乳', '卵'] });
  }
  sendToDevChannel([buildMorningMessage(sections)]);
}

/** 現在日時。テストで差し替えられるよう関数にしている */
function morningNow() {
  return new Date();
}

/** @return {string} 日本での今日（YYYY-MM-DD） */
function morningToday() {
  return Utilities.formatDate(morningNow(), MORNING_CONFIG.timeZone, 'yyyy-MM-dd');
}

/**
 * 今日の送信に使うキーを決める。同じキーの送信をLINEは1回しか受け付けないので、送り直しても二重に届かない。
 * @param {string} today
 * @return {string|null} もう送っていれば null
 */
function beginMorningNotification(today) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const saved = PropertiesService.getScriptProperties().getProperty(MORNING_CONFIG.statePropertyKey);
    let state = saved ? JSON.parse(saved) : {};
    if (state.day !== today) {
      state = { day: today, retryKey: Utilities.getUuid(), sent: false };
      saveMorningState(state);
    }
    return state.sent ? null : state.retryKey;
  } finally {
    lock.releaseLock();
  }
}

function saveMorningState(state) {
  PropertiesService.getScriptProperties().setProperty(MORNING_CONFIG.statePropertyKey, JSON.stringify(state));
}

/** 各項目の内容を集める。1つが失敗しても、残りの項目は集める */
function collectMorningSections(today) {
  const sections = [];
  const errors = [];
  morningItems().forEach(item => {
    try {
      sections.push(...[item(today)].flat().filter(Boolean));
    } catch (error) {
      errors.push(error.message);
    }
  });
  return { sections, errors };
}

/** 項目を1つのカードにまとめる */
function buildMorningMessage(sections) {
  return buildCard({
    altText: summarizeSections(sections),
    sections,
    // 同じ行き先のボタンは1つにする
    links: sections
      .map(({ link }) => link)
      .filter((link, i, all) => link && all.findIndex(other => other?.uri === link.uri) === i),
  });
}

function summarizeSections(sections) {
  return sections.map(({ title, lines }) => `${title}: ${lines.join('、')}`).join(' / ');
}
