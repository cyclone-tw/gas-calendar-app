// 用真的 gas/Code.gs 搭配假的 Spreadsheet 與 Calendar，檢查「同步只處理學期區間內活動」。
// 執行：TZ=Asia/Taipei node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'gas', 'Code.gs'), 'utf8');

function sync({ start, end, rows }) {
  const calls = [];
  const events = new Map();
  const settings = [['key', 'value'], ['semesterStart', start], ['semesterEnd', end]];
  const header = ['start', 'end', 'title', 'notes', 'id', 'by', 'at', 'deleted', 'calId', 'startTime', 'endTime'];
  const table = [header, ...rows.map((r) => r.slice())];
  const sheetOf = (data) => ({
    getDataRange: () => ({ getValues: () => data.map((r) => r.slice()) }),
    getRange: (r, c) => ({ setValue: (v) => { data[r - 1][c - 1] = v; } }),
  });
  const makeEvent = (id, title) => ({
    getId: () => id,
    getTitle: () => title,
    getDescription: () => '',
    getStartTime: () => new Date('2000-01-01T00:00:00'),
    getEndTime: () => new Date('2000-01-02T00:00:00'),
    isAllDayEvent: () => true,
    setTitle: () => calls.push('setTitle ' + id),
    setDescription: () => {},
    setAllDayDate: () => calls.push('setAllDayDate ' + id),
    setAllDayDates: () => calls.push('setAllDayDates ' + id),
    setTime: () => calls.push('setTime ' + id),
    deleteEvent: () => calls.push('deleteEvent ' + id),
  });
  for (const r of rows) if (r[8]) events.set(r[8], makeEvent(r[8], r[2]));

  const ctx = {
    console,
    SpreadsheetApp: {
      openById: () => ({ getSheetByName: (n) => (n === '系統設定' ? sheetOf(settings) : sheetOf(table)) }),
    },
    CalendarApp: {
      getCalendarById: () => {
        calls.push('getCalendarById');
        return {
          getEventById: (id) => events.get(id) || null,
          createEvent: (t) => { calls.push('createEvent ' + t); return makeEvent('new', t); },
          createAllDayEvent: (t) => { calls.push('createAllDayEvent ' + t); return makeEvent('new', t); },
        };
      },
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (s) => ({ setMimeType: () => JSON.parse(s) }),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { out: ctx.handleSyncToCalendar({ email: 'admin@example.com' }, 'admin'), calls };
}

const row = (s, e, title, deleted, calId) => [s, e, title, '', 'id-' + title, '', '', deleted, calId, '', ''];
const SEMESTER = { start: '2026-08-23', end: '2027-01-20' };

test('學期開始日晚於結束日：回錯誤，不碰 Calendar', () => {
  const { out, calls } = sync({
    start: '2027-02-15', end: '2027-01-20',
    rows: [row('2027-02-20', '2027-02-20', '新學期活動', false, '')],
  });
  assert.equal(out.success, false);
  assert.match(out.error, /晚於結束日/);
  assert.deepEqual(calls, []);
});

test('學期日期無法辨識：回錯誤，不碰 Calendar', () => {
  const { out, calls } = sync({
    start: 'abc', end: '2027-01-20',
    rows: [row('2026-09-01', '2026-09-01', '區間內活動', false, '')],
  });
  assert.equal(out.success, false);
  assert.match(out.error, /無法辨識/);
  assert.deepEqual(calls, []);
});

test('學期日期沒填：回錯誤，不碰 Calendar', () => {
  const { out, calls } = sync({ start: '', end: '2027-01-20', rows: [] });
  assert.equal(out.success, false);
  assert.match(out.error, /填寫學期開始與結束日期/);
  assert.deepEqual(calls, []);
});

test('區間內新增，含開學日與最後一天；區間外略過', () => {
  const { out, calls } = sync({
    ...SEMESTER,
    rows: [
      row('2026-08-23', '2026-08-23', '開學日', false, ''),
      row('2027-01-20', '2027-01-20', '最後一天', false, ''),
      row('2025-10-01', '2025-10-01', '舊學期', false, ''),
    ],
  });
  assert.equal(out.success, true);
  assert.equal(out.data.created, 2);
  assert.equal(out.data.outOfRange, 1);
  assert.ok(calls.includes('createAllDayEvent 開學日'));
  assert.ok(calls.includes('createAllDayEvent 最後一天'));
  assert.ok(!calls.some((c) => c.includes('舊學期')));
});

test('區間內軟刪除會刪 Calendar；區間外軟刪除不刪', () => {
  const { out, calls } = sync({
    ...SEMESTER,
    rows: [
      row('2026-10-01', '2026-10-01', '本學期刪除', true, 'cal-in'),
      row('2025-12-02', '2025-12-02', '舊學期刪除', true, 'cal-old'),
    ],
  });
  assert.equal(out.success, true);
  assert.ok(calls.includes('deleteEvent cal-in'));
  assert.ok(!calls.includes('deleteEvent cal-old'));
  assert.equal(out.data.outOfRange, 1);
});
