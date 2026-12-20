'use strict';

// *.js を Node.js で動かすための、メモリ上の簡易GAS環境
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const ROOT = path.join(__dirname, '..');

// GASのスクリプトプロパティに入れられるのは、1つ9KBまで
const setProperty = (properties, key, value) => {
  if (Buffer.byteLength(String(value)) > 9 * 1024) throw new Error(`プロパティの値が大きすぎます: ${key}`);
  properties[key] = String(value);
};

const response = (status, body = {}) => ({
  getResponseCode: () => status,
  getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/**
 * @param {Object<string, string>} properties スクリプトプロパティの初期値
 * @param {function(string, Object): Object} fetch 外部への通信の代わり
 * @param {function(string, Object): Object=} listEvents Calendar.Events.list の代わり
 */
function createGas(properties, fetch, listEvents) {
  const triggers = [];
  const gas = vm.createContext({
    Logger: { log() {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Session: { getScriptTimeZone: () => 'Asia/Tokyo' },
    Calendar: { Events: { list: listEvents } },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: text => ({ setMimeType: () => text }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ ...properties }),
        getProperty: key => properties[key] ?? null,
        setProperty: (key, value) => setProperty(properties, key, value),
        setProperties: values => Object.entries(values).forEach(([key, value]) => setProperty(properties, key, value)),
        deleteProperty: key => { delete properties[key]; },
      }),
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: trigger => triggers.splice(triggers.indexOf(trigger), 1),
      newTrigger(handler) {
        const trigger = { getHandlerFunction: () => handler };
        const builder = new Proxy({}, {
          get: (_, method) => value => {
            if (method === 'create') return triggers.push(trigger);
            trigger[method] = value;
            return builder;
          },
        });
        return builder;
      },
    },
    UrlFetchApp: { fetch: (url, options = {}) => fetch(url, options) },
    Utilities: {
      getUuid: randomUUID,
      sleep() {},
      formatDate: (date, _zone, format) => {
        const jst = new Date(date.getTime() + 9 * 3600000).toISOString();
        const [day, time] = [jst.slice(0, 10), jst.slice(11, 19)];
        return {
          'yyyy-MM-dd': day,
          'HH:mm': time.slice(0, 5),
          H: String(Number(time.slice(0, 2))),
          'yyyy/MM/dd': day.replaceAll('-', '/'),
          'yyyy/MM/dd HH:mm': `${day.replaceAll('-', '/')} ${time.slice(0, 5)}`,
          'yyyy/MM/dd HH:mm:ss': `${day.replaceAll('-', '/')} ${time}`,
        }[format];
      },
    },
  });
  // GASと同じく、すべてのファイルを1つの場所に読み込む
  fs.readdirSync(ROOT).filter(file => file.endsWith('.js')).sort().forEach(file => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), gas, { filename: file });
  });
  return { gas, triggers };
}

module.exports = { createGas, response };
