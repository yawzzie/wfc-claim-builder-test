/* WFC Claims inbox: the company's projects, shared in Flow (Project management > Projects). Needs docs/inbox-accounts.gs and docs/inbox-sync.gs.

   In route_, add to "known":   projects: projects_, projectSave: projects_, projectDelete: projects_, projectNote: projects_, projectTask: projects_
   and to OPEN_ACTIONS:         projects: 1, projectSave: 1, projectDelete: 1, projectNote: 1, projectTask: 1     (they check the session token themselves)

   Where things are kept: one file, Flow data / projects.json = { items: { <id>: project } }.
   project = { id, name, client, status, meeting, remarks, people: [email], tasks: [{ id, title, who, due, done }], log: [entry], created, createdBy, updated, updatedBy }
   Who may do what:
     an editor (an account whose "pm" is not false; the admin unticks "Can edit projects" on the Flow Admin site) sees and changes every project;
     a person on a project (in "people") sees it, adds notes, and ticks the tasks given to them; nobody else sees it.
   The timeline ("log") is written here, never by the page: who changed what and when, and the notes. Details, tasks and notes are separate actions,
   so a manager saving the details never undoes a task someone ticked meanwhile.
   ponytail: two editors saving the same project's details at once: the later save wins. Add a version check if that ever bites. */

var PROJ_STATUS = ['Planning', 'In progress', 'On hold', 'Done'];
var PROJ_LOG_MAX = 300, PROJ_TASK_MAX = 200;

function projFile_(props) {
  var root = flowRoot_(props), it = root.getFilesByName('projects.json');
  return it.hasNext() ? it.next() : root.createFile('projects.json', '{"items":{}}', 'application/json');
}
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
/* the details the page sent -> clean details; people must be existing accounts */
function projClean_(p, known) {
  p = p || {};
  var name = projText_(p.name, 120);
  if (!name) throw fail_('Enter the project name.');
  var meeting = p.meeting == null || p.meeting === '' ? null : Number(p.meeting);
  if (meeting !== null && !(meeting > 0)) throw fail_('That meeting date is not right.');
  var people = [];
  (Array.isArray(p.people) ? p.people : []).forEach(function (e) { e = accEmail_(e); if (known[e] && people.indexOf(e) < 0) people.push(e); });
  return { id: projId_(p.id, 'project'), name: name, client: projText_(p.client, 120), status: PROJ_STATUS.indexOf(p.status) >= 0 ? p.status : 'Planning',
    meeting: meeting, remarks: projText_(p.remarks, 2000), people: people.slice(0, 200) };
}
/* what changed between the stored project and the new details, as timeline entries */
function projDiff_(was, p, by) {
  if (!was) return projLog_(p, by, { k: 'created' });
  if (was.status !== p.status) projLog_(p, by, { k: 'status', from: was.status, to: p.status });
  if ((was.meeting || null) !== p.meeting) projLog_(p, by, { k: 'meeting', from: was.meeting || null, to: p.meeting });
  var before = was.people || [], added = p.people.filter(function (e) { return before.indexOf(e) < 0; }), removed = before.filter(function (e) { return p.people.indexOf(e) < 0; });
  if (added.length || removed.length) projLog_(p, by, { k: 'people', added: added, removed: removed });
  var fields = ['name', 'client', 'remarks'].filter(function (f) { return (was[f] || '') !== p[f]; });
  if (fields.length) projLog_(p, by, { k: 'edit', fields: fields });
}

/* b: { action: 'projects' }                                    the list
      { action: 'projectSave', project: { id, name, client, status, meeting, remarks, people } }      editors
      { action: 'projectDelete', id }                            editors
      { action: 'projectNote', id, text }                        editors and the people on the project
      { action: 'projectTask', id, op: 'add', task: { id, title, who, due } } | { op: 'remove', taskId }      editors
      { action: 'projectTask', id, op: 'done' | 'undone', taskId }                                          editors and the person the task is for
   -> { ok, canEdit, me, projects: [what this person may see], people: [{ email, name }] of the active accounts } */
function projects_(b) {
  var props = PropertiesService.getScriptProperties(), s = accCheck_(props, b.token), canEdit = s.a.pm !== false, me = s.email;
  if ((b.action === 'projectSave' || b.action === 'projectDelete' || (b.action === 'projectTask' && (b.op === 'add' || b.op === 'remove'))) && !canEdit) {
    throw fail_('Only a project manager can do that. Ask the admin.', 403);
  }
  var sees = function (p) { return canEdit || (p.people || []).indexOf(me) >= 0; };
  return flowLocked_(function () {
    var file = projFile_(props), data = projRead_(file), accounts = accList_(props).filter(function (a) { return a.status === 'active'; });
    var known = {}; accounts.forEach(function (a) { known[a.email] = 1; });
    var mine = function () { var p = data.items[projId_(b.id, 'project')]; if (!p || !sees(p)) throw fail_('That project is gone, or it is not shared with you.', 404); return p; };
    var p, t, i;
    if (b.action === 'projectSave') {
      p = projClean_(b.project, known); var was = data.items[p.id];
      p.tasks = was ? was.tasks || [] : []; p.log = was ? was.log || [] : [];
      p.created = was ? was.created : Date.now(); p.createdBy = was ? was.createdBy : me;
      p.updated = Date.now(); p.updatedBy = me;
      projDiff_(was, p, me);
      data.items[p.id] = p;
    } else if (b.action === 'projectDelete') {
      delete data.items[mine().id];
    } else if (b.action === 'projectNote') {
      p = mine(); var text = projText_(b.text, 2000);
      if (!text) throw fail_('Write the note first.');
      projLog_(p, me, { k: 'note', text: text });
    } else if (b.action === 'projectTask') {
      p = mine(); p.tasks = p.tasks || [];
      if (b.op === 'add') {
        t = b.task || {};
        var title = projText_(t.title, 200), who = accEmail_(t.who), due = String(t.due || '');
        if (!title) throw fail_('Write what needs doing.');
        if (who && !known[who]) throw fail_('That person has no account.');
        if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw fail_('That due date is not right.');
        if (p.tasks.length >= PROJ_TASK_MAX) throw fail_('This project has too many tasks.');
        t = { id: projId_(t.id, 'task'), title: title, who: who, due: due, done: false };
        p.tasks.push(t);
        projLog_(p, me, { k: 'task', what: 'added', title: title, who: who });
        if (who && p.people.indexOf(who) < 0) { p.people.push(who); projLog_(p, me, { k: 'people', added: [who], removed: [] }); }      // so they can see their task
      } else {
        for (i = 0; i < p.tasks.length && p.tasks[i].id !== String(b.taskId); i++);
        t = p.tasks[i];
        if (!t) throw fail_('That task is gone.', 404);
        if (b.op === 'remove') { p.tasks.splice(i, 1); projLog_(p, me, { k: 'task', what: 'removed', title: t.title }); }
        else if (b.op === 'done' || b.op === 'undone') {
          if (!canEdit && t.who !== me) throw fail_('Only the person the task is for, or a project manager, can tick it.', 403);
          if (t.done !== (b.op === 'done')) { t.done = b.op === 'done'; projLog_(p, me, { k: 'task', what: t.done ? 'done' : 'reopened', title: t.title }); }
        } else throw fail_('Unknown task change.');
      }
    }
    if (b.action !== 'projects') file.setContent(JSON.stringify(data));
    var list = Object.keys(data.items).map(function (k) { return data.items[k]; }).filter(sees);
    return { ok: true, canEdit: canEdit, me: me, projects: list, people: accounts.map(function (a) { return { email: a.email, name: a.name }; }) };
  });
}
