/* WFC Claims inbox: keeps each staff member's clients, quotations and profile the same on every device they sign in on (Flow's sync).
   Added to the inbox's Code.gs. Needs docs/inbox-accounts.gs (it checks the sign-in session with accCheck_).

   In route_, add to `known`:   sync: sync_, syncPing: syncPing_, syncPhotoPut: syncPhotoPut_, syncPhotoGet: syncPhotoGet_
   and to OPEN_ACTIONS:         sync: 1, syncPing: 1, syncPhotoPut: 1, syncPhotoGet: 1          (they check the session token themselves)

   Where things are kept (the marketing account's Drive, script property FLOW_FOLDER_ID):
     Flow data / <email> / data.json          every item of that person, with the time it was last changed (and a "deleted" mark for removed ones)
     Flow data / <email> / p-<id>-front|back  a name card photo
   Newest change wins, item by item: a device sends what it changed, gets back what other devices changed since its last visit.
   Nobody can read or write another person's folder: the folder comes from the session token, never from the request. */

var FLOW_COLLS = { quotes: 1, qclients: 1, qsettings: 1, profile: 1, contacts: 1 };
var FLOW_MAX_DOC = 400000;            // characters for one item
var FLOW_MAX_ITEMS = 3000;            // items in one request

function flowRoot_(props) {
  var rootId = props.getProperty('FLOW_FOLDER_ID'), root = null;
  if (rootId) { try { root = DriveApp.getFolderById(rootId); } catch (e) { root = null; } }
  if (!root) { root = DriveApp.createFolder('Flow data'); props.setProperty('FLOW_FOLDER_ID', root.getId()); }
  return root;
}
/* one shared file in Flow data (projects.json, appointments.json, todos.json), made empty the first time */
function flowFile_(props, name) {
  var root = flowRoot_(props), it = root.getFilesByName(name);
  return it.hasNext() ? it.next() : root.createFile(name, '{"items":{}}', 'application/json');
}
function flowFolder_(props, email) {
  var root = flowRoot_(props), it = root.getFoldersByName(email);
  return it.hasNext() ? it.next() : root.createFolder(email);
}
function flowPhotoDrop_(folder, id, which) {
  (which ? [which] : ['front', 'back']).forEach(function (w) {
    var it = folder.getFilesByName('p-' + id + '-' + w);
    while (it.hasNext()) it.next().setTrashed(true);
  });
}
function flowLocked_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { try { lock.releaseLock(); } catch (e) { /* already released */ } }
}

/* b: { token, since (server time of the last visit, 0 the first time), push: { collection: [{ uid, at, doc | deleted: true }] } }
   -> { ok, cursor, serverNow, pull: { collection: [{ uid, at, doc | deleted: true }] } }
   `since` is compared with >= : two requests in the same millisecond can never hide a change (a device skips what it already has). */
function sync_(b) {
  var props = PropertiesService.getScriptProperties(), s = accCheck_(props, b.token);
  return flowLocked_(function () {
    var folder = flowFolder_(props, s.email), it = folder.getFilesByName('data.json'), file = it.hasNext() ? it.next() : folder.createFile('data.json', '{}', 'application/json');
    var data; try { data = JSON.parse(file.getBlob().getDataAsString()); } catch (e) { data = {}; }
    if (!data || typeof data !== 'object') data = {};
    data.items = data.items || {};
    var now = Date.now(), since = Number(b.since) || 0, push = b.push || {}, accepted = {}, changed = false, n = 0;
    Object.keys(FLOW_COLLS).forEach(function (c) {
      var list = push[c];
      if (!Array.isArray(list)) return;
      var have = data.items[c] || (data.items[c] = {});
      list.forEach(function (x) {
        if (++n > FLOW_MAX_ITEMS) throw fail_('Too many changes in one go.');
        var uid = String((x && x.uid) || '');
        if (!/^[\w.-]{1,64}$/.test(uid)) return;
        var at = Number(x.at) || 0, ex = have[uid];
        if (ex && ex.at >= at) return;                                   // what is stored is newer: the sender gets it back below
        if (x.deleted) {
          have[uid] = { at: at, deleted: true, sat: now };
          if (c === 'contacts') flowPhotoDrop_(folder, uid);
        } else {
          if (x.doc == null || JSON.stringify(x.doc).length > FLOW_MAX_DOC) throw fail_('One item is too big to save.');
          have[uid] = { at: at, doc: x.doc, sat: now };
        }
        accepted[c + '|' + uid] = 1; changed = true;
      });
    });
    if (changed) file.setContent(JSON.stringify(data));
    var pull = {};
    Object.keys(FLOW_COLLS).forEach(function (c) {
      var have = data.items[c] || {}, out = [];
      Object.keys(have).forEach(function (uid) {
        var e = have[uid];
        if (e.sat >= since && !accepted[c + '|' + uid]) out.push(e.deleted ? { uid: uid, at: e.at, deleted: true } : { uid: uid, at: e.at, doc: e.doc });
      });
      pull[c] = out;
    });
    var ver = 0;                                                      // the time of the newest change in this person's data: "has anything changed?" is a comparison of two numbers
    Object.keys(data.items).forEach(function (c) { var h = data.items[c]; Object.keys(h).forEach(function (u) { if (h[u].sat > ver) ver = h[u].sat; }); });
    CacheService.getScriptCache().put('flowver:' + s.email, String(ver), 21600);
    return { ok: true, cursor: now, serverNow: now, pull: pull, ver: String(ver) };
  });
}

/* b: { token } -> { ok, ver }   "has anything changed?", asked every few seconds by every open Flow.
   It reads only the cache: no Drive, no script properties (those have a daily limit that the claims inbox shares), no lock. The session is checked
   with the secret and the account's state kept in the cache (the account state for a minute, so a turned-off account stops pinging within a minute;
   the full sync, which does the real check, refuses it at once). ver '' = the cache was emptied: the device then does a full sync, which fills it again. */
function accFastEmail_(cache, token) {
  var again = function () { return fail_('Please sign in again.', 401); };
  var parts = String(token || '').split('.');
  if (parts.length !== 2) throw again();
  var p;
  try { p = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString(); } catch (e) { throw again(); }
  var secret = cache.get('flow-secret');
  if (!secret) {
    secret = PropertiesService.getScriptProperties().getProperty('SESSION_SECRET');
    if (!secret) throw again();
    cache.put('flow-secret', secret, 21600);
  }
  if (Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(p, secret)) !== parts[1]) throw again();
  var f = p.split('|');
  if (Number(f[1]) < Date.now()) throw again();
  var st = cache.get('flow-acc:' + f[0]);
  if (st == null) {
    var a = accGet_(PropertiesService.getScriptProperties(), f[0]);
    st = a ? a.status + '|' + (a.tv || 1) : 'none';
    cache.put('flow-acc:' + f[0], st, 60);
  }
  if (st !== 'active|' + Number(f[2])) throw again();
  return f[0];
}
function syncPing_(b) {
  var cache = CacheService.getScriptCache(), email = accFastEmail_(cache, b.token), v = cache.get('flowver:' + email);
  return { ok: true, ver: v == null ? '' : v, inv: cache.get('flowinv:' + email) || '', todo: cache.get('flowtodo:' + email) || '', proj: cache.get('flowproj:' + email) || '' };          // the last change to this person's appointments, to-do list and projects
}

function flowPhotoArgs_(b) {
  var id = String(b.id || ''), which = String(b.which || '');
  if (!/^[\w.-]{1,64}$/.test(id) || (which !== 'front' && which !== 'back')) throw fail_('Unknown photo.');
  return { id: id, which: which };
}
function syncPhotoPut_(b) {
  var props = PropertiesService.getScriptProperties(), s = accCheck_(props, b.token), p = flowPhotoArgs_(b);
  var data = String(b.data || '');
  if (!data) throw fail_('No photo.');
  if (data.length > MAX_FILE * 1.4) throw fail_('That photo is too big.');
  var mime = /^image\/(jpeg|png|webp)$/.test(String(b.mime)) ? String(b.mime) : 'image/jpeg';
  return flowLocked_(function () {
    var folder = flowFolder_(props, s.email);
    flowPhotoDrop_(folder, p.id, p.which);
    folder.createFile(Utilities.newBlob(Utilities.base64Decode(data), mime, 'p-' + p.id + '-' + p.which));
    return { ok: true };
  });
}
function syncPhotoGet_(b) {
  var props = PropertiesService.getScriptProperties(), s = accCheck_(props, b.token), p = flowPhotoArgs_(b);
  var it = flowFolder_(props, s.email).getFilesByName('p-' + p.id + '-' + p.which);
  if (!it.hasNext()) throw fail_('No such photo.', 404);
  var blob = it.next().getBlob();
  return { ok: true, mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
}
