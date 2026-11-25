/* Forms section: the form library and a checklist for each client.
   Files are kept in the private "forms" storage bucket. Downloads are
   renamed "Form name_Client name" so they're ready to send. */
(function () {
  'use strict';
  var app, sb, esc, root;
  var BUCKET = 'forms';
  var ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx';
  var MAX_SIZE = 25 * 1024 * 1024;
  var STAGES = [
    { key: 'location', label: 'Step 1: Location secured' },
    { key: 'install', label: 'Step 2: Installation' },
    { key: 'other', label: 'Other forms' }
  ];
  var AUDIENCE = { external: 'Licensee fills in', internal: 'Internal' };

  var templates = [], clients = [], ticks = [];
  var view = 'clients', clientId = null, editId = null, replaceId = null;
  var adding = false, showArchived = false, wired = false, downloadFor = '';
  var $ = function (id) { return document.getElementById(id); };

  function friendly(err) {
    var m = (err && (err.message || err.error)) || String(err);
    if (/form_templates|client_forms|'public\.clients'|Bucket not found/i.test(m)) return 'The Forms section isn\'t set up yet. Run supabase/forms.sql in the Supabase SQL Editor.';
    return app.friendlyError(err);
  }
  function fail(err) { app.toast(friendly(err), true); }
  function check(res) { if (res.error) throw res.error; return res.data; }
  function byId(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
  function when(iso) { return iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'form'; }
  function extOf(name) { var m = /\.([a-z0-9]{1,5})$/i.exec(name || ''); return m ? '.' + m[1].toLowerCase() : ''; }
  // Characters that aren't allowed in file names on Windows or Mac.
  function clean(s) { return String(s || '').replace(/[\\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function fileNameFor(t, who) {
    var c = clean(who);
    return (clean(t.name) || 'Form') + (c ? '_' + c : '') + extOf(t.file_name || t.file_path);
  }
  function guessName(fileName) {
    return fileName.replace(/\.[^.]+$/, '').replace(/\(\d+\)/g, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function tickFor(cid, tid) {
    for (var i = 0; i < ticks.length; i++) if (ticks[i].client_id === cid && ticks[i].template_id === tid) return ticks[i];
    return {};
  }
  function progress(c) {
    var done = 0;
    templates.forEach(function (t) { var k = tickFor(c.id, t.id); if (k.skipped || k.done_at) done++; });
    return { done: done, total: templates.length };
  }

  /* ---------- loading ---------- */
  function open() {
    app = window.PFXApp; sb = app.sb; esc = app.esc; root = $('formsRoot');
    if (!wired) wire();
    root.innerHTML = '<div class="empty">Loading…</div>';
    Promise.all([
      sb.from('form_templates').select('*').order('created_at'),
      sb.from('clients').select('*').order('created_at', { ascending: false }),
      sb.from('client_forms').select('*')
    ]).then(function (r) {
      templates = check(r[0]) || []; clients = check(r[1]) || []; ticks = check(r[2]) || [];
      if (clientId && !byId(clients, clientId)) clientId = null;
      render();
    }).catch(function (err) { root.innerHTML = '<div class="empty">' + esc(friendly(err)) + '</div>'; });
  }

  /* ---------- page ---------- */
  function render() {
    var tab = function (key, label) { return '<button class="ws-tab' + (view === key ? ' active' : '') + '" data-tab="' + key + '">' + label + '</button>'; };
    var c = view === 'clients' && clientId ? byId(clients, clientId) : null;
    root.innerHTML =
      '<div class="page-top"><div><h1>Forms</h1><p>Download forms named for each client, and tick them off as they go out and come back.</p></div></div>' +
      '<div class="ws-tabs">' + tab('clients', 'Clients') + tab('library', 'Form library') + '</div>' +
      (view === 'library' ? libraryHtml() : c ? clientHtml(c) : clientListHtml());
  }

  function pill(t) {
    return '<span class="pill ' + (t.audience === 'external' ? 'ext' : 'int') + '">' + AUDIENCE[t.audience] + '</span>';
  }
  function groups(rowHtml) {
    return STAGES.map(function (s) {
      var list = templates.filter(function (t) { return t.stage === s.key; });
      if (!list.length) return '';
      return '<h2 class="fm-stage">' + esc(s.label) + '</h2><div class="fm-list">' + list.map(rowHtml).join('') + '</div>';
    }).join('');
  }

  function clientListHtml() {
    var list = clients.filter(function (c) { return !!c.archived === showArchived; });
    var archived = clients.filter(function (c) { return c.archived; }).length;
    var h = '<form class="fm-new" data-form="client">' +
      '<input class="input" id="fmNewName" placeholder="Client name, e.g. Client A" maxlength="120" required aria-label="Client name">' +
      '<input class="input" id="fmNewLoc" placeholder="Location (optional)" maxlength="160" aria-label="Location">' +
      '<button class="btn btn-red" type="submit">+ Add client</button></form>';
    if (!templates.length) h += '<div class="msg info fm-note">Add your forms in the <b>Form library</b> tab first. Each client gets a checklist of every form there.</div>';
    h += '<div class="fm-list">' + (list.length ? list.map(function (c) {
      var p = progress(c), pct = p.total ? Math.round(p.done / p.total * 100) : 0;
      return '<div class="fm-row"><div><h3>' + esc(c.name) + '</h3><div class="meta">' +
        (c.location ? '<span>' + esc(c.location) + '</span>' : '') +
        '<span>' + p.done + ' of ' + p.total + ' done</span><span class="fm-bar"><i style="width:' + pct + '%"></i></span>' +
        (p.total && p.done === p.total ? '<span class="pill published">All done</span>' : '') +
        '</div></div><div class="actions"><button class="btn btn-sm" data-act="open" data-id="' + c.id + '">Open checklist</button></div></div>';
    }).join('') : '<div class="empty">' + (showArchived ? 'No archived clients.' : 'No clients yet. Add one above.') + '</div>') + '</div>';
    if (archived || showArchived) h += '<button class="btn btn-ghost btn-sm fm-more" data-act="archived">' + (showArchived ? '← Current clients' : 'Archived clients (' + archived + ')') + '</button>';
    return h;
  }

  function tickBox(t, k, field, label) {
    var on = !!k[field + '_at'];
    return '<label class="fm-tick"><span><input type="checkbox" data-tick="' + field + '" data-t="' + t.id + '"' + (on ? ' checked' : '') + '>' + label + '</span>' +
      (on ? '<small>' + esc(when(k[field + '_at'])) + (k[field + '_by'] ? ' · ' + esc(k[field + '_by'].split('@')[0]) : '') + '</small>' : '') + '</label>';
  }
  function clientHtml(c) {
    var p = progress(c);
    var h = '<button class="btn btn-ghost fm-back" data-act="back">← All clients</button>' +
      '<div class="fm-head"><div><h2>' + esc(c.name) + (c.archived ? ' <span class="pill draft">Archived</span>' : '') + '</h2>' +
      '<p>' + (c.location ? esc(c.location) + ' · ' : '') + p.done + ' of ' + p.total + ' done. Downloads are named <b>Form name_' + esc(clean(c.name)) + '</b>.</p></div>' +
      '<div class="actions"><button class="btn btn-sm" data-act="rename">Edit name</button>' +
      '<button class="btn btn-sm" data-act="archive">' + (c.archived ? 'Unarchive' : 'Archive') + '</button>' +
      '<button class="btn btn-sm btn-ghost btn-danger" data-act="delclient">Delete</button></div></div>';
    if (!templates.length) return h + '<div class="empty">No forms yet. Add them in the Form library tab.</div>';
    return h + groups(function (t) {
      var k = tickFor(c.id, t.id), ext = t.audience === 'external';
      var ticksHtml = k.skipped ? '' : (ext ? tickBox(t, k, 'sent', 'Sent') : '') + tickBox(t, k, 'done', ext ? 'Returned' : 'Done');
      return '<div class="fm-row' + (k.skipped ? ' skipped' : '') + '"><div><h3>' + esc(t.name) + '</h3><div class="meta">' + pill(t) +
        (k.skipped ? '<span>Not needed for this client</span>' : '') + '</div></div>' +
        '<div class="actions">' + ticksHtml +
        '<button class="btn btn-sm" data-act="download" data-t="' + t.id + '">Download</button>' +
        '<button class="btn btn-sm btn-ghost" data-act="skip" data-t="' + t.id + '">' + (k.skipped ? 'Needed' : 'Not needed') + '</button></div></div>';
    });
  }

  function select(id, options, value) {
    return '<select id="' + id + '">' + options.map(function (o) {
      return '<option value="' + o[0] + '"' + (o[0] === value ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('') + '</select>';
  }
  function audienceSelect(id, v) { return select(id, [['external', AUDIENCE.external], ['internal', AUDIENCE.internal]], v); }
  function stageSelect(id, v) { return select(id, STAGES.map(function (s) { return [s.key, s.label]; }), v); }

  function libraryHtml() {
    var h = '<div class="fm-tools"><div class="field"><label for="fmFor">Client name for downloads</label>' +
      '<input type="text" id="fmFor" maxlength="120" placeholder="e.g. Client A" value="' + esc(downloadFor) + '">' +
      '<div class="hint">Files download as <b>Form name_Client name</b>. Leave blank for a clean copy.</div></div>' +
      '<button class="btn btn-red" data-act="add">+ Add form</button></div>';
    if (adding) {
      h += '<form class="fm-panel" data-form="template"><div class="fm-grid">' +
        '<div class="field"><label for="fmAddFile">File (PDF, Word or Excel, up to 25 MB)</label><input type="file" id="fmAddFile" accept="' + ACCEPT + '" required></div>' +
        '<div class="field"><label for="fmAddName">Form name</label><input type="text" id="fmAddName" maxlength="120" required placeholder="e.g. Installation Form"></div>' +
        '<div class="field"><label for="fmAddAud">Who fills it in</label>' + audienceSelect('fmAddAud', 'external') + '</div>' +
        '<div class="field"><label for="fmAddStage">Step</label>' + stageSelect('fmAddStage', 'location') + '</div></div>' +
        '<div class="actions"><button class="btn btn-red" type="submit" id="fmAddBtn">Upload</button><button class="btn btn-ghost" type="button" data-act="cancel">Cancel</button></div></form>';
    }
    if (!templates.length && !adding) h += '<div class="empty">No forms yet. Click <b>+ Add form</b> to upload the first one.</div>';
    h += groups(function (t) {
      if (t.id === editId) {
        return '<form class="fm-row fm-edit" data-form="edit">' +
          '<div class="field"><label for="fmEditName">Form name</label><input type="text" id="fmEditName" maxlength="120" required value="' + esc(t.name) + '"></div>' +
          '<div class="field"><label for="fmEditAud">Who fills it in</label>' + audienceSelect('fmEditAud', t.audience) + '</div>' +
          '<div class="field"><label for="fmEditStage">Step</label>' + stageSelect('fmEditStage', t.stage) + '</div>' +
          '<div class="actions"><button class="btn btn-red btn-sm" type="submit">Save</button><button class="btn btn-ghost btn-sm" type="button" data-act="cancel">Cancel</button></div></form>';
      }
      return '<div class="fm-row"><div><h3>' + esc(t.name) + '</h3><div class="meta">' + pill(t) + '<span>' + esc(t.file_name) + '</span></div></div>' +
        '<div class="actions"><button class="btn btn-sm" data-act="download" data-t="' + t.id + '">Download</button>' +
        '<button class="btn btn-sm btn-ghost" data-act="edit" data-t="' + t.id + '">Edit</button>' +
        '<button class="btn btn-sm btn-ghost" data-act="replace" data-t="' + t.id + '">Replace file</button>' +
        '<button class="btn btn-sm btn-ghost btn-danger" data-act="deltemplate" data-t="' + t.id + '">Delete</button></div></div>';
    });
    return h + '<input type="file" id="fmReplace" accept="' + ACCEPT + '" hidden>';
  }

  /* ---------- actions ---------- */
  function download(t, who, btn) {
    btn.disabled = true;
    sb.storage.from(BUCKET).download(t.file_path).then(function (res) {
      var url = URL.createObjectURL(check(res));
      var a = document.createElement('a');
      a.href = url; a.download = fileNameFor(t, who);
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    }).catch(fail).finally(function () { btn.disabled = false; });
  }

  function setTick(cid, tid, field, on) {
    var row = { client_id: cid, template_id: tid };
    if (field === 'skipped') row.skipped = on;
    else {
      row[field + '_at'] = on ? new Date().toISOString() : null;
      row[field + '_by'] = on ? app.user().email : null;
    }
    sb.from('client_forms').upsert(row, { onConflict: 'client_id,template_id' }).select().single().then(function (res) {
      var saved = check(res);
      ticks = ticks.filter(function (k) { return !(k.client_id === cid && k.template_id === tid); }).concat([saved]);
      render();
    }).catch(function (err) { fail(err); render(); });
  }

  function addClient() {
    var name = $('fmNewName').value.trim(), location = $('fmNewLoc').value.trim();
    if (!name) return;
    sb.from('clients').insert({ name: name, location: location }).select().single().then(function (res) {
      var c = check(res);
      clients.unshift(c); clientId = c.id; render(); window.scrollTo(0, 0);
    }).catch(fail);
  }

  function uploadFile(file, name) {
    if (file.size > MAX_SIZE) return Promise.reject(new Error('That file is over 25 MB. Please use a smaller one.'));
    var path = 'templates/' + Date.now().toString(36) + '-' + slug(name) + extOf(file.name);
    return sb.storage.from(BUCKET).upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false })
      .then(function (res) { check(res); return path; });
  }

  function addTemplate() {
    var file = $('fmAddFile').files[0], name = $('fmAddName').value.trim();
    if (!file || !name) return;
    var btn = $('fmAddBtn'), path = null;
    btn.disabled = true; btn.textContent = 'Uploading…';
    uploadFile(file, name).then(function (p) {
      path = p;
      return sb.from('form_templates').insert({ name: name, audience: $('fmAddAud').value, stage: $('fmAddStage').value, file_path: p, file_name: file.name }).select().single();
    }).then(function (res) {
      templates.push(check(res)); adding = false; render(); app.toast('Form added.');
    }).catch(function (err) {
      if (path) sb.storage.from(BUCKET).remove([path]);
      fail(err); btn.disabled = false; btn.textContent = 'Upload';
    });
  }

  function replaceFile(t, file) {
    app.toast('Uploading…');
    var old = t.file_path;
    uploadFile(file, t.name).then(function (path) {
      return sb.from('form_templates').update({ file_path: path, file_name: file.name }).eq('id', t.id).select().single();
    }).then(function (res) {
      var saved = check(res);
      templates = templates.map(function (x) { return x.id === t.id ? saved : x; });
      sb.storage.from(BUCKET).remove([old]);
      render(); app.toast('File replaced. Checklists are unchanged.');
    }).catch(fail);
  }

  function saveEdit() {
    var t = byId(templates, editId);
    sb.from('form_templates').update({ name: $('fmEditName').value.trim(), audience: $('fmEditAud').value, stage: $('fmEditStage').value })
      .eq('id', t.id).select().single().then(function (res) {
        var saved = check(res);
        templates = templates.map(function (x) { return x.id === t.id ? saved : x; });
        editId = null; render();
      }).catch(fail);
  }

  function deleteTemplate(t) {
    if (!confirm('Delete "' + t.name + '"? It will also be removed from every client\'s checklist. This can\'t be undone.')) return;
    sb.from('form_templates').delete().eq('id', t.id).then(function (res) {
      check(res);
      sb.storage.from(BUCKET).remove([t.file_path]);
      templates = templates.filter(function (x) { return x.id !== t.id; });
      ticks = ticks.filter(function (k) { return k.template_id !== t.id; });
      render(); app.toast('Form deleted.');
    }).catch(fail);
  }

  function updateClient(c, patch) {
    sb.from('clients').update(patch).eq('id', c.id).select().single().then(function (res) {
      var saved = check(res);
      clients = clients.map(function (x) { return x.id === c.id ? saved : x; });
      render();
    }).catch(fail);
  }

  function deleteClient(c) {
    if (!confirm('Delete "' + c.name + '" and its checklist? This can\'t be undone. Archive it instead if you might need it.')) return;
    sb.from('clients').delete().eq('id', c.id).then(function (res) {
      check(res);
      clients = clients.filter(function (x) { return x.id !== c.id; });
      ticks = ticks.filter(function (k) { return k.client_id !== c.id; });
      clientId = null; render(); app.toast('Client deleted.');
    }).catch(fail);
  }

  function wire() {
    wired = true;
    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act],[data-tab]');
      if (!b || !root.contains(b)) return;
      if (b.dataset.tab) { view = b.dataset.tab; clientId = null; editId = null; adding = false; render(); return; }
      var t = byId(templates, b.dataset.t), c = byId(clients, clientId);
      switch (b.dataset.act) {
        case 'open': clientId = b.dataset.id; render(); window.scrollTo(0, 0); break;
        case 'back': clientId = null; render(); break;
        case 'archived': showArchived = !showArchived; render(); break;
        case 'download': download(t, view === 'library' ? downloadFor : c && c.name, b); break;
        case 'skip': setTick(c.id, t.id, 'skipped', !tickFor(c.id, t.id).skipped); break;
        case 'rename':
          var name = prompt('Client name (used in download file names):', c.name);
          var loc = name === null ? null : prompt('Location (optional):', c.location || '');
          if (name !== null && name.trim()) updateClient(c, { name: name.trim(), location: (loc || '').trim() });
          break;
        case 'archive': updateClient(c, { archived: !c.archived }); break;
        case 'delclient': deleteClient(c); break;
        case 'add': adding = true; editId = null; render(); $('fmAddFile').focus(); break;
        case 'cancel': adding = false; editId = null; render(); break;
        case 'edit': editId = t.id; adding = false; render(); $('fmEditName').focus(); break;
        case 'replace': replaceId = t.id; $('fmReplace').click(); break;
        case 'deltemplate': deleteTemplate(t); break;
      }
    });
    root.addEventListener('change', function (e) {
      var el = e.target;
      if (el.dataset.tick) setTick(clientId, el.dataset.t, el.dataset.tick, el.checked);
      else if (el.id === 'fmAddFile' && el.files[0] && !$('fmAddName').value.trim()) $('fmAddName').value = guessName(el.files[0].name);
      else if (el.id === 'fmReplace' && el.files[0]) { var file = el.files[0]; el.value = ''; replaceFile(byId(templates, replaceId), file); }
    });
    root.addEventListener('input', function (e) { if (e.target.id === 'fmFor') downloadFor = e.target.value; });
    root.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target.dataset.form;
      if (f === 'client') addClient();
      else if (f === 'template') addTemplate();
      else if (f === 'edit') saveEdit();
    });
  }

  window.PFXForms = { open: open };
})();
