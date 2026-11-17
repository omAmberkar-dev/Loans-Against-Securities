export function readability() {
  const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1);
  if (!dialog) return { missing: true };
  const wrapped = [], clipped = [], scrolls = [];
  for (const el of dialog.querySelectorAll("*")) {
    if (el.clientWidth && el.scrollWidth > el.clientWidth + 3 && /auto|scroll/.test(getComputedStyle(el).overflowX))
      scrolls.push({ element: el.className, width: el.clientWidth, content: el.scrollWidth });
  }
  function lineCount(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), ys = new Set();
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent.trim()) continue;
      const range = document.createRange(); range.selectNodeContents(walker.currentNode);
      for (const r of range.getClientRects()) if (r.width && r.height) ys.add(Math.round(r.y));
    }
    return ys.size;
  }
  for (const el of dialog.querySelectorAll("dd, td, .field > span, .ftr-row > span:first-child")) {
    if (!el.getBoundingClientRect().width || el.closest("[hidden]")) continue;
    const text = el.innerText.trim(), lines = lineCount(el);
    if (text && lines > 1) wrapped.push({ tag: el.tagName, label: el.previousElementSibling?.textContent || "", text, lines, width: Math.round(el.clientWidth) });
    if (el.scrollWidth > el.clientWidth + 2 && ["hidden", "clip"].includes(getComputedStyle(el).overflowX)) clipped.push({ text, width: el.clientWidth, needs: el.scrollWidth });
  }
  // A dialog can fit while an inner form hides an overflowing action row.
  // Controls in a genuinely scrollable table remain reachable by scrolling it.
  for (const el of dialog.querySelectorAll("button, input, select, textarea")) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || el.closest("[hidden]")) continue;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p), b = p.getBoundingClientRect();
      if (/auto|scroll/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 2) break;
      if (/hidden|clip/.test(s.overflowX) && (r.left < b.left - 2 || r.right > b.right + 2)) {
        clipped.push({ control: el.getAttribute("aria-label") || el.textContent.trim(), ancestor: p.className, left: r.left, right: r.right, availableLeft: b.left, availableRight: b.right });
        break;
      }
      if (p === dialog) break;
    }
  }
  for (const el of dialog.querySelectorAll(".ftr-val")) {
    const r = el.getBoundingClientRect(), p = el.parentElement.getBoundingClientRect();
    if (!r.width || !r.height || el.closest("[hidden]")) continue;
    if (r.right > p.right + 2 || el.scrollWidth > el.clientWidth + 2)
      clipped.push({ value: el.textContent, width: el.clientWidth, needs: el.scrollWidth, right: r.right, availableRight: p.right });
  }
  return { title: dialog.getAttribute("aria-label"), width: dialog.clientWidth, height: dialog.clientHeight, overflow: dialog.getBoundingClientRect().right > innerWidth + 1, wrapped, clipped, scrolls };
}
