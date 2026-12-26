/**
 * Phone card view for the entry lists (26 Dec 2026). Tables marked `list-cards` (trips, fuel, maintenance, food,
 * cleaning, overtime, masters) get each cell labelled with its column heading; on screens up to 760px wide the CSS
 * then shows every row as a card ("Vehicle  TEST 01 A 0001") instead of a wide table to swipe. Wider screens keep
 * the table as it is.
 */
export function watchListCards(root) {
  let queued = false;
  const label = () => {
    queued = false;
    root.querySelectorAll('table.list-cards').forEach((t) => {
      const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.replace(/\s+/g, ' ').trim());
      t.querySelectorAll('tbody tr').forEach((tr) => {
        [...tr.children].forEach((td, i) => {
          if (td.dataset.label === undefined) td.dataset.label = heads[i] || '';
          if (!td.dataset.label && td.querySelector('button, a')) td.classList.add('lc-actions');
        });
        if (tr.children.length === 1) tr.classList.add('lc-full'); // "No entries" line
      });
    });
  };
  new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(label); } }).observe(root, { childList: true, subtree: true });
}
