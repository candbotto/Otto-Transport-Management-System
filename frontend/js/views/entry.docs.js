import { h, mount, formatDateTime } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { toast } from './expense.parts.js';

/**
 * Documents box for the Maintenance, Overtime, Cleaning and Food forms (28 Dec 2026).
 * Each file uploads as soon as it is chosen (photos are made smaller first); Save sends the list with the entry.
 * New entries: the required types must be attached before Save. Editing: existing files are shown, more can be added.
 *
 *   const docs = docsBox('food', { entryId });   form.append(docs.el)
 *   docs.missing() → labels still needed · docs.busy() → an upload is running · docs.documents() → tokens
 *   docs.linkTo(entryId) → adds the new files to a saved entry (editing)
 */
const typeCache = new Map();
async function typesOf(module) {
  if (!typeCache.has(module)) typeCache.set(module, api.get(`/api/v1/entry-docs/types/${module}`).catch((e) => { typeCache.delete(module); throw e; }));
  return typeCache.get(module);
}

const fmtSize = (kb) => (kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb || 0} KB`);
const asBase64 = (file) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).replace(/^data:[^,]*,/, '')); fr.onerror = () => rej(new Error('Could not read the file')); fr.readAsDataURL(file); });
const guessMime = (f) => f.type || ({ csv: 'text/csv', kml: 'application/vnd.google-earth.kml+xml', gpx: 'application/gpx+xml', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel', pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }[(f.name.split('.').pop() || '').toLowerCase()] || '');

/** Photos are made smaller in the browser (longest side 2000 px) so they upload fast and stay readable. */
export async function shrink(file) {
  if (!/^image\/(jpeg|png|webp)$/i.test(file.type) || file.size < 1.5 * 1024 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82));
    return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, '.jpg'), { type: 'image/jpeg' }) : file;
  } catch { return file; }
}

/** Opens (new tab) or downloads an attached document. */
export async function openDoc(docId, name, download, btn) {
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Opening…'; }
  const win = download ? null : window.open('', '_blank');
  try {
    const blob = await api.blob(`/api/v1/entry-docs/file/${encodeURIComponent(docId)}`);
    const url = URL.createObjectURL(blob);
    if (download || !win) { const a = h('a', { href: url, download: name || 'document' }); document.body.appendChild(a); a.click(); a.remove(); } else win.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) { if (win) win.close(); toast(err.message, 'bad'); } finally { if (btn) { btn.disabled = false; btn.textContent = label; } }
}

/** View / Download buttons for one saved document. */
export function docButtons(d) {
  return [
    h('button', { class: 'btn small', type: 'button', onclick: (e) => openDoc(d.id, d.name, false, e.currentTarget) }, 'View'),
    h('button', { class: 'btn small', type: 'button', onclick: (e) => openDoc(d.id, d.name, true, e.currentTarget) }, 'Download'),
  ];
}

export function docsBox(module, { entryId = null, title = 'Documents' } = {}) {
  const editing = Boolean(entryId);
  const state = { types: [], existing: [], added: [], uploading: 0, error: '' };
  const el = h('fieldset', { class: 'wide docs-box' }, h('legend', {}, title), h('p', { class: 's' }, 'Loading…'));

  function draw() {
    const rows = state.types.map((t) => {
      const have = state.existing.filter((d) => d.type === t.type);
      const added = state.added.filter((d) => d.type === t.type);
      const ok = have.length || added.length;
      const input = h('input', { type: 'file', hidden: true, multiple: true,
        accept: t.type === 'gps' ? 'image/*,application/pdf,.csv,.xls,.xlsx,.kml,.gpx' : 'image/*,application/pdf',
        onchange: async (e) => { const list = [...e.target.files]; e.target.value = ''; for (const f of list) await upload(t, f); } });
      const pill = t.required ? (ok ? h('span', { class: 'pill good' }, 'Attached') : h('span', { class: 'pill bad' }, editing ? 'Missing' : 'Required')) : h('span', { class: 'pill muted' }, 'If available');
      return h('div', { class: 'docs-row' },
        h('div', { class: 'docs-head' }, h('b', {}, t.label), ' ', pill),
        h('div', { class: 'docs-files' },
          have.map((d) => h('div', { class: 'doc-file' }, h('span', { class: 'doc-name' }, d.name), h('small', { class: 's' }, ` · ${fmtSize(d.sizeKb)} · ${formatDateTime(d.at)}`), ' ', docButtons(d))),
          added.map((d) => h('div', { class: 'doc-file new' }, h('span', { class: 'doc-name' }, d.name), h('small', { class: 's' }, ` · ${fmtSize(d.sizeKb)} · ready`), ' ',
            h('button', { class: 'btn small', type: 'button', title: 'Take this file off before saving', onclick: () => { state.added = state.added.filter((x) => x !== d); draw(); } }, 'Remove')))),
        h('div', { class: 'docs-add' }, input, h('button', { class: `btn small${t.required && !ok ? ' primary' : ''}`, type: 'button', onclick: () => input.click() }, ok ? '+ Add another' : '+ Attach')));
    });
    mount(el, h('legend', {}, title),
      h('p', { class: 's' }, editing ? 'Add any missing copy – photo or PDF, up to 10 MB each.' : 'Attach the copies before saving – photo or PDF, up to 10 MB each. Large photos are made smaller automatically.'),
      rows,
      state.uploading ? h('p', { class: 'status' }, `Uploading ${state.uploading} file(s)…`) : null,
      state.error ? h('p', { class: 'status error' }, state.error) : null);
  }

  async function upload(t, file) {
    state.uploading += 1; state.error = ''; draw();
    try {
      const small = await shrink(file);
      if (small.size > 10 * 1024 * 1024) throw new Error(`${file.name} is larger than 10 MB`);
      const token = await api.post('/api/v1/entry-docs/upload', { module, type: t.type, fileName: small.name, mimeType: guessMime(small), data: await asBase64(small) });
      state.added.push(token);
    } catch (err) { state.error = err.message; } finally { state.uploading -= 1; draw(); }
  }

  (async () => {
    try {
      state.types = await typesOf(module);
      if (editing) state.existing = await api.get(`/api/v1/entry-docs/${module}/${encodeURIComponent(entryId)}`).catch(() => []);
    } catch (err) { state.error = err.message; }
    draw();
  })();

  return {
    el,
    busy: () => state.uploading > 0,
    missing: () => state.types.filter((t) => t.required && !state.existing.some((d) => d.type === t.type) && !state.added.some((d) => d.type === t.type)).map((t) => t.label),
    documents: () => state.added.slice(),
    async linkTo(id) {
      if (!state.added.length) return 0;
      const r = await api.post('/api/v1/entry-docs/link', { module, entryId: id, documents: state.added });
      state.existing = r.docs; state.added = []; draw();
      return r.linked;
    },
    canAttach: () => auth.can(`${module}:create`) || auth.can(`${module}:update`),
  };
}
