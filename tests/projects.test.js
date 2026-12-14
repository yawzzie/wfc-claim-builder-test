/* node tests/projects.test.js - the Projects screen's counting and order (js/projects.js). The inbox side is in tests/sync.test.js. */
'use strict';
const assert = require('assert');
const P = require('../js/projects.js');

const now = Date.parse('2026-12-14T10:00:00'), H = 36e5;
const list = [
  { id: 'a', name: 'Done one', status: 'Done', meeting: now + 2 * H, updated: 9 },
  { id: 'b', name: 'Later meeting', status: 'In progress', meeting: now + 48 * H, updated: 1 },
  { id: 'c', name: 'Soon meeting', status: 'On hold', meeting: now + 3 * H, updated: 2 },
  { id: 'd', name: 'Just started', status: 'Planning', meeting: now - 0.5 * H, updated: 3 },        // began 30 minutes ago: still "next"
  { id: 'e', name: 'Met last week', status: 'In progress', meeting: now - 7 * 24 * H, updated: 8 },
  { id: 'f', name: 'No meeting', status: 'Planning', updated: 5 },
];

const s = P.summary(list, now);
assert.strictEqual(s.ongoing, 5, 'everything but Done is ongoing');
assert.deepStrictEqual(s.counts, { Planning: 2, 'In progress': 2, 'On hold': 1, Done: 1 });
assert.strictEqual(s.next.id, 'd', 'the soonest meeting still to come, a Done project never counts');
assert.strictEqual(P.summary([], now).next, null);
assert.strictEqual(P.summary([{ status: 'Done', meeting: now + H }], now).ongoing, 0);

assert.deepStrictEqual(P.order(list, now).map((p) => p.id), ['d', 'c', 'b', 'e', 'f', 'a'], 'meetings coming up first (soonest first), then last changed, Done last');

assert.strictEqual(P.meetingText({ status: 'Planning' }, now), 'No meeting set');
assert.match(P.meetingText(list[1], now), /^Next meeting Wed 16 Dec, 10:00 AM$/);
assert.match(P.meetingText(list[4], now), /^Last meeting /);
assert.match(P.meetingText(list[0], now), /^Last meeting /, 'a Done project has no next meeting');

// ---- Table: sort by a column, again to turn it round; empty values always last ----
const rows = [{ name: 'b', client: 'Zeta', status: 'Done', meeting: 5, updated: 1 }, { name: 'A', client: '', status: 'Planning', updated: 3, tasks: [{ done: false }, { done: true }] }, { name: 'c', client: 'alpha', status: 'On hold', meeting: 2, updated: 2 }];
const by = (k, d) => P.sortRows(rows, k, d).map((p) => p.name).join('');
assert.strictEqual(by('name', 1), 'Abc', 'names ignore capitals');
assert.strictEqual(by('name', -1), 'cbA');
assert.strictEqual(by('client', 1), 'cbA', 'no client goes last');
assert.strictEqual(by('client', -1), 'bcA', 'last both ways');
assert.strictEqual(by('meeting', 1), 'cbA'); assert.strictEqual(by('meeting', -1), 'bcA');
assert.strictEqual(by('status', 1), 'Acb', 'status in its own order, not A-Z');
assert.strictEqual(by('tasks', -1), 'Abc');
assert.strictEqual(by('updated', -1), 'Acb');

// ---- My tasks: open ones given to me, soonest due first, no due date last ----
const projs = [
  { id: 'p1', name: 'Beta', tasks: [{ id: 't1', title: 'later', who: 'me', due: '2026-12-30' }, { id: 't2', title: 'done', who: 'me', due: '2026-12-01', done: true }, { id: 't3', title: 'theirs', who: 'you', due: '2026-12-01' }] },
  { id: 'p2', name: 'Alpha', tasks: [{ id: 't4', title: 'whenever', who: 'me', due: '' }, { id: 't5', title: 'soon', who: 'me', due: '2026-12-15' }] },
  { id: 'p3', name: 'No tasks' },
];
assert.deepStrictEqual(P.myTasks(projs, 'me').map((x) => x.task.title + '@' + x.project.id), ['soon@p2', 'later@p1', 'whenever@p2']);

// ---- due dates in words ----
const today = Date.parse('2026-12-14T15:00:00');
assert.deepStrictEqual(P.dueText('2026-12-13', today), { text: 'Late, was due 13 Dec', late: true });
assert.deepStrictEqual(P.dueText('2026-12-14', today), { text: 'Due today', late: false });
assert.deepStrictEqual(P.dueText('2026-12-15', today), { text: 'Due tomorrow', late: false });
assert.deepStrictEqual(P.dueText('2026-12-24', today), { text: 'Due 24 Dec', late: false });
assert.deepStrictEqual(P.dueText('', today), { text: '', late: false });

// ---- the timeline in words ----
const names = { 'pat@wfc.com': 'Pat', 'tom@wfc.com': 'Tom', 'amy@wfc.com': 'Amy' }, nm = (e) => names[e] || e;
assert.strictEqual(P.logText({ k: 'created' }), 'created the project');
assert.strictEqual(P.logText({ k: 'status', from: 'Planning', to: 'In progress' }), 'moved it from Planning to In progress');
assert.match(P.logText({ k: 'meeting', from: null, to: now }), /^set a meeting for Mon 14 Dec, 10:00 AM$/);
assert.match(P.logText({ k: 'meeting', from: now, to: now + 48 * H }), /^moved the meeting to Wed 16 Dec/);
assert.strictEqual(P.logText({ k: 'meeting', from: now, to: null }), 'removed the meeting');
assert.strictEqual(P.logText({ k: 'people', added: ['tom@wfc.com', 'amy@wfc.com', 'pat@wfc.com'], removed: ['x@y.z'] }, nm), 'added Tom, Amy and Pat to the project and took x@y.z off it');
assert.strictEqual(P.logText({ k: 'people', added: ['tom@wfc.com'], removed: [] }, nm), 'added Tom to the project');
assert.strictEqual(P.logText({ k: 'people', added: [], removed: ['tom@wfc.com'] }, nm), 'took Tom off the project');
assert.strictEqual(P.logText({ k: 'edit', fields: ['name', 'remarks'] }), 'changed the name and remarks');
assert.strictEqual(P.logText({ k: 'task', what: 'added', title: 'Send plan', who: 'tom@wfc.com' }, nm), 'added a task: Send plan (for Tom)');
assert.strictEqual(P.logText({ k: 'task', what: 'done', title: 'Send plan' }), 'finished a task: Send plan');
assert.strictEqual(P.logText({ k: 'note', text: 'Called them.' }), 'Called them.');
assert.strictEqual(P.logText({ k: 'something new' }), 'made a change', 'an entry from a newer inbox still reads');

console.log('projects tests passed');
