/* Flow hub: the parts that need no browser. node tests/hub.test.js  (all people here are made up) */
'use strict';
const assert = require('assert');
const Hub = require('../js/hub.js');

const ok = (name, fn) => { fn(); console.log('ok  ' + name); };

ok('every function is listed once, with a view the page knows', () => {
  const keys = [];
  Hub.CATEGORIES.forEach((c) => c.fns.forEach((f) => { keys.push(`${c.id}/${f.id}`); assert.ok(['claim', 'leave', 'cards', 'quotes', 'projects', 'appts', 'todo'].includes(f.view), f.id); assert.ok(f.name && f.desc && f.icon); }));
  assert.strictEqual(new Set(keys).size, keys.length);
  // Home's Coming up: after today only, soonest first, the day and time in front, empty parts left out, five at most
  const t0 = Date.parse('2026-12-15T09:00:00'), hr = 36e5;
  const up = Hub.comingUp([{ when: t0 + 49 * hr, text: 'C', sub: ['', 'from Pat'] }, { when: t0 + 2 * hr, text: 'today' }, { when: t0 + 25 * hr, text: 'B', sub: ['Our office'], go: 'pm/appointments' }], t0);
  assert.deepStrictEqual(up.map((x) => [x.text, x.sub]), [['B', ['Tomorrow 10:00 AM', 'Our office']], ['C', ['Thu 17 Dec 10:00 AM', 'from Pat']]]);
  assert.strictEqual(up[0].go, 'pm/appointments');
  assert.strictEqual(Hub.comingUp(Array.from({ length: 9 }, (_, i) => ({ when: t0 + (30 + i) * hr, text: String(i) })), t0).length, 5);
  assert.deepStrictEqual(Hub.comingUp([], t0), []);
  ['sales/cards', 'sales/quotation', 'hr/leave', 'hr/claim', 'pm/projects', 'pm/appointments', 'pm/todo'].forEach((k) => assert.ok(keys.includes(k), k + ' is in the hub'));
});

ok('a freelancer has only Project management', () => {
  assert.deepStrictEqual(Hub.catsFor({ free: true }).map((c) => c.id), ['pm']);
  assert.deepStrictEqual(Hub.catsFor({ free: true })[0].fns.map((f) => f.id), ['todo', 'projects', 'appointments']);
  assert.strictEqual(Hub.catsFor({ email: 'a@b.c' }).length, 3); assert.strictEqual(Hub.catsFor(null).length, 3);
});

ok('the address opens the right page, and nonsense opens nothing', () => {
  assert.deepStrictEqual(Hub.parseRoute('#/me/profile'), { key: 'me', view: 'profile' });
  assert.strictEqual(Hub.parseRoute('#/home').view, 'home');
  assert.strictEqual(Hub.parseRoute('#/apps').view, 'apps');
  assert.strictEqual(Hub.parseRoute('#/me').view, 'me');
  const r = Hub.parseRoute('#/sales/cards');
  assert.strictEqual(r.view, 'cards'); assert.strictEqual(r.cat.id, 'sales'); assert.strictEqual(r.fn.name, 'Clients');
  assert.strictEqual(Hub.parseRoute('#/hr/leave').view, 'leave');
  assert.strictEqual(Hub.parseRoute('#/hr/claim/').view, 'claim');
  ['', '#', '#/', '#/sales', '#/nope', '#/hr/cards', '#leave', null, undefined].forEach((x) => assert.strictEqual(Hub.parseRoute(x), null, String(x)));
  assert.strictEqual(Hub.hashFor('hr/claim'), '#/hr/claim');
});

ok('the greeting follows the hour and the name is optional', () => {
  const at = (h) => new Date(2026, 11, 8, h, 30);
  assert.strictEqual(Hub.greeting(at(8), 'Alex'), 'Good morning, Alex');
  assert.strictEqual(Hub.greeting(at(12), ''), 'Good afternoon');
  assert.strictEqual(Hub.greeting(at(19)), 'Good evening');
  assert.strictEqual(Hub.firstName({ name: ' Alex  Tan ' }), 'Alex');
  assert.strictEqual(Hub.firstName({ name: '' }), '');
  assert.strictEqual(Hub.firstName(null), '');
});

ok('Today lists the claim, an unfinished claim, and up to three meetings', () => {
  const due = (daysLeft, open = true) => ({ month: '2026-11', label: 'November', due: '15 December', daysLeft, open });
  const t = Hub.todayItems({ due: due(7), claimed: false, meetings: [] });
  assert.deepStrictEqual(t, [{ icon: 'claim', text: 'November claim', sub: ['Due 15 December', '7 days left'], go: 'hr/claim', tone: '' }]);
  assert.deepStrictEqual(Hub.todayItems({ due: due(1), meetings: [] })[0].sub, ['Due 15 December', '1 day left']);
  assert.strictEqual(Hub.todayItems({ due: due(1), meetings: [] })[0].tone, 'warn');
  assert.deepStrictEqual(Hub.todayItems({ due: due(0), meetings: [] })[0].sub, ['Last day today']);
  assert.deepStrictEqual(Hub.todayItems({ due: due(7), claimed: true, meetings: [] }), [], 'already sent');
  assert.deepStrictEqual(Hub.todayItems({ due: due(-3, false), meetings: [] }), [], 'claims are closed');
  assert.deepStrictEqual(Hub.todayItems({}), []);
  const d = Hub.todayItems({ due: due(7), draft: { savedAt: 1 }, meetings: [] });
  assert.strictEqual(d.length, 1); assert.strictEqual(d[0].text, 'Continue your unfinished claim');
  const m = Hub.todayItems({ meetings: [1, 2, 3, 4].map((n) => ({ name: n === 2 ? '' : 'Mei Ling ' + n, label: 'Today 3:00 PM' })) });
  assert.strictEqual(m.length, 3); assert.strictEqual(m[0].text, 'Meet Mei Ling 1'); assert.deepStrictEqual(m[0].sub, ['Today 3:00 PM']); assert.strictEqual(m[1].text, 'Meet a contact'); assert.strictEqual(m[0].go, 'sales/cards');
});
console.log('hub tests passed');
