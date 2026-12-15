// Both input paths use the row at the pointer's height, including in the side margins.
// Keep rows stationary until release so feedback and focus stay attached on cancel.
export const sortingScript = String.raw`
const providerList = byId('providers-list');
const TOUCH_HOLD_MS = 350;
const TOUCH_HOLD_SLOP = 10;
let providerDrag = null;
let providerHold = null;
let savingOrder = false;

function bindProviderSorting() {
  const mouse = window.matchMedia('(any-pointer: fine)').matches;
  for (const row of providerList.querySelectorAll('tr[data-provider-slug]')) {
    row.draggable = mouse;
    row.classList.add('sortable');
  }
}
function cancelProviderDrag() {
  clearTimeout(providerHold?.timer);
  providerHold = null;
  if (!providerDrag) return;
  cancelAnimationFrame(providerDrag.frame);
  providerDrag.row.classList.remove('dragging');
  providerDrag.target?.classList.remove('drop-before', 'drop-after');
  providerDrag = null;
}
function startProviderDrag(row, touchId = null) {
  cancelProviderDrag();
  if (!row.isConnected || savingOrder) return;
  closeMenu();
  providerDrag = { row, touchId, target: null, frame: 0 };
  row.classList.add('dragging');
}
function providerRowAtY(rows, y) {
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    if (y >= rect.top && y < rect.bottom) return row;
  }
  return null;
}
function markProviderTarget(y) {
  const drag = providerDrag;
  const hit = providerRowAtY(drag.row.parentElement.rows, y);
  const target = hit === drag.row ? null : hit;
  if (target === drag.target) return;
  drag.target?.classList.remove('drop-before', 'drop-after');
  drag.target = target;
  if (target) target.classList.add(target.rowIndex < drag.row.rowIndex ? 'drop-before' : 'drop-after');
}
function dropProvider(y) {
  markProviderTarget(y);
  const { row, target } = providerDrag;
  cancelProviderDrag();
  if (target) reorderProviders(row.dataset.providerSlug, target.dataset.providerSlug);
}
providerList.addEventListener('dragstart', (event) => {
  const row = event.target.closest('tr.sortable');
  if (!row || savingOrder || providerHold || providerDrag || event.target.closest('.feedback'))
    return event.preventDefault();
  startProviderDrag(row);
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', '');
});
document.addEventListener('dragover', (event) => {
  if (providerDrag?.touchId !== null) return;
  event.preventDefault();
  markProviderTarget(event.clientY);
  event.dataTransfer.dropEffect = providerDrag.target ? 'move' : 'none';
});
document.addEventListener('drop', (event) => {
  if (providerDrag?.touchId !== null) return;
  event.preventDefault();
  dropProvider(event.clientY);
});
document.addEventListener('dragend', cancelProviderDrag);
window.addEventListener('blur', cancelProviderDrag);

document.addEventListener(
  'touchstart',
  (event) => {
    if (event.touches.length !== 1) return cancelProviderDrag();
    const row = event.target.closest('#providers-list tr.sortable');
    if (!row || savingOrder || event.target.closest('button, a, input, select, textarea, .feedback')) return;
    const { identifier, clientX, clientY } = event.touches[0];
    providerHold = {
      clientX,
      clientY,
      timer: setTimeout(() => startProviderDrag(row, identifier), TOUCH_HOLD_MS),
    };
  },
  { passive: true }
);

// Native page panning is suspended only after a hold. Continue scrolling at
// the viewport edge so a long list can be reordered with one gesture.
function scrollProviderList() {
  const drag = providerDrag;
  drag.frame = 0;
  const speed = Math.max(
    -12,
    Math.min(12, drag.y < 48 ? (drag.y - 48) / 3 : Math.max(0, drag.y - innerHeight + 48) / 3)
  );
  if (!speed) return;
  const previous = scrollY;
  window.scrollBy(0, Math.sign(speed) * Math.ceil(Math.abs(speed)));
  if (scrollY === previous) return;
  markProviderTarget(drag.y);
  drag.frame = requestAnimationFrame(scrollProviderList);
}
function onProviderTouchMove(event) {
  const first = event.touches[0];
  if (
    providerHold &&
    first &&
    Math.hypot(first.clientX - providerHold.clientX, first.clientY - providerHold.clientY) >
      TOUCH_HOLD_SLOP
  )
    cancelProviderDrag();
  if (!providerDrag || providerDrag.touchId === null) return;
  const touch = Array.from(event.touches).find((t) => t.identifier === providerDrag.touchId);
  if (!touch || !event.cancelable) return cancelProviderDrag();
  event.preventDefault();
  providerDrag.y = touch.clientY;
  markProviderTarget(touch.clientY);
  if (!providerDrag.frame) providerDrag.frame = requestAnimationFrame(scrollProviderList);
}
function onProviderTouchEnd(event) {
  if (providerHold) return cancelProviderDrag();
  if (!providerDrag || providerDrag.touchId === null) return;
  const touch = Array.from(event.changedTouches).find((t) => t.identifier === providerDrag.touchId);
  if (!touch) return;
  if (event.cancelable) event.preventDefault();
  dropProvider(touch.clientY);
}
document.addEventListener('touchmove', onProviderTouchMove, { passive: false });
document.addEventListener('touchend', onProviderTouchEnd, { passive: false });
document.addEventListener('touchcancel', cancelProviderDrag);
providerList.addEventListener('keydown', (event) => {
  if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  const row = event.target.closest('tr.sortable');
  if (!row) return;
  event.preventDefault();
  const target = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
  if (target) reorderProviders(row.dataset.providerSlug, target.dataset.providerSlug);
});

async function reorderProviders(sourceSlug, targetSlug) {
  if (savingOrder) return;
  const generation = sessionGeneration;
  const previous = cachedProviders.map((p) => p.slug);
  const from = previous.indexOf(sourceSlug),
    to = previous.indexOf(targetSlug);
  if (from < 0 || to < 0 || from === to) return;
  const next = cachedProviders.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  savingOrder = true;
  renderProviders(next);
  const res = await api('/api/providers/order', {
    method: 'PUT',
    body: JSON.stringify({ slugs: next.map((p) => p.slug) }),
  });
  if (generation !== sessionGeneration) return;
  savingOrder = false;
  if (!res.ok) {
    // Preserve any newer subscription data received during the save.
    const rank = new Map(previous.map((slug, i) => [slug, i]));
    renderProviders(
      cachedProviders
        .slice()
        .sort((a, b) => (rank.get(a.slug) ?? previous.length) - (rank.get(b.slug) ?? previous.length))
    );
    showToast(res.error?.message || '保存顺序失败');
    return;
  }
  invalidateSecondaryViews();
  showToast('顺序已保存');
}
`;
