/* WFC Claims inbox: appointments in Flow (Project management > Appointments). Someone makes an appointment with a time, a place and remarks, and may pick
   colleagues to invite; each of them answers Going or Can't go. Needs docs/inbox-accounts.gs, docs/inbox-sync.gs and docs/inbox-projects.gs.

   In route_, add to "known":   appts: appts_, apptSave: appts_, apptReply: appts_, apptCancel: appts_
   and to OPEN_ACTIONS:         appts: 1, apptSave: 1, apptReply: 1, apptCancel: 1          (they check the session token themselves)

   Where things are kept: one file, Flow data / appointments.json = { items: { <id>: appointment } }.
   appointment = { id, title, when, place, remarks, by (who made it), invitees: [{ email, reply: 'pending' | 'yes' | 'no', at }], created, updated, cancelled }
   project (the id) when it was made from a project: it then shows there as the next meeting (projMeeting_ in docs/inbox-projects.gs). A freelancer answers, but does not make or cancel one.
   Only the person who made it and the people invited see it; only the maker changes or cancels it; a new time or place asks everyone again.
   Appointments more than 30 days past are dropped on the next change.

   Telling the others: every change stamps the cache key "flowinv:<email>" of each person it concerns. syncPing_ (docs/inbox-sync.gs) gives that stamp to
   every open Flow every few seconds, so their Flow sees a new stamp and fetches the appointments again: no extra reads of the script's settings. */

var APPT_KEEP_DAYS = 30;

function apptNotify_(emails, key) {
  var cache = CacheService.getScriptCache(), v = Utilities.getUuid();          // never the same twice (two changes can land in the same millisecond)
  emails.forEach(function (e) { cache.put((key || 'flowinv:') + e, v, 21600); });
}
/* what the page sent -> a clean appointment; invitees must be existing accounts, never the maker */
function apptClean_(a, known, me) {
  a = a || {};
  var title = projText_(a.title, 120);
  if (!title) throw fail_('Give the appointment a title.');
  var when = Number(a.when);
  if (!(when > 0)) throw fail_('Pick the date and time.');
  var invitees = [];
  (Array.isArray(a.invitees) ? a.invitees : []).forEach(function (e) { e = accEmail_(e); if (known[e] && e !== me && invitees.indexOf(e) < 0) invitees.push(e); });
  return { id: projId_(a.id, 'appointment'), title: title, when: when, place: projText_(a.place, 120), remarks: projText_(a.remarks, 2000), invitees: invitees.slice(0, 100), project: a.project ? projId_(a.project, 'project') : '' };
}

/* b: { action: 'appts' }                                          my appointments (made by me, or I am invited)
      { action: 'apptSave', appt: { id, title, when, place, remarks, invitees: [email] } }      make one, or change one I made
      { action: 'apptReply', id, reply: 'yes' | 'no' }               answer an invitation
      { action: 'apptCancel', id }                                   cancel one I made
   -> { ok, me, appts: [...], people: [{ email, name }] of the active accounts } */
function appts_(b) {
  var props = PropertiesService.getScriptProperties(), s = accCheck_(props, b.token), me = s.email;
  if (s.a.kind === 'freelance' && (b.action === 'apptSave' || b.action === 'apptCancel')) throw fail_('Only WFC can make or cancel an appointment.', 403);
  return flowLocked_(function () {
    var file = flowFile_(props, 'appointments.json'), data = projRead_(file), accounts = accList_(props).filter(function (a) { return a.status === 'active'; });
    var known = {}; accounts.forEach(function (a) { known[a.email] = 1; });
    var invited = function (a, e) { return a.invitees.filter(function (x) { return x.email === e; })[0]; };
    var sees = function (a) { return a.by === me || !!invited(a, me); };
    var one = function () { var a = data.items[projId_(b.id, 'appointment')]; if (!a || !sees(a)) throw fail_('That appointment is gone, or you were not invited.', 404); return a; };
    var emails = function (a) { return a.invitees.map(function (x) { return x.email; }); };
    var tell = [], a;
    if (b.action === 'apptSave') {
      a = apptClean_(b.appt, known, me); var was = data.items[a.id];
      if (was && was.by !== me) throw fail_('Only the person who made the appointment can change it.', 403);
      if (was && was.cancelled) throw fail_('That appointment was cancelled.');
      var moved = !was || was.when !== a.when || was.place !== a.place;
      a.invitees = a.invitees.map(function (e) { var r = was && invited(was, e); return r && !moved ? r : { email: e, reply: 'pending', at: 0 }; });      // a new time or place asks everyone again
      a.by = me; a.created = was ? was.created : Date.now(); a.updated = Date.now(); a.cancelled = 0;
      if (was) a.project = was.project || '';
      data.items[a.id] = a;
      tell = emails(a).concat(was ? emails(was) : []);                 // the ones taken off see it go
    } else if (b.action === 'apptReply') {
      a = one(); var mine = invited(a, me);
      if (!mine) throw fail_('Only someone who was invited can answer.', 403);
      if (a.cancelled) throw fail_('That appointment was cancelled.');
      if (b.reply !== 'yes' && b.reply !== 'no') throw fail_('Answer Going or Can\'t go.');
      mine.reply = b.reply; mine.at = Date.now();
      tell = [a.by];
    } else if (b.action === 'apptCancel') {
      a = one();
      if (a.by !== me) throw fail_('Only the person who made the appointment can cancel it.', 403);
      a.cancelled = Date.now();
      tell = emails(a);
    }
    if (b.action !== 'appts') {
      var old = Date.now() - APPT_KEEP_DAYS * 864e5;
      Object.keys(data.items).forEach(function (k) { if (data.items[k].when < old) delete data.items[k]; });
      file.setContent(JSON.stringify(data));
      if (a.project && b.action !== 'apptReply') projMeeting_(props, a, s, accounts);
      apptNotify_(tell.concat([me]));                                   // the maker's other devices too
    }
    var list = Object.keys(data.items).map(function (k) { return data.items[k]; }).filter(sees);
    var shared = []; list.forEach(function (x) { shared = shared.concat(emails(x)); });
    return { ok: true, me: me, free: s.a.kind === 'freelance', appts: list, people: flowPeople_(accounts, s, shared) };
  });
}
