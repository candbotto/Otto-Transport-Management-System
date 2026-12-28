import { h, mount, clear, formatDate, formatDateTime, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog } from '../core/dialog.js';
import { money, toast, tiles } from './expense.parts.js';
import { printTable } from './report.out.js';

/**
 * Monthly bills (27 Dec 2026) – one bill per data entry module per month.
 *   Data entry: sees each month's status and sends the bill for approval.
 *   Mr. Vaseem (Manager – Fleet) → Mr. Guhanathan (Sr. Manager – Admin) → Factory Head (final): each approves at
 *   their level; after the second manager the bill goes to the Factory Head by itself.
 *   Admin / Super Admin: see all three decisions, and can approve or send back at any level (override).
 * Amounts are shown only to approvers and admins (no costs for data entry).
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A month (2026-11) or, for the weekly duty plan, its Monday (2026-12-28 → "Week of 28 Dec 2026").
const monthName = (ym) => { const [y, m, d] = ym.split('-').map(Number); return d ? `Week of ${d} ${MONTHS[m - 1]} ${y}` : `${MONTHS[m - 1]} ${y}`; };
const STAGE_PILL = { None: 'muted', L1: 'warn', L2: 'warn', L3: 'warn', Approved: 'good', Rejected: 'bad' };
const FIG = { km: ['Trip KM', (v) => formatNumber(v)], passengers: ['Employees carried', (v) => formatNumber(v)], litres: ['Litres', (v) => formatNumber(v)] };

export async function render(outlet) {
  const approver = auth.can('bills:approve');
  // Admins open on All bills (the tracker of every decision); approvers on what waits for them.
  const tracker = ['ADMIN', 'SUPER_ADMIN', 'CB_ADMIN'].includes((auth.user || {}).role);
  const state = { view: approver && !tracker ? 'mine' : 'all', from: '', to: '' };
  const list = h('div');
  const detail = h('div');
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));

  const viewSel = h('select', { id: 'bill-view', 'aria-label': 'Show', onchange: (e) => { state.view = e.target.value; load(); } },
    h('option', { value: 'mine', selected: state.view === 'mine' }, 'Waiting for me'), h('option', { value: 'all', selected: state.view === 'all' }, 'All bills'));
  const fromIn = h('input', { type: 'month', 'aria-label': 'From month', onchange: (e) => { state.from = e.target.value; load(); } });
  const toIn = h('input', { type: 'month', 'aria-label': 'To month', max: todayIst().slice(0, 7), onchange: (e) => { state.to = e.target.value; load(); } });

  let seq = 0;
  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    clear(detail);
    list.hidden = false;
    try {
      const qs = new URLSearchParams(Object.entries({ view: approver ? state.view : 'all', from: state.from, to: state.to }).filter(([, v]) => v)).toString();
      const res = await api.get(`/api/v1/bills?${qs}`, { full: true });
      if (mine === seq) drawList(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }

  function stepCell(s, stage) {
    if (s.state === 'approved') return h('td', { class: 's' }, h('span', { class: 'pill good' }, '✓ Approved'), h('div', {}, s.by), h('div', {}, formatDateTime(s.at)));
    if (s.state === 'waiting') return h('td', { class: 's' }, h('span', { class: 'pill warn' }, 'Waiting'), h('div', {}, s.approver || ''));
    if (s.state === 'rejected') return h('td', { class: 's' }, h('span', { class: 'pill bad' }, 'Sent back'));
    return h('td', { class: 's muted' }, stage === 'None' ? '' : '—');
  }

  function drawList(res) {
    const lv = res.levels || {};
    const showMoney = res.data.some((x) => x.amount !== undefined);
    const head = ['Month', 'Module', 'Entries', ...(showMoney ? ['Amount'] : []), 'Status',
      `1 · ${(lv[1] && lv[1].name) || 'Manager – Fleet'}`, `2 · ${(lv[2] && lv[2].name) || 'Sr. Manager – Admin'}`, `3 · ${(lv[3] && lv[3].name) || 'Factory Head'}`, ''];
    const rows = res.data.map((b) => h('tr', { class: b.canDecide ? 'hl' : null },
      h('td', { class: 'nowrap' }, h('b', {}, monthName(b.month)), b.current ? h('div', { class: 's' }, 'this month') : null),
      h('td', {}, h('b', {}, b.label)),
      h('td', { class: 'num' }, formatNumber(b.entries || 0)),
      showMoney ? h('td', { class: 'num' }, b.amount === null || b.amount === undefined ? '—' : money(b.amount)) : null,
      h('td', {}, h('span', { class: `pill ${STAGE_PILL[b.stage] || 'muted'}` }, b.stageText),
        b.rejected && b.stage === 'Rejected' ? h('div', { class: 's' }, b.rejected.reason) : null),
      b.steps.map((s) => stepCell(s, b.stage)),
      h('td', { class: 'actions' }, h('button', { class: `btn small${b.canDecide || b.canSend ? ' primary' : ''}`, onclick: () => open(b.module, b.month) },
        b.canDecide ? 'Review' : b.canSend ? 'Open & send' : 'Open'))));
    const note = approver && state.view === 'mine'
      ? (res.data.length ? `${res.data.length} bill${res.data.length === 1 ? '' : 's'} waiting for your approval.` : 'Nothing is waiting for you. Choose “All bills” to see every month.')
      : 'Each module’s month is one bill. Send it when the month’s entries are complete; it then goes Manager – Fleet → Sr. Manager – Admin → Factory Head.';
    mount(list,
      h('p', { class: 'note' }, note),
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' }, h('thead', {}, h('tr', {}, head.map((x, i) => h('th', { class: ['Entries', 'Amount'].includes(x) ? 'num' : null }, x)))),
        h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: head.length, class: 'empty' }, 'No bills here.'))))));
  }

  async function open(module, month) {
    busy.hidden = false;
    try {
      const b = await api.get(`/api/v1/bills/${module}/${month}`);
      list.hidden = true;
      drawDetail(b);
      detail.scrollIntoView({ block: 'start', behavior: 'smooth' });
    } catch (err) { toast(err.message, 'bad'); } finally { busy.hidden = true; }
  }

  function timeline(b) {
    const box = (title, who, state, at, comment) => h('div', { class: `bill-step ${state}` },
      h('div', { class: 'bill-step-title' }, title), h('b', {}, who || '—'),
      h('div', { class: 's' }, state === 'approved' ? `✓ ${formatDateTime(at)}` : state === 'waiting' ? 'Waiting' : state === 'rejected' ? 'Sent back' : state === 'sent' ? `Sent ${formatDateTime(at)}` : ''),
      comment ? h('div', { class: 's' }, comment) : null);
    return h('div', { class: 'bill-steps' },
      box('Prepared & sent by', b.submittedBy, b.submittedAt ? 'sent' : 'none', b.submittedAt),
      b.steps.map((s) => box(`${s.level} · ${s.title}`, s.state === 'approved' ? s.by : s.approver, s.state, s.at, s.comment)));
  }

  function drawDetail(b) {
    const showMoney = b.amount !== undefined;
    const figTiles = h('div', { class: 'tiles' });
    tiles(figTiles, [
      ['Entries', formatNumber(b.entries || 0), monthName(b.month)],
      ...(showMoney && b.amount !== null ? [['Amount', money(b.amount), b.module === 'overtime' ? 'Approved overtime' : b.module === 'cleaning' ? 'Cleaning amount payable' : 'Total of the entries']] : []),
      ...Object.entries(b.figures || {}).filter(([k]) => FIG[k]).map(([k, v]) => [FIG[k][0], FIG[k][1](v)]),
    ]);
    const checks = b.checks.length
      ? h('ul', { class: 'bill-checks' }, b.checks.map((c) => h('li', {}, h('span', { class: `pill ${c.level === 'block' ? 'bad' : 'warn'}` }, c.level === 'block' ? 'Must fix' : 'Check'), ' ', c.text)))
      : h('p', { class: 'note' }, '✓ No problems found in this month’s entries.');
    const showAmt = b.breakdown.some((g) => g.amount !== undefined);
    const groupLabel = ['food', 'cleaning', 'overtime', 'duties'].includes(b.module) ? 'Driver' : 'Vehicle';
    const breakdown = h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
      h('thead', {}, h('tr', {}, h('th', {}, groupLabel), h('th', { class: 'num' }, b.module === 'cleaning' ? 'Days checked' : b.module === 'duties' ? 'Duties' : 'Entries'), showAmt ? h('th', { class: 'num' }, 'Amount') : null)),
      h('tbody', {}, b.breakdown.length ? b.breakdown.map((g) => h('tr', {}, h('td', {}, h('b', {}, g.name)), h('td', { class: 'num' }, formatNumber(g.entries)), showAmt ? h('td', { class: 'num' }, money(g.amount)) : null))
        : h('tr', {}, h('td', { colspan: 3, class: 'empty' }, 'No entries.')))));

    const buttons = [
      h('button', { class: 'btn', onclick: () => load() }, '← All bills'),
      h('button', { class: 'btn', onclick: () => printBill(b) }, 'Print bill'),
      b.canSend ? h('button', { class: 'btn primary', disabled: b.blocked || (b.docs || []).some((d) => d.missing), title: b.blocked ? 'Fix the “Must fix” items first' : (b.docs || []).some((d) => d.missing) ? 'Attach the required documents first' : '', onclick: () => send(b) }, b.stage === 'Rejected' ? 'Send again for approval' : 'Send for approval') : null,
      b.canDecide ? h('button', { class: 'btn', onclick: () => decide(b, 'reject') }, 'Send back') : null,
      b.canDecide ? h('button', { class: 'btn primary', disabled: b.blocked, onclick: () => decide(b, 'approve') }, b.override ? `Approve for level ${b.waitingLevel} (override)` : b.waitingLevel === 3 ? 'Final approval' : 'Approve') : null,
      b.canReopen ? h('button', { class: 'btn', onclick: () => decide(b, 'reopen') }, 'Reopen (Admin)') : null,
    ];
    mount(detail, h('div', { class: 'card bill-card' },
      h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, `${b.label} – ${monthName(b.month)}`, ' ', h('span', { class: `pill ${STAGE_PILL[b.stage] || 'muted'}` }, b.stageText)), h('div', { class: 'bill-actions' }, buttons)),
      b.rejected && b.stage === 'Rejected' ? h('div', { class: 'status error', role: 'alert' }, h('b', {}, `Sent back by ${b.rejected.by} on ${formatDateTime(b.rejected.at)}: `), b.rejected.reason, b.canSend ? ' – fix the entries, then send again.' : '') : null,
      b.changedSinceSent ? h('div', { class: 'status warn', role: 'alert' }, 'The entries changed after this bill was sent – check the figures before approving.') : null,
      timeline(b),
      figTiles,
      b.docs && b.docs.length ? docsSection(b) : null,
      h('h2', { class: 'sec-title' }, 'Checks before approval'), checks,
      h('h2', { class: 'sec-title' }, `By ${groupLabel.toLowerCase()}`), breakdown,
      h('p', { class: 'note' }, 'While a bill is with the approvers, and after it is approved, that module’s entries for the month cannot be changed. An approver can send it back with a reason; an Admin can reopen an approved bill.')));
  }

  // ---------------------------------------------------------------- attached documents (28 Dec 2026)
  function docsSection(b) {
    const fmtSize = (kb) => (kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb || 0} KB`);
    const rows = b.docs.map((d) => {
      const input = h('input', { type: 'file', hidden: true, accept: d.type === 'gps' ? 'image/*,application/pdf,.csv,.xls,.xlsx,.kml,.gpx' : 'image/*,application/pdf', multiple: true,
        onchange: async (e) => { const files = [...e.target.files]; e.target.value = ''; for (const f of files) await upload(b, d, f, addBtn); } });
      const addBtn = h('button', { class: `btn small${d.missing ? ' primary' : ''}`, type: 'button', onclick: () => input.click() }, d.files.length ? '+ Add another' : '+ Attach');
      return h('tr', {},
        h('td', {}, h('b', {}, d.label), ' ', d.required ? (d.missing ? h('span', { class: 'pill bad' }, 'Required – missing') : h('span', { class: 'pill good' }, 'Attached')) : h('span', { class: 'pill muted' }, 'If available')),
        h('td', {}, d.files.length ? d.files.map((f) => h('div', { class: 'doc-file' },
          h('span', { class: 'doc-name' }, f.name), h('small', { class: 's' }, ` · ${fmtSize(f.sizeKb)} · ${formatDateTime(f.at)}`), ' ',
          h('button', { class: 'btn small', type: 'button', onclick: (e) => viewDoc(f, false, e.currentTarget) }, 'View'),
          h('button', { class: 'btn small', type: 'button', onclick: (e) => viewDoc(f, true, e.currentTarget) }, 'Download'),
          b.canRemoveDocs ? h('button', { class: 'btn small', type: 'button', onclick: () => removeDoc(b, f) }, 'Remove') : null))
          : h('span', { class: 's' }, 'Nothing attached')),
        h('td', { class: 'lc-actions' }, b.canAttach ? [input, addBtn] : null));
    });
    return h('div', {},
      h('h2', { class: 'sec-title' }, 'Attached documents', h('small', {}, b.canAttach ? 'Photo or PDF, up to 10 MB each' : 'View or download the copies sent with this bill')),
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards docs-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Document'), h('th', {}, 'Files'), h('th', {}, ''))), h('tbody', {}, rows))));
  }

  /** Photos are made smaller in the browser (longest side 2000 px) so they upload fast and stay readable. */
  async function shrink(file) {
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
  const asBase64 = (file) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).replace(/^data:[^,]*,/, '')); fr.onerror = () => rej(new Error('Could not read the file')); fr.readAsDataURL(file); });
  const guessMime = (f) => f.type || ({ csv: 'text/csv', kml: 'application/vnd.google-earth.kml+xml', gpx: 'application/gpx+xml', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel', pdf: 'application/pdf' }[(f.name.split('.').pop() || '').toLowerCase()] || '');

  async function upload(b, d, file, btn) {
    const label = btn.textContent; btn.disabled = true; btn.textContent = 'Uploading…';
    try {
      const small = await shrink(file);
      if (small.size > 10 * 1024 * 1024) throw new Error(`${file.name} is larger than 10 MB`);
      await api.post(`/api/v1/bills/${b.module}/${b.month}/docs`, { type: d.type, fileName: small.name, mimeType: guessMime(small), data: await asBase64(small) });
      toast(`${d.label} attached`);
      drawDetail(await api.get(`/api/v1/bills/${b.module}/${b.month}`));
    } catch (err) { toast(err.message, 'bad'); btn.disabled = false; btn.textContent = label; }
  }

  async function viewDoc(f, download, btn) {
    const label = btn.textContent; btn.disabled = true; btn.textContent = 'Opening…';
    const win = download ? null : window.open('', '_blank');
    try {
      const blob = await api.blob(`/api/v1/bills/docs/${encodeURIComponent(f.id)}/file`);
      const url = URL.createObjectURL(blob);
      if (download || !win) { const a = h('a', { href: url, download: f.name }); document.body.appendChild(a); a.click(); a.remove(); } else win.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) { if (win) win.close(); toast(err.message, 'bad'); } finally { btn.disabled = false; btn.textContent = label; }
  }

  function removeDoc(b, f) {
    dialog('Remove this document?', [h('p', {}, `${f.name} will be taken off the bill. The file stays in the OTMS Bill Documents folder in Google Drive.`)], async (setError) => {
      try { await api.del(`/api/v1/bills/docs/${encodeURIComponent(f.id)}`); drawDetail(await api.get(`/api/v1/bills/${b.module}/${b.month}`)); return true; } catch (err) { setError(err.message); return false; }
    }, 'Remove');
  }

  async function send(b) {
    try {
      const out = await api.post('/api/v1/bills/send', { module: b.module, month: b.month });
      toast(`${b.label} ${monthName(b.month)} sent to ${out.waitingFor}`);
      drawDetail(out);
    } catch (err) { toast(err.message, 'bad'); }
  }

  function decide(b, action) {
    const needReason = action !== 'approve';
    const text = h('textarea', { rows: 3, maxlength: 500, id: 'bill-comment' });
    const title = { approve: `Approve ${b.label} – ${monthName(b.month)}?`, reject: `Send back ${b.label} – ${monthName(b.month)}?`, reopen: `Reopen ${b.label} – ${monthName(b.month)}?` }[action];
    const next = action === 'approve' ? (b.waitingLevel === 1 ? 'It then goes to level 2.' : b.waitingLevel === 2 ? 'It then goes to the Factory Head automatically.' : 'This is the final approval.') : action === 'reject' ? 'It goes back to data entry with your reason.' : 'The bill opens again for corrections and must be sent again.';
    dialog(title, [
      h('div', { class: 'field wide' }, h('label', { for: 'bill-comment' }, needReason ? 'Reason' : 'Comment (optional)', needReason ? h('span', { class: 'req' }, ' *') : null), text,
        h('div', { class: 's' }, next)),
    ], async (setError) => {
      if (needReason && !text.value.trim()) { setError('Please give a reason.'); return false; }
      try {
        const out = await api.post('/api/v1/bills/decide', { module: b.module, month: b.month, version: b.version, action, comment: text.value.trim() });
        const what = b.module === 'duties' ? 'Duty plan' : 'Bill';
        toast(action === 'approve' ? (out.stage === 'Approved' ? `${what} approved (final)` : `Approved – now with ${out.waitingFor}`) : action === 'reject' ? `${what} sent back` : `${what} reopened`);
        window.dispatchEvent(new Event('otms:approvals-changed'));
        drawDetail(out);
        return true;
      } catch (err) { setError(err.message); return false; }
    }, { approve: 'Approve', reject: 'Send back', reopen: 'Reopen' }[action]);
  }

  async function printBill(b) {
    const showAmt = b.breakdown.some((g) => g.amount !== undefined);
    const groupLabel = ['food', 'cleaning', 'overtime', 'duties'].includes(b.module) ? 'Driver' : 'Vehicle';
    await printTable({
      title: `${b.label} – monthly bill`, file: `OTMS ${b.label} bill ${b.month}`, bill: { module: b.module, month: b.month },
      info: [['Month', monthName(b.month)], ['Status', b.stageText], ['Entries', formatNumber(b.entries || 0)], ...(b.amount !== undefined && b.amount !== null ? [['Amount', money(b.amount)]] : [])],
      head: [['S.No', true], [groupLabel], [b.module === 'cleaning' ? 'Days checked' : 'Entries', true], ...(showAmt ? [['Amount', true]] : [])],
      rows: b.breakdown.map((g, i) => [String(i + 1), g.name, formatNumber(g.entries), ...(showAmt ? [money(g.amount)] : [])]),
      total: showAmt && b.amount !== null ? ['', 'Total', formatNumber(b.entries || 0), money(b.amount)] : null,
      notes: b.checks.map((c) => `${c.level === 'block' ? 'Must fix' : 'Check'}: ${c.text}`),
    });
  }

  mount(outlet,
    h('header', { class: 'filter-bar' }, h('div', { class: 'filters' },
      approver ? h('label', { for: 'bill-view' }, h('b', {}, 'Show ')) : null, approver ? viewSel : null,
      h('label', {}, h('b', {}, 'From '), fromIn), h('label', {}, h('b', {}, 'To '), toIn))),
    busy, list, detail);
  await load();
  // Opened from the bell: #/bills/status?module=fuel&month=2026-11 goes straight to that bill.
  const q = new URLSearchParams(window.location.hash.split('?')[1] || '');
  if (q.get('module') && q.get('month')) await open(q.get('module'), q.get('month'));
}
