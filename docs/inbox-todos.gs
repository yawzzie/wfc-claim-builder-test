/* WFC Claims inbox: the to-do list in Flow (Project management > To-do list). Everyone has their own list; inviting a colleague to a task puts the same
   task on their list too. Needs docs/inbox-accounts.gs, docs/inbox-sync.gs, docs/inbox-projects.gs and docs/inbox-appointments.gs.

   In route_, add to "known":   todos: todos_, todoSave: todos_, todoSeen: todos_, todoDelete: todos_
   and to OPEN_ACTIONS:         todos: 1, todoSave: 1, todoSeen: 1, todoDelete: 1          (they check the session token themselves)

   Where things are kept: one file, Flow data / todos.json = { items: { <id>: task } }.
   task = { id, title, notes, due: '2026-12-20' or '', status, by (who made it), who: [{ email, by (who invited them), at, seen (they have looked at it) }], created, updated, updatedBy, doneAt }
   Only the maker and the people on a task see it. Any of them changes it and invites more people; a person takes themselves off; only the maker takes
   others off or deletes it. A save carries only what changed, so two people changing different things never undo each other.
   Every change stamps the cache key "flowtodo:<email>" of each person on the task; syncPing_ passes it on, so their open Flow fetches the list again.
   Finished tasks are dropped 90 days after they were finished (the screen says so). */

var TODO_STATUS = ['To do', 'Doing', 'Done'], TODO_KEEP_DAYS = 90;

/* b: { action: 'todos' }                                                          my list
      { action: 'todoSave', todo: { id, title?, notes?, due?, status? }, make?, add?: [email], drop?: [email] }      make: 1 = a new task
      { action: 'todoSeen', ids: [id] }                                            I have looked at these, on one of my devices
      { action: 'todoDelete', id }                                                 the maker only
   -> { ok, me, todos: [...], people: [{ email, name }] of the active accounts } */
function todos_(b) {
  var props = PropertiesService.getScriptProperties(), s = accCheck_(props, b.token), me = s.email;
  return flowLocked_(function () {
    var file = flowFile_(props, 'todos.json'), data = projRead_(file), accounts = accList_(props).filter(function (a) { return a.status === 'active'; });
    var on = function (t) { return [t.by].concat(t.who.map(function (x) { return x.email; })); };
    var sees = function (t) { return on(t).indexOf(me) >= 0; };
    var mine = function () { return Object.keys(data.items).map(function (k) { return data.items[k]; }).filter(sees); };
    var people = function () { var shared = []; mine().forEach(function (t) { shared = shared.concat(on(t)); }); return flowPeople_(accounts, s, shared); };
    var known = {}; people().forEach(function (a) { known[a.email] = 1; });          // whom this person may invite
    var one = function (id) { var t = data.items[projId_(id, 'task')]; if (!t || !sees(t)) throw fail_('That task is gone, or you are not on it any more.', 404); return t; };
    var emails = function (v) { return (Array.isArray(v) ? v : []).map(accEmail_); };
    var tell = [], now = Date.now(), t;
    if (b.action === 'todoSave') {
      var x = b.todo || {}, isNew = b.make && !data.items[projId_(x.id, 'task')];
      t = isNew ? { id: x.id, title: '', notes: '', due: '', status: TODO_STATUS[0], by: me, who: [], created: now, doneAt: 0 } : one(x.id);
      tell = on(t);                                                              // the ones taken off see it go
      if (x.title != null) t.title = projText_(x.title, 200);
      if (!t.title) throw fail_('Write what needs doing.');
      if (x.notes != null) t.notes = projText_(x.notes, 2000);
      if (x.due != null) { t.due = String(x.due); if (t.due && !/^\d{4}-\d{2}-\d{2}$/.test(t.due)) throw fail_('That due date is not right.'); }
      if (x.status != null && x.status !== t.status) {
        if (TODO_STATUS.indexOf(x.status) < 0) throw fail_('Unknown list.');
        t.status = x.status; t.doneAt = x.status === 'Done' ? now : 0;
      }
      emails(b.drop).forEach(function (e) {
        if (e !== me && t.by !== me) throw fail_('Only the person who made the task can take someone off.', 403);
        t.who = t.who.filter(function (p) { return p.email !== e; });
      });
      emails(b.add).forEach(function (e) { if (known[e] && on(t).indexOf(e) < 0 && t.who.length < 50) t.who.push({ email: e, by: me, at: now }); });
      t.updated = now; t.updatedBy = me;
      data.items[t.id] = t; tell = tell.concat(on(t));
    } else if (b.action === 'todoDelete') {
      t = one(b.id);
      if (t.by !== me) throw fail_('Only the person who made the task can delete it.', 403);
      tell = on(t); delete data.items[t.id];
    } else if (b.action === 'todoSeen') {
      var ids = Array.isArray(b.ids) ? b.ids : [];
      mine().forEach(function (d) { if (ids.indexOf(d.id) >= 0) d.who.forEach(function (w) { if (w.email === me) w.seen = now; }); });
      tell = [me];
    }
    if (b.action !== 'todos') {
      var old = now - TODO_KEEP_DAYS * 864e5;
      Object.keys(data.items).forEach(function (k) { var d = data.items[k]; if (d.status === 'Done' && d.doneAt < old) delete data.items[k]; });
      file.setContent(JSON.stringify(data));
      apptNotify_(tell, 'flowtodo:');
    }
    return { ok: true, me: me, todos: mine(), people: people() };
  });
}
