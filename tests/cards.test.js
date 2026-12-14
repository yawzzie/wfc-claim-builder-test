/* Name cards: the parts that need no browser. node tests/cards.test.js  (all people here are made up) */
'use strict';
const assert = require('assert');
const C = require('../js/cards.js');

// reading Claude's answer
const reply = (text) => ({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] });
assert.deepStrictEqual(C.parseReply(reply('{"isCard":true,"name":" Tan  Mei Ling ","company":"Contoh Sdn Bhd","jobTitle":"Manager","phone":"+6012 345 6789","email":"meiling@contoh.example","extra":1}')),
  { isCard: true, name: 'Tan Mei Ling', company: 'Contoh Sdn Bhd', jobTitle: 'Manager', phone: '+6012 345 6789', email: 'meiling@contoh.example' });
assert.deepStrictEqual(C.parseReply(reply('{"isCard":false,"name":null}')), { isCard: false, name: '', company: '', jobTitle: '', phone: '', email: '' });
assert.strictEqual(C.parseReply(reply('sorry')), null);
assert.strictEqual(C.parseReply(null), null);
assert.ok(C.SYSTEM.length < 10000);

// WhatsApp numbers
assert.strictEqual(C.waNumber('012-345 6789'), '60123456789');
assert.strictEqual(C.waNumber('+60 (0)12 345 6789'), '60123456789');
assert.strictEqual(C.waNumber('+012-345 6789'), '60123456789');
assert.strictEqual(C.waNumber('+65 9123 4567'), '6591234567');
assert.strictEqual(C.waNumber('13800138000'), '8613800138000');

// the message
const lead = { id: 'a', name: 'Mei Ling', company: 'Contoh, Sdn', phone: '012 345 6789', place: 'Their office', when: Date.UTC(2026, 11, 10, 2, 0), createdAt: 1 };
const msg = C.buildMessage({ name: 'Alex', title: 'Manager' }, lead);
assert.match(msg, /^Hi Mei Ling,/);
assert.match(msg, /I'm Alex, Manager from WFC Systems\. We provide AI solutions & AMR automation\./);
assert.match(msg, /We have made an appointment:\nDate: .*December 2026\nTime: .*\nVenue: Their office$/);
assert.strictEqual(C.buildMessage({}, { name: 'X' }), 'Hi X,\n\nIt was great meeting you! We provide AI solutions & AMR automation.');

// calendar, CSV, vCard
assert.match(C.buildIcs(lead), /DTSTART:20261210T020000Z[\s\S]*Contoh\\, Sdn[\s\S]*TRIGGER:-PT1H/);
assert.match(C.gcalUrl(lead), /dates=20261210T020000Z%2F20261210T030000Z/);
assert.match(C.toCsv([{ name: '=HYPERLINK("x")', phone: '+60123' }]), /"'=HYPERLINK\(""x""\)",.*"\+60123"/);
const vcf = C.toVcf([{ name: 'Mei; Ling', company: 'Contoh, Sdn', phone: '+60123', notes: 'a\nEND:VCARD' }, { name: 'B' }]);
assert.strictEqual(vcf.split('\r\n').filter((l) => l === 'BEGIN:VCARD').length, 2);
assert.strictEqual(vcf.split('\r\n').filter((l) => l === 'END:VCARD').length, 2);          // typed text cannot end a card early
assert.ok(vcf.includes('FN:Mei\\; Ling\r\n') && vcf.includes('ORG:Contoh\\, Sdn\r\n') && vcf.includes('TEL;TYPE=CELL:+60123\r\n'));

// duplicates and escaping
assert.strictEqual(C.findDuplicate([lead], { id: 'b', phone: '+60 12-345 6789' }), lead);
assert.strictEqual(C.findDuplicate([lead], { id: 'b', phone: '', email: '' }), undefined);
assert.strictEqual(C.esc('<img onerror="x">'), '&#60;img onerror=&#34;x&#34;&#62;');
// the "where you met" remark: it is for the list, never for what is sent
const met = { id: 'm', name: 'Mr Ho', where: 'PCCCI', company: 'Contoh', phone: '0122684836' };
assert.ok(C.buildMessage({ name: 'Jimmy Ewe' }, met).startsWith('Hi Mr Ho,'), 'the greeting uses the name only');
assert.ok(!C.buildMessage({ name: 'Jimmy Ewe' }, met).includes('PCCCI'), 'and the remark is not in the message');
assert.ok(C.toCsv([met]).split('\r\n')[0].includes('Where met') && C.toCsv([met]).includes('PCCCI'), 'the export has the remark in its own column');

// the activity list: what was done, newest first
const T = 1000000;
let log = C.trail(undefined, { id: 'a', name: 'Mr Ho' }, T);
assert.deepStrictEqual(log.map((e) => e.a), ['Client added']);
let saved = { id: 'a', name: 'Mr Ho', log };
const when = new Date(2026, 11, 14, 14, 30).getTime();
log = C.trail(saved, Object.assign({}, saved, { when, place: 'Office' }), T + 1);
assert.match(log[1].a, /^Appointment made for .*Mon, 14 Dec 2026, 2:30 PM · Office$/);
saved = Object.assign({}, saved, { when, place: 'Office', log });
log = C.trail(saved, Object.assign({}, saved, { sentAt: T + 5 }), T + 5); assert.strictEqual(log[log.length - 1].a, 'Message sent');
saved = Object.assign({}, saved, { sentAt: T + 5, log });
log = C.trail(saved, Object.assign({}, saved, { when: when + 864e5 }), T + 6); assert.match(log[log.length - 1].a, /^Appointment changed to /);
log = C.trail(saved, Object.assign({}, saved, { done: true }), T + 7); assert.strictEqual(log[log.length - 1].a, 'Marked as met');
log = C.trail(saved, Object.assign({}, saved, { when: null, sentAt: null }), T + 8); assert.strictEqual(log[log.length - 1].a, 'Appointment cancelled');
log = C.trail(saved, Object.assign({}, saved, { where: 'PCCCI' }), T + 9); assert.strictEqual(log[log.length - 1].a, 'Details edited');
assert.strictEqual(C.trail(saved, Object.assign({}, saved), T + 10).length, saved.log.length, 'saving with no change adds nothing');
const metState = Object.assign({}, saved, { done: true });
assert.ok(!C.trail(metState, Object.assign({}, metState, { when: null }), T + 11).some((e) => e.a === 'Appointment cancelled'), 'a meeting that already happened is not "cancelled"');
const many = Array.from({ length: 250 }, (_, i) => ({ t: i, a: 'x' })); assert.strictEqual(C.trail({ id: 'z', log: many }, { id: 'z', done: true }, T).length, 200, 'the list is kept to the last 200');
const act = C.activityOf({ id: 'a', createdAt: T, log: [{ t: T + 1, a: 'Client added' }, { t: T + 9, a: 'Marked as met' }, { t: T + 5, a: 'Message sent' }] });
assert.deepStrictEqual(act.map((e) => e.a), ['Marked as met', 'Message sent', 'Client added'], 'newest first');
// a client saved before the list existed: what its details still tell
const old = C.activityOf({ id: 'o', createdAt: T, when, place: 'Office', sentAt: T + 100, done: true });
assert.deepStrictEqual(old.map((e) => e.a.replace(/ for .*/, '')).sort(), ['Appointment', 'Client added', 'Marked as met', 'Message sent'], 'built from the details');
assert.ok(old.some((e) => e.a === 'Client added') && old.some((e) => e.a === 'Marked as met') && old.some((e) => e.a === 'Message sent'));
console.log('cards tests passed');
