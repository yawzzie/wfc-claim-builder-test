/* WFC Claims inbox: the company's projects, shared in Flow (Project management > Projects). Needs docs/inbox-accounts.gs, docs/inbox-sync.gs,
   docs/inbox-appointments.gs (apptNotify_) and docs/inbox-todos.gs (TODO_STATUS).

   In route_, add to "known":   projects, projectSave, projectMove, projectDelete, projectNote, projectTask, projectLog: projects_  (one "name: projects_" each)
   and to OPEN_ACTIONS:         the same seven, each ": 1"     (they check the session token themselves)

   Where things are kept: one file, Flow data / projects.json = { items: { <id>: project } }.
   project = { id, name, client, status, people: [email], tasks: [task], notes: [{ id, t, by, text }] (the remarks), meetings: { <appointment id>: { when, title } },
               log: [entry] (the activity log), created, createdBy, updated, updatedBy }
   task    = { id, title, notes (the description), list: [{ id, text, done }] (the checklist), who, whoBy, got (they saw it), due, status, doneAt,
               talk: [{ id, t, by, text, issue, solved }] (comments and issues), seen: { email: when they last read the comments }, by, created }
   Who may do what:
     an editor (a WFC account whose "pm" is not false) sees every project, makes, renames and deletes them, and chooses the people on them;
     a person on a project, freelancer or not, sees it, moves it on the board, adds and changes tasks, comments and remarks;
     giving a task to someone else is for WFC people only; the activity log is never sent to a freelancer; nobody else sees the project at all.
   A save carries only what changed, so two people changing different things never undo each other. Every id is made on the device: sending a change twice is harmless.
   Starting or finishing a task, or ticking its checklist, moves a project that is in Planning or On hold to In progress. */

var PROJ_STATUS = ['Planning', 'In progress', 'On hold', 'Done'];
var PROJ_LOG_MAX = 300, PROJ_TASK_MAX = 300, PROJ_NOTE_MAX = 1000;

function projRead_(file) {
  var d; try { d = JSON.parse(file.getBlob().getDataAsString()); } catch (e) { d = null; }
  return d && d.items && typeof d.items === 'object' ? d : { items: {} };
}
function projText_(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }
function projId_(v, what) { v = String(v || ''); if (!/^[\w-]{6,64}$/.test(v)) throw fail_('Unknown ' + what + '.'); return v; }
function projLog_(p, by, entry) {
  entry.t = Date.now(); entry.by = by;
  p.log = (p.log || []).concat([entry]).slice(-PROJ_LOG_MAX);
}
/* a project from before remarks, checklists and comments -> the shape above; nothing that was written is lost */
function projUp_(p) {
  p.people = p.people || []; p.tasks = p.tasks || []; p.meetings = p.meetings || {}; p.log = p.log || [];
  if (!p.notes) {
    p.notes = p.log.filter(function (e) { return e.k === 'note'; }).map(function (e, i) { return { id: 'note-' + e.t + '-' + i, t: e.t, by: e.by, text: e.text }; });
    if (p.remarks) p.notes.unshift({ id: 'note-first', t: p.created, by: p.createdBy, text: p.remarks });
    p.log = p.log.filter(function (e) { return e.k !== 'note'; });
    delete p.remarks;
  }
  p.tasks.forEach(function (t) {
    if (t.status) return;
    t.status = t.done ? 'Done' : 'To do'; t.doneAt = t.done ? p.updated : 0; t.notes = ''; t.list = []; t.talk = []; t.seen = {}; t.whoBy = ''; t.got = true; t.by = p.createdBy; t.created = p.created;
  });
  return p;
}
/* everyone who sees a project: the editors and the people on it */
function projReaders_(p, accounts) {
  return accounts.filter(function (a) { return (!a.free && a.pm) || p.people.indexOf(a.email) >= 0; }).map(function (a) { return a.email; });
}
function projMove_(p, status, me) {
  if (PROJ_STATUS.indexOf(status) < 0) throw fail_('Unknown status.');
  if (p.status === status) return;
  projLog_(p, me, { k: 'status', from: p.status, to: status }); p.status = status;
}
function projGo_(p, me) { if (p.status === 'Planning' || p.status === 'On hold') projMove_(p, 'In progress', me); }          // work has started

/* an appointment made from a project (docs/inbox-appointments.gs) shows there as a meeting; a cancelled one goes again */
function projMeeting_(props, a, s, accounts) {
  var file = flowFile_(props, 'projects.json'), data = projRead_(file), p = data.items[a.project];
  if (!p || (s.a.pm === false && (p.people || []).indexOf(s.email) < 0)) return;
  projUp_(p);
  var was = p.meetings[a.id], old = Date.now() - 30 * 864e5;
  if (a.cancelled) delete p.meetings[a.id]; else p.meetings[a.id] = { when: a.when, title: a.title };
  Object.keys(p.meetings).forEach(function (k) { if (p.meetings[k].when < old) delete p.meetings[k]; });
  p.meeting = null;                                                              // a date typed in by hand, from before appointments did this
  if (a.cancelled || !was || was.when !== a.when) projLog_(p, s.email, { k: 'meeting', from: was ? was.when : null, to: a.cancelled ? null : a.when });
  file.setContent(JSON.stringify(data));
  apptNotify_(projReaders_(p, accounts), 'flowproj:');
}

/* one change to a task (or a new one) */
function projTask_(p, b, me, free, known) {
  var x = b.task || {}, id = projId_(b.taskId || x.id, 'task'), now = Date.now(), op = b.op, i;
  if (op === 'done' || op === 'undone') { x = { status: op === 'done' ? 'Done' : 'To do' }; op = 'set'; }          // an older page
  for (i = 0; i < p.tasks.length && p.tasks[i].id !== id; i++);
  var t = p.tasks[i], log = function (what, title) { projLog_(p, me, { k: 'task', what: what, title: title || t.title }); };
  if (op === 'add') {
    if (t) return;                                                               // sent twice
    if (p.tasks.length >= PROJ_TASK_MAX) throw fail_('This project has too many tasks.');
    t = { id: id, title: '', notes: '', list: [], who: '', whoBy: '', got: true, due: '', status: 'To do', done: false, doneAt: 0, talk: [], seen: {}, by: me, created: now };
  }
  if (!t) throw fail_('That task is gone.', 404);
  if (op === 'add' || op === 'set') {
    if (x.title != null) t.title = projText_(x.title, 200);
    if (!t.title) throw fail_('Write what needs doing.');
    if (x.notes != null) t.notes = projText_(x.notes, 5000);
    if (x.due != null) { t.due = String(x.due); if (t.due && !/^\d{4}-\d{2}-\d{2}$/.test(t.due)) throw fail_('That due date is not right.'); }
    if (x.who != null && accEmail_(x.who) !== t.who) {
      var who = accEmail_(x.who);
      if (who && !known[who]) throw fail_('That person has no account.');
      if (free && ((who && who !== me) || (t.who && t.who !== me))) throw fail_('Only WFC can give a task to someone else.', 403);
      t.who = who; t.whoBy = me; t.got = who === me || !who;
      if (who && p.people.indexOf(who) < 0) { p.people.push(who); projLog_(p, me, { k: 'people', added: [who], removed: [] }); }      // so they can see their task
    }
    if (op === 'add') { p.tasks.push(t); projLog_(p, me, { k: 'task', what: 'added', title: t.title, who: t.who }); }
    if (x.status != null && x.status !== t.status) {
      if (TODO_STATUS.indexOf(x.status) < 0) throw fail_('Unknown list.');
      log({ 'To do': 'reopened', Doing: 'started', Done: 'done' }[x.status]);
      t.status = x.status; t.done = x.status === 'Done'; t.doneAt = t.done ? now : 0;          // done: an older page reads it
      if (x.status !== 'To do') projGo_(p, me);
    }
  } else if (op === 'item') {                                                    // the checklist: item = { id, text?, done? } or { id, drop: 1 }
    var it = b.item || {}, iid = projId_(it.id, 'item'), have = t.list.filter(function (o) { return o.id === iid; })[0];
    if (it.drop) t.list = t.list.filter(function (o) { return o.id !== iid; });
    else {
      if (!have) { have = { id: iid, text: '', done: false }; if (t.list.length >= 100) throw fail_('That checklist is full.'); t.list.push(have); }
      if (it.text != null) have.text = projText_(it.text, 300);
      if (!have.text) throw fail_('Write the checklist item.');
      if (typeof it.done === 'boolean' && it.done !== have.done) { have.done = it.done; if (it.done) { log('ticked', have.text); projGo_(p, me); } }
    }
  } else if (op === 'say') {                                                     // a comment, or an issue
    var say = b.say || {}, sid = projId_(say.id, 'comment'), text = projText_(say.text, 2000);
    if (!text) throw fail_('Write the comment first.');
    if (!t.talk.some(function (o) { return o.id === sid; })) {
      t.talk = t.talk.concat([{ id: sid, t: now, by: me, text: text, issue: !!say.issue, solved: false }]).slice(-300); t.seen[me] = now;
      if (say.issue) log('issue');
    }
  } else if (op === 'solve') {
    t.talk.forEach(function (o) { if (o.id === String(b.sayId) && o.issue && o.solved !== !!b.solved) { o.solved = !!b.solved; if (o.solved) log('solved'); } });
  } else if (op === 'seen') { t.seen[me] = now;
  } else if (op === 'got') { if (t.who === me) t.got = true;
  } else if (op === 'remove') {
    if (free && t.by !== me) throw fail_('Only WFC, or the person who made the task, can remove it.', 403);
    p.tasks.splice(i, 1); log('removed');
  } else throw fail_('Unknown task change.');
}

/* b: { action: 'projects' }                                                       the list
      { action: 'projectSave', project: { id, name?, client?, people? }, make? }   editors; make: 1 = a new project
      { action: 'projectMove', id, status }                                        everyone on it (the board)
      { action: 'projectDelete', id }                                              editors
      { action: 'projectNote', id, note: { id, text } } | { id, drop: noteId }     everyone on it; only the writer takes a remark back
      { action: 'projectTask', id, op, ... }                                       everyone on it, see projTask_
      { action: 'projectLog', id } -> { ok, log }                                  WFC only: the activity log
   -> { ok, me, free, canEdit, projects: [what this person may see, without the log], people: [{ email, name, free? }] } */
function projects_(b) {
  var props = PropertiesService.getScriptProperties(), s = accCheck_(props, b.token), me = s.email, free = s.a.kind === 'freelance', canEdit = !free && s.a.pm !== false;
  if ((b.action === 'projectSave' || b.action === 'projectDelete') && !canEdit) throw fail_('Only a WFC project manager can do that.', 403);
  return flowLocked_(function () {
    var file = flowFile_(props, 'projects.json'), data = projRead_(file), accounts = accList_(props).filter(function (a) { return a.status === 'active'; });
    var known = {}; accounts.forEach(function (a) { known[a.email] = 1; });
    Object.keys(data.items).forEach(function (k) { projUp_(data.items[k]); });
    var sees = function (p) { return canEdit || p.people.indexOf(me) >= 0; };
    var mine = function () { var p = data.items[projId_(b.id, 'project')]; if (!p || !sees(p)) throw fail_('That project is gone, or it is not shared with you.', 404); return p; };
    var now = Date.now(), tell = [], p, quiet = false;
    if (b.action === 'projectLog') {
      if (free) throw fail_('The activity log is for WFC only.', 403);
      return { ok: true, log: mine().log };
    }
    if (b.action === 'projectSave') {
      var x = b.project || {}, id = projId_(x.id, 'project'); p = data.items[id];
      if (!p && !b.make && x.status == null) throw fail_('That project is gone.', 404);          // (an older page sends every detail, and no "make")
      var isNew = !p;
      if (isNew) p = { id: id, name: '', client: '', status: PROJ_STATUS[0], people: [], tasks: [], notes: [], meetings: {}, log: [], created: now, createdBy: me };
      else tell = projReaders_(p, accounts);                                     // the ones taken off see it go
      var name = x.name != null ? projText_(x.name, 120) : p.name, client = x.client != null ? projText_(x.client, 120) : p.client;
      if (!name) throw fail_('Enter the project name.');
      var fields = [name !== p.name && 'name', client !== p.client && 'client'].filter(Boolean);
      p.name = name; p.client = client;
      if (isNew) projLog_(p, me, { k: 'created' }); else if (fields.length) projLog_(p, me, { k: 'edit', fields: fields });
      if (Array.isArray(x.people)) {
        var people = []; x.people.forEach(function (e) { e = accEmail_(e); if (known[e] && people.indexOf(e) < 0) people.push(e); });
        var added = people.filter(function (e) { return p.people.indexOf(e) < 0; }), removed = p.people.filter(function (e) { return people.indexOf(e) < 0; });
        p.people = people.slice(0, 200);
        if (added.length || removed.length) projLog_(p, me, { k: 'people', added: added, removed: removed });
      }
      if (x.status != null && PROJ_STATUS.indexOf(x.status) >= 0) { if (isNew) p.status = x.status; else projMove_(p, x.status, me); }
      if (x.meeting !== undefined) p.meeting = Number(x.meeting) || null;        // an older page
      data.items[id] = p;
    } else if (b.action === 'projectMove') { p = mine(); projMove_(p, b.status, me);
    } else if (b.action === 'projectDelete') { p = mine(); delete data.items[p.id];
    } else if (b.action === 'projectNote') {
      p = mine();
      if (b.drop) {
        var gone = p.notes.filter(function (n) { return n.id === String(b.drop); })[0];
        if (gone && gone.by !== me) throw fail_('Only the person who wrote a remark can take it back.', 403);
        p.notes = p.notes.filter(function (n) { return n !== gone; });
      } else {
        var note = b.note || { id: 'note-' + now, text: b.text }, text = projText_(note.text, 5000), nid = projId_(note.id, 'remark');
        if (!text) throw fail_('Write the remark first.');
        if (p.notes.length >= PROJ_NOTE_MAX) throw fail_('This project has too many remarks.');
        if (!p.notes.some(function (n) { return n.id === nid; })) p.notes.push({ id: nid, t: now, by: me, text: text });
      }
    } else if (b.action === 'projectTask') {
      p = mine(); quiet = b.op === 'seen' || b.op === 'got';                     // only for this person: nobody else is told
      projTask_(p, b, me, free, known);
    }
    if (p) {
      if (!quiet) { p.updated = now; p.updatedBy = me; }
      file.setContent(JSON.stringify(data));
      apptNotify_(quiet ? [me] : tell.concat(projReaders_(p, accounts)), 'flowproj:');
    }
    var list = Object.keys(data.items).map(function (k) { return data.items[k]; }).filter(sees), shared = [];
    list.forEach(function (q) { shared = shared.concat(q.people); });
    return { ok: true, me: me, free: free, canEdit: canEdit, people: flowPeople_(accounts, s, shared),
      projects: list.map(function (q) { var c = {}; Object.keys(q).forEach(function (k) { if (k !== 'log') c[k] = q[k]; }); return c; }) };
  });
}
