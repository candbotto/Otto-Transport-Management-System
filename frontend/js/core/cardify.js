/**
 * Phone card view for the entry lists (26 Dec 2026). Tables marked `list-cards` (trips, fuel, maintenance, food,
 * cleaning, overtime, masters) get each cell labelled with its column heading; on screens up to 760px wide the CSS
 * then shows every row as a card ("Vehicle  TEST 01 A 0001") instead of a wide table to swipe. Wider screens keep
 * the table as it is.
 */
export function watchListCards(root) {
  let queued = false;
  const phone = window.matchMedia('screen and (max-width: 760px)');
  const label = () => {
    queued = false;
    // 27 Dec 2026: on a phone, a report table wider than the screen also becomes cards – unless it has a two-row
    // heading (grouped columns, which only make sense as a table) or is marked `no-cards`.
    if (phone.matches) {
      root.querySelectorAll('main table:not(.list-cards):not(.no-cards)').forEach((t) => {
        if (!t.offsetParent || t.closest('.print-sheet, dialog') || !t.tHead || t.tHead.rows.length !== 1) return;
        const box = t.parentElement;
        if (t.offsetWidth <= box.clientWidth + 2) return;
        t.classList.add('list-cards', 'auto-cards');
      });
    }
    root.querySelectorAll('table.list-cards').forEach((t) => {
      const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.replace(/\s+/g, ' ').trim());
      t.querySelectorAll('tbody tr, tfoot tr').forEach((tr) => {
        [...tr.children].forEach((td, i) => {
          if (td.dataset.label === undefined) td.dataset.label = heads[i] || '';
          if (!td.dataset.label && td.querySelector('button, a')) td.classList.add('lc-actions');
        });
        if (tr.children.length === 1) tr.classList.add('lc-full'); // "No entries" line, or a group heading row
      });
    });
  };
  phone.addEventListener('change', () => { if (!queued) { queued = true; requestAnimationFrame(label); } });
  new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(label); } }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] }); // 28 Dec 2026: also when a chart's table is shown
}
