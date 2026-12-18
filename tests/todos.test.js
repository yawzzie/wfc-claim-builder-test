/* node tests/todos.test.js - the To-do list (js/todos.js): the columns, what is new, the notices. The inbox side, and that both sides agree, is in tests/sync.test.js. */
'use strict';
const assert = require('assert');
const T = require('../js/todos.js');

const who = (email, by) => ({ email, by, at: 1 });
const t = (id, o) => Object.assign({ id, title: id, notes: '', due: '', status: 'To do', by: 'me', who: [], created: 1, doneAt: 0 }, o);
const list = [
  t('old', { created: 1 }), t('new', { created: 9 }), t('late', { due: '2026-12-01' }), t('soon', { due: '2026-12-20' }), t('doing', { status: 'Doing' }),
  t('done1', { status: 'Done', doneAt: 5 }), t('done2', { status: 'Done', doneAt: 8 }),
  t('given', { by: 'pat', who: [who('me', 'pat')] }), t('given-done', { by: 'pat', who: [who('me', 'pat')], status: 'Done', doneAt: 1 }),
];
const c = T.columns(list);
assert.deepStrictEqual(c['To do'].map((x) => x.id), ['late', 'soon', 'new', 'old', 'given'], 'soonest due first, then the newest');
assert.deepStrictEqual(c.Done.map((x) => x.id), ['done2', 'done1', 'given-done'], 'last finished first');
assert.deepStrictEqual(T.unseen(list, 'me').map((x) => x.id), ['given'], 'new: given by someone else and still open');
assert.deepStrictEqual(T.unseen(T.apply(list, { action: 'todoSeen', ids: ['given'] }, 'me', 50), 'me'), [], 'seen on one device is seen on all');

// a change never touches the list it starts from (a refused one is put back by using the old list again)
const frozen = JSON.stringify(list), after = T.apply(list, { action: 'todoSave', todo: { id: 'old', status: 'Done' }, add: ['tom'] }, 'me', 50).find((x) => x.id === 'old');
assert.strictEqual(JSON.stringify(list), frozen);
assert.deepStrictEqual([after.status, after.doneAt, after.who.map((p) => p.email)], ['Done', 50, ['tom']]);
assert.strictEqual(T.apply(list, { action: 'todoSave', todo: { id: 'ghost', status: 'Done' } }, 'me', 50).length, list.length, 'a task that is gone is not made again');

// notices
const nm = (e) => ({ pat: 'Pat', tom: 'Tom' }[e] || e);
assert.deepStrictEqual(T.news(list, list, 'me', nm), []);
const later = JSON.parse(JSON.stringify(list));
later.push(t('demo', { title: 'Set up the demo', by: 'pat', who: [who('tom', 'pat'), who('me', 'tom')] }), t('own', {}));
Object.assign(later[4], { status: 'Done', updatedBy: 'tom' }); Object.assign(later[0], { status: 'Done', updatedBy: 'me' });
assert.deepStrictEqual(T.news(list, later, 'me', nm).map((n) => n.text), ['Tom finished a task: doing', 'Tom added you to a task: Set up the demo'], 'who invited me, who finished it; nothing about my own changes');
// turn a text into tasks: the question to Claude (the answer is read by Projects' aiTasks, tested there)
const body = T.aiBody('Call the supplier about the panels, then update the quotation.', ['Prepare the quotation'], 'claude-haiku-5-5');
assert.strictEqual(body.model, 'claude-haiku-5-5');
assert.ok(body.messages[0].content.includes('Call the supplier') && body.messages[0].content.includes('- Prepare the quotation'), 'the note and the list so far are in the question');
assert.ok(T.aiBody('x', [], 'm').messages[0].content.startsWith('The note:'), 'an empty list adds no empty heading');

console.log('todos tests passed');
