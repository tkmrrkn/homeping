// ============================================================
// どのお知らせでも使う小さな道具
// ============================================================

const MAX_ATTEMPTS = 3;

/** 今の日時。テストで差し替えられるよう関数にしている */
function currentDate() {
  return new Date();
}

/** 記録を読んで書き換える間、ほかの実行を待たせる */
function withLock(action) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    return action();
  } finally {
    lock.releaseLock();
  }
}

/** 一時的な不具合なら、間を空けてやり直す。断られたとき（400番台）は、やり直しても変わらないのですぐ終える */
function withRetry(action) {
  for (let attempt = 1; ; attempt++) {
    try {
      return action();
    } catch (error) {
      const refused = error.status >= 400 && error.status < 500;
      if (refused || attempt >= MAX_ATTEMPTS) throw error;
      Utilities.sleep(attempt * 5000);
    }
  }
}
