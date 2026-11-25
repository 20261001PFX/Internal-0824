/* Forms section: the form library with page previews. Files are kept in the
   private "forms" storage bucket. Downloading asks for an optional client
   name and saves the file as "Form name_Client name". */
(function () {
  'use strict';
  var app, sb, esc, root;
  var BUCKET = 'forms';
  var ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx';
  var MAX_SIZE = 25 * 1024 * 1024;
  var AUDIENCE = { external: 'For licensees', internal: 'Internal' };
  var PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
  var PDFJS_SRI = 'sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e';

  var templates = [];
  var editId = null, replaceId = null, adding = false, wired = false, lastClient = '';
  var files = {}, thumbs = {}, pdfjs = null;
  var $ = function (id) { return document.getElementById(id); };

  function friendly(err) {
    var m = (err && (err.message || err.error)) || String(err);
    if (/form_templates|Bucket not found/i.test(m)) return 'The Forms section isn\'t set up yet. Run supabase/forms.sql in the Supabase SQL Editor.';
    return app.friendlyError(err);
  }
  function fail(err) { app.toast(friendly(err), true); }
  function check(res) { if (res.error) throw res.error; return res.data; }
  function byId(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
  function when(iso) { return iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'form'; }
  function extOf(name) { var m = /\.([a-z0-9]{1,5})$/i.exec(name || ''); return m ? '.' + m[1].toLowerCase() : ''; }
  function isPdf(t) { return extOf(t.file_name || t.file_path) === '.pdf'; }
  // Characters that aren't allowed in file names on Windows or Mac.
  function clean(s) { return String(s || '').replace(/[\\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function fileNameFor(t, who) {
    var c = clean(who);
    return (clean(t.name) || 'Form') + (c ? '_' + c : '') + extOf(t.file_name || t.file_path);
  }
  function guessName(fileName) {
    return fileName.replace(/\.[^.]+$/, '').replace(/\(\d+\)/g, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  /* ---------- files and previews ---------- */
  function fileBlob(t) {
    if (!files[t.file_path]) {
      files[t.file_path] = sb.storage.from(BUCKET).download(t.file_path).then(check);
      files[t.file_path].catch(function () { delete files[t.file_path]; });
    }
    return files[t.file_path];
  }
  function loadPdfjs() {
    if (!pdfjs) {
      pdfjs = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = PDFJS + 'pdf.min.js'; s.integrity = PDFJS_SRI; s.crossOrigin = 'anonymous';
        s.onload = function () { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; resolve(window.pdfjsLib); };
        s.onerror = function () { pdfjs = null; reject(new Error('The preview tool couldn\'t load. Check your connection and try again.')); };
        document.head.appendChild(s);
      });
    }
    return pdfjs;
  }
  function openPdf(t) {
    return Promise.all([loadPdfjs(), fileBlob(t).then(function (b) { return b.arrayBuffer(); })]).then(function (r) {
      return r[0].getDocument({ data: r[1], isEvalSupported: false }).promise;
    });
  }
  function renderPage(doc, n, width) {
    return doc.getPage(n).then(function (page) {
      var base = page.getViewport({ scale: 1 });
      var vp = page.getViewport({ scale: width / base.width * (window.devicePixelRatio || 1) });
      var canvas = document.createElement('canvas');
      canvas.width = vp.width; canvas.height = vp.height;
      return page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise.then(function () { return canvas; });
    });
  }
  function thumbFor(t) {
    if (!thumbs[t.file_path]) {
      thumbs[t.file_path] = openPdf(t).then(function (doc) {
        return renderPage(doc, 1, 360).then(function (c) { doc.destroy(); return c.toDataURL('image/png'); });
      });
      thumbs[t.file_path].catch(function () { delete thumbs[t.file_path]; });
    }
    return thumbs[t.file_path];
  }
  function fillThumbs() {
    root.querySelectorAll('.fm-thumb[data-t]').forEach(function (el) {
      var t = byId(templates, el.dataset.t);
      if (!t || !isPdf(t)) return;
      thumbFor(t).then(function (src) {
        if (!el.isConnected) return;
        el.innerHTML = '<img alt="" src="' + src + '">';
      }).catch(function () { if (el.isConnected) el.innerHTML = '<span>Preview unavailable</span>'; });
    });
  }
  function preview(t) {
    var pv = document.createElement('div');
    pv.className = 'pv';
    pv.innerHTML = '<div class="pv-card fm-pv"><div class="pv-top"><b>' + esc(t.name) + '</b><span class="actions">' +
      '<button class="btn btn-sm" type="button" data-pv="download">Download</button><button class="btn btn-sm" type="button" data-pv="close">Close</button></span></div>' +
      '<div class="fm-pages"><div class="empty">Loading preview…</div></div></div>';
    function close() { pv.remove(); document.removeEventListener('keydown', onKey); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    pv.addEventListener('click', function (e) {
      var b = e.target.closest('[data-pv]');
      if (e.target === pv || (b && b.dataset.pv === 'close')) close();
      else if (b && b.dataset.pv === 'download') askAndDownload(t);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(pv);
    var pages = pv.querySelector('.fm-pages');
    if (!isPdf(t)) { pages.innerHTML = '<div class="empty">Previews work for PDFs. Download this file to open it.</div>'; return; }
    openPdf(t).then(function (doc) {
      var width = Math.min(860, pages.clientWidth || 860), n = 0;
      pages.innerHTML = '';
      (function next() {
        if (++n > doc.numPages || !pv.isConnected) { doc.destroy(); return; }
        renderPage(doc, n, width).then(function (c) { pages.appendChild(c); next(); });
      })();
    }).catch(function (err) { pages.innerHTML = '<div class="empty">' + esc(friendly(err)) + '</div>'; });
  }

  /* ---------- loading ---------- */
  function open() {
    app = window.PFXApp; sb = app.sb; esc = app.esc; root = $('formsRoot');
    if (!wired) wire();
    root.innerHTML = '<div class="empty">Loading…</div>';
    sb.from('form_templates').select('*').order('created_at').then(function (res) {
      templates = check(res) || [];
      render();
    }).catch(function (err) { root.innerHTML = '<div class="empty">' + esc(friendly(err)) + '</div>'; });
  }

  /* ---------- page ---------- */
  function render() {
    root.innerHTML =
      '<div class="page-top"><div><h1>Forms</h1><p>Preview a form, then download it named for your client.</p></div>' +
      '<div class="actions"><button class="btn btn-red" data-act="add">+ Add form</button></div></div>' + libraryHtml();
    fillThumbs();
  }

  function thumbHtml(t) {
    return '<button type="button" class="fm-thumb" data-act="preview" data-t="' + t.id + '" aria-label="Preview ' + esc(t.name) + '">' +
      '<span>' + (isPdf(t) ? 'Loading preview…' : esc(extOf(t.file_name).slice(1).toUpperCase() || 'FILE')) + '</span></button>';
  }
  function audienceSelect(id, v) {
    return '<select id="' + id + '">' + Object.keys(AUDIENCE).map(function (k) {
      return '<option value="' + k + '"' + (k === v ? ' selected' : '') + '>' + AUDIENCE[k] + '</option>';
    }).join('') + '</select>';
  }

  function libraryHtml() {
    var h = '';
    if (adding) {
      h += '<form class="fm-panel" data-form="template"><div class="fm-grid">' +
        '<div class="field"><label for="fmAddFile">File (PDF, Word or Excel, up to 25 MB)</label><input type="file" id="fmAddFile" accept="' + ACCEPT + '" required></div>' +
        '<div class="field"><label for="fmAddName">Form name</label><input type="text" id="fmAddName" maxlength="120" required placeholder="e.g. Installation Form"></div>' +
        '<div class="field"><label for="fmAddAud">Who fills it in</label>' + audienceSelect('fmAddAud', 'external') + '</div></div>' +
        '<div class="actions"><button class="btn btn-red" type="submit" id="fmAddBtn">Upload</button><button class="btn btn-ghost" type="button" data-act="cancel">Cancel</button></div></form>';
    }
    if (!templates.length) return h + (adding ? '' : '<div class="empty">No forms yet. Click <b>+ Add form</b> to upload the first one.</div>');
    var card = function (t) {
      if (t.id === editId) {
        return '<form class="fm-card" data-form="edit">' + thumbHtml(t) + '<div class="fm-card-body">' +
          '<div class="field"><label for="fmEditName">Form name</label><input type="text" id="fmEditName" maxlength="120" required value="' + esc(t.name) + '"></div>' +
          '<div class="field"><label for="fmEditAud">Who fills it in</label>' + audienceSelect('fmEditAud', t.audience) + '</div>' +
          '<div class="actions"><button class="btn btn-red btn-sm" type="submit">Save</button><button class="btn btn-ghost btn-sm" type="button" data-act="cancel">Cancel</button></div></div></form>';
      }
      return '<div class="fm-card">' + thumbHtml(t) + '<div class="fm-card-body"><h3>' + esc(t.name) + '</h3>' +
        '<div class="actions"><button class="btn btn-sm btn-red" data-act="download" data-t="' + t.id + '">Download</button>' +
        '<button class="btn btn-sm" data-act="preview" data-t="' + t.id + '">Preview</button></div>' +
        '<div class="fm-card-more"><button class="link-btn" data-act="edit" data-t="' + t.id + '">Edit</button>' +
        '<button class="link-btn" data-act="replace" data-t="' + t.id + '">Replace file</button>' +
        '<button class="link-btn danger" data-act="deltemplate" data-t="' + t.id + '">Delete</button></div></div></div>';
    };
    Object.keys(AUDIENCE).forEach(function (k) {
      var list = templates.filter(function (t) { return t.audience === k; });
      h += '<p class="fm-eyebrow">' + AUDIENCE[k] + '</p>' + (list.length ? '<div class="fm-cards">' + list.map(card).join('') + '</div>'
        : '<div class="fm-none">No ' + (k === 'external' ? 'licensee' : 'internal') + ' forms yet.</div>');
    });
    return h + '<input type="file" id="fmReplace" accept="' + ACCEPT + '" hidden>';
  }

  /* ---------- actions ---------- */
  // Asks for the client's name (optional) before downloading.
  function askAndDownload(t) {
    var box = document.createElement('div');
    box.className = 'pv fm-ask';
    box.innerHTML = '<form class="pv-card"><h2>Download ' + esc(t.name) + '</h2>' +
      '<div class="field"><label for="fmWho">Client name <span class="fm-opt">(optional)</span></label>' +
      '<input type="text" id="fmWho" maxlength="120" placeholder="e.g. Client A" autocomplete="off" value="' + esc(lastClient) + '">' +
      '<div class="hint" id="fmWhoName"></div></div>' +
      '<div class="actions"><button class="btn btn-red" type="submit">Download</button><button class="btn btn-ghost" type="button" data-ask="cancel">Cancel</button></div></form>';
    var input = box.querySelector('#fmWho'), hint = box.querySelector('#fmWhoName');
    function show() { hint.textContent = 'Saves as ' + fileNameFor(t, input.value); }
    function close() { box.remove(); document.removeEventListener('keydown', onKey); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    input.addEventListener('input', show);
    box.addEventListener('click', function (e) { if (e.target === box || e.target.closest('[data-ask=cancel]')) close(); });
    box.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      lastClient = input.value.trim();
      var btn = box.querySelector('[type=submit]');
      download(t, lastClient, btn).then(close);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(box);
    show(); input.focus(); input.select();
  }

  function download(t, who, btn) {
    btn.disabled = true;
    return fileBlob(t).then(function (blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = fileNameFor(t, who);
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    }).catch(fail).finally(function () { btn.disabled = false; });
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
      return sb.from('form_templates').insert({ name: name, audience: $('fmAddAud').value, file_path: p, file_name: file.name }).select().single();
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
      delete files[old]; delete thumbs[old];
      sb.storage.from(BUCKET).remove([old]);
      render(); app.toast('File replaced.');
    }).catch(fail);
  }

  function saveEdit() {
    var t = byId(templates, editId);
    sb.from('form_templates').update({ name: $('fmEditName').value.trim(), audience: $('fmEditAud').value })
      .eq('id', t.id).select().single().then(function (res) {
        var saved = check(res);
        templates = templates.map(function (x) { return x.id === t.id ? saved : x; });
        editId = null; render();
      }).catch(fail);
  }

  function deleteTemplate(t) {
    if (!confirm('Delete "' + t.name + '"? This can\'t be undone.')) return;
    sb.from('form_templates').delete().eq('id', t.id).then(function (res) {
      check(res);
      sb.storage.from(BUCKET).remove([t.file_path]);
      templates = templates.filter(function (x) { return x.id !== t.id; });
      render(); app.toast('Form deleted.');
    }).catch(fail);
  }

  function wire() {
    wired = true;
    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b || !root.contains(b)) return;
      e.preventDefault();
      var t = byId(templates, b.dataset.t);
      switch (b.dataset.act) {
        case 'preview': preview(t); break;
        case 'download': askAndDownload(t); break;
        case 'add': adding = true; editId = null; render(); $('fmAddFile').focus(); break;
        case 'cancel': adding = false; editId = null; render(); break;
        case 'edit': editId = t.id; adding = false; render(); $('fmEditName').focus(); break;
        case 'replace': replaceId = t.id; $('fmReplace').click(); break;
        case 'deltemplate': deleteTemplate(t); break;
      }
    });
    root.addEventListener('change', function (e) {
      var el = e.target;
      if (el.id === 'fmAddFile' && el.files[0] && !$('fmAddName').value.trim()) $('fmAddName').value = guessName(el.files[0].name);
      else if (el.id === 'fmReplace' && el.files[0]) { var file = el.files[0]; el.value = ''; replaceFile(byId(templates, replaceId), file); }
    });
    root.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target.dataset.form;
      if (f === 'template') addTemplate();
      else if (f === 'edit') saveEdit();
    });
  }

  window.PFXForms = { open: open };
})();
