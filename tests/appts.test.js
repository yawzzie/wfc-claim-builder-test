/* node tests/appts.test.js - Appointments in Flow (js/appts.js): the groups on the screen and the notices. The inbox side is in tests/sync.test.js. */
'use strict';
const assert = require('assert');
const A = require('../js/appts.js');
const Hub = require('../js/hub.js');

const now = Date.parse('2026-12-14T10:00:00'), H = 36e5;
const inv = (email, reply) => ({ email, reply: reply || 'pending' });
const list = [
  { id: 'a', title: 'Site visit', by: 'pat', when: now + 3 * H, place: 'Fujimoto', invitees: [inv('me'), inv('tom', 'yes')] },
  { id: 'b', title: 'Weekly sync', by: 'me', when: now + 24 * H, invitees: [inv('tom', 'yes'), inv('amy', 'no'), inv('pat')] },
  { id: 'c', title: 'Kick-off', by: 'pat', when: now + 48 * H, invitees: [inv('me', 'yes')] },
  { id: 'd', title: 'Cancelled one', by: 'pat', when: now + 5 * H, cancelled: now, invitees: [inv('me')] },
  { id: 'e', title: 'Last week', by: 'pat', when: now - 7 * 24 * H, invitees: [inv('me')] },
  { id: 'f', title: 'Started 30 minutes ago', by: 'pat', when: now - 0.5 * H, invitees: [inv('me', 'yes')] },
];

// ---- the screen's groups ----
const g = A.groups(list, 'me', now);
assert.deepStrictEqual(g.invites.map((a) => a.id), ['a'], 'waiting for my answer: still to come, not cancelled');
assert.deepStrictEqual(g.coming.map((a) => a.id), ['f', 'b', 'c'], 'the rest still to come, soonest first; one that started under an hour ago still counts');
assert.deepStrictEqual(g.past.map((a) => a.id), ['d', 'e'], 'gone by or cancelled: out of the way');
assert.deepStrictEqual(A.counts(list[1]), { yes: 1, no: 1, pending: 1 });

// ---- notices: what is new since this device last looked ----
const names = { pat: 'Pat', tom: 'Tom', amy: 'Amy' }, nm = (e) => names[e] || e;
const texts = (prev, l) => A.news(prev, l, 'me', nm, now).map((n) => n.id + ': ' + n.text);
let seen = list;
assert.deepStrictEqual(texts(seen, list), [], 'nothing changed, nothing to say');
assert.deepStrictEqual(texts([], list).map((t) => t.replace(/,.*/, '')), ['a: Pat invited you: Site visit'],
  'the first look only tells about invitations still waiting for an answer (not answered, cancelled, past or my own)');

const later = JSON.parse(JSON.stringify(list));
later.push({ id: 'g', title: 'Demo day', by: 'amy', when: now + 72 * H, invitees: [inv('me')] });       // a new invitation
later[2].when = now + 50 * H; later[2].place = 'Our office';                                                // Kick-off moved
later[0].cancelled = now + 1;                                                                               // Site visit cancelled
later[1].invitees[2].reply = 'yes';                                                                         // Pat answers my Weekly sync
later[1].invitees[0].reply = 'yes';                                                                         // Tom's answer did not change
const t = texts(seen, later);
assert.ok(t.includes('a: Pat cancelled Site visit'), t.join(' | '));
assert.ok(t.includes('b: Pat is going to Weekly sync'));
assert.ok(t.some((x) => /^c: Pat moved Kick-off to Wed 16 Dec, 12:00 PM, Our office$/.test(x)));
assert.ok(t.some((x) => /^g: Amy invited you: Demo day, Thu 17 Dec/.test(x)));
assert.strictEqual(t.length, 4, 'and nothing else: ' + t.join(' | '));
later[1].invitees[1].reply = 'no'; seen = JSON.parse(JSON.stringify(later)); later[1].invitees[0].reply = 'no';
assert.deepStrictEqual(texts(seen, later), ["b: Tom can't make Weekly sync"]);
const old = JSON.parse(JSON.stringify(list)); old[4].when = now - 8 * 24 * H;
assert.deepStrictEqual(texts(list, old), [], 'a change to a past appointment says nothing');

// ---- Home lists what Appointments hands it, after the claim and the client meetings ----
const items = Hub.todayItems({ meetings: [{ name: 'Mei Ling', label: 'Today 3:00 PM' }], appts: [{ icon: 'appt', text: 'Invitation: Site visit', sub: ['from Pat'], go: 'pm/appointments' }] });
assert.deepStrictEqual(items.map((i) => i.text), ['Meet Mei Ling', 'Invitation: Site visit']);

console.log('appts tests passed');
