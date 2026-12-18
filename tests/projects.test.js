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

// ---- meetings: the ones made as appointments and a date typed in before that, together ----
const mp = { status: 'In progress', meeting: now + 5 * H, meetings: { 'ap-1': { when: now + 2 * H, title: 'Demo' }, 'ap-0': { when: now - 2 * H, title: 'Gone by' } } };
assert.deepStrictEqual(P.meetings(mp, now).map((m) => [m.id, m.title]), [['ap-1', 'Demo'], ['', '']], 'soonest first, only what is still to come');
assert.deepStrictEqual(P.meetings(Object.assign({}, mp, { status: 'Done' }), now), [], 'a Done project has no next meeting');

// ---- the comments of a task: what is new for me, and open issues ----
const talked = { seen: { me: 10 }, talk: [{ id: 'a', by: 'pat', t: 5 }, { id: 'b', by: 'me', t: 20 }, { id: 'c', by: 'pat', t: 30, issue: true, solved: false }, { id: 'd', by: 'pat', t: 9, issue: true, solved: true }] };
assert.deepStrictEqual(P.alerts(talked, 'me'), { n: 4, fresh: 1, issues: 1 }, 'mine and the ones I have read are not new');
assert.deepStrictEqual(P.alerts(talked, 'new person').fresh, 4);

// ---- notices: what others did on my projects ----
const mk = (o) => Object.assign({ id: 'p1', name: 'AMR', people: ['me', 'pat'], createdBy: 'pat', updatedBy: 'pat', tasks: [] }, o), nm2 = (e) => ({ pat: 'Pat' }[e] || e);
const said = (a, b) => P.news({ projects: a }, { me: 'me', projects: b }, nm2).map((n) => n.text);
const task1 = (o) => Object.assign({ id: 't1', title: 'Order cable', who: '', whoBy: '', got: true, status: 'To do', talk: [], seen: {}, list: [] }, o);
assert.deepStrictEqual(said([], [mk()]), ['Pat added you to a project: AMR']);
assert.deepStrictEqual(said([mk()], [mk()]), []);
assert.deepStrictEqual(said([mk()], [mk({ tasks: [task1({ who: 'me', whoBy: 'pat', got: false })] })]), ['Pat gave you a task: Order cable']);
assert.deepStrictEqual(said([mk({ tasks: [task1()] })], [mk({ tasks: [task1({ talk: [{ id: 'c1', by: 'pat', t: 9, text: 'hm', issue: true }] })] })]), ['Pat raised an issue on Order cable']);
assert.deepStrictEqual(said([mk({ tasks: [task1()] })], [mk({ tasks: [task1({ status: 'Done' })] })]), ['Every task is done: AMR'], 'the last open task: one line about the project');
assert.deepStrictEqual(said([mk({ people: ['pat'], tasks: [task1()] })], [mk({ people: ['pat'], tasks: [task1({ status: 'Done' })] })]), [], 'a project I am not part of says nothing');
assert.deepStrictEqual(said([mk({ tasks: [task1()] })], [mk({ updatedBy: 'me', tasks: [task1({ status: 'Done' })] })]), [], 'nor does my own change from another device');
const task2 = (o) => Object.assign(task1({ id: 't2', title: 'Pull cable' }), o);
assert.deepStrictEqual(said([mk({ tasks: [task1(), task2()] })], [mk({ tasks: [task1({ status: 'Done' }), task2()] })]), ['Task finished: Order cable'], 'one of two finished: just that task');
assert.deepStrictEqual(said([mk({ tasks: [task1({ status: 'Done' }), task2()] })], [mk({ tasks: [task1({ status: 'Done' }), task2({ status: 'Done' })] })]), ['Every task is done: AMR']);
const saidF = (a, b) => P.news({ projects: a }, { me: 'me', free: true, projects: b }, nm2).map((n) => n.text);
assert.deepStrictEqual(saidF([mk({ tasks: [task1()] })], [mk({ tasks: [task1({ status: 'Done' })] })]), ['Task finished: Order cable'], 'a freelancer hears about the task, not the project');

// ---- Suggest tasks: the question to Claude, and its answer -> tasks to tick ----
const pj = { name: 'AMR demo', client: 'Acme', tasks: [{ title: 'Order cable', status: 'To do' }], notes: [{ text: 'Client wants a demo next month' }, { text: 'Projector needed' }] };
const body = P.aiBody(pj, 'claude-haiku-5-5');
assert.strictEqual(body.model, 'claude-haiku-5-5');
assert.ok(body.messages[0].content.includes('Projector needed') && body.messages[0].content.includes('- Order cable') && body.messages[0].content.includes('Acme'), 'the remarks, the open tasks and the client are in the question');
const one = P.aiBody(pj, 'claude-haiku-5-5', [pj.notes[1]]);
assert.ok(one.messages[0].content.includes('Projector needed') && !one.messages[0].content.includes('Client wants a demo'), 'Turn into tasks on one remark sends that remark alone');
const raw = 'Sure:\n[{"title":"Book the demo room","notes":"","list":["Check the projector","Invite Acme"]},{"title":"order cable ","notes":"already there"},{"title":"","notes":"no title"},{"title":"Prepare slides","notes":"One deck for the demo"}]';
assert.deepStrictEqual(P.aiTasks(raw, pj), [
  { title: 'Book the demo room', notes: '', list: ['Check the projector', 'Invite Acme'] },
  { title: 'Prepare slides', notes: 'One deck for the demo', list: [] },
], 'keeps the good ones, drops what has no title or the project already has');
assert.deepStrictEqual(P.aiTasks('no json at all', pj), []);
assert.deepStrictEqual(P.aiTasks('[{"title":"A"},{"title":"a"}]', { tasks: [] }), [{ title: 'A', notes: '', list: [] }], 'the same title twice is kept once');
assert.strictEqual(P.aiTasks(`[${Array(9).fill('{"title":"T #"}').join(',').replace(/#/g, () => Math.random())}]`, { tasks: [] }).length, 6, 'at most six');
assert.strictEqual(P.aiTasks(`[${Array(12).fill('{"title":"T #"}').join(',').replace(/#/g, () => Math.random())}]`, { tasks: [] }, 10).length, 10, 'the To-do list may ask for ten');

// ---- due dates in words ----
const today = Date.parse('2026-12-14T15:00:00');
assert.deepStrictEqual(P.dueText('2026-12-13', today), { text: 'Late, was due 13 Dec', late: true });
assert.deepStrictEqual(P.dueText('2026-12-14', today), { text: 'Due today', late: false });
assert.deepStrictEqual(P.dueText('2026-12-15', today), { text: 'Due tomorrow', late: false });
assert.deepStrictEqual(P.dueText('2026-12-24', today), { text: 'Due 24 Dec', late: false });
assert.deepStrictEqual(P.dueText('', today), { text: '', late: false });

// ---- the activity log in words ----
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
assert.strictEqual(P.logText({ k: 'task', what: 'ticked', title: 'Measure the door' }), 'ticked: Measure the door');
assert.strictEqual(P.logText({ k: 'something new' }), 'made a change', 'an entry from a newer inbox still reads');

console.log('projects tests passed');
