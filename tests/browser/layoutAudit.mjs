// Run in a real browser: inspect the elements that actually draw text, rather
// than only the enclosing table cell (links and badges often override it).
export function auditSurface() {
  const dialog = [...document.querySelectorAll(".modal")].at(-1);
  const root = dialog || document.querySelector(".content") || document.body;
  const fontIssues = new Map();
  let textNodes = 0;
  function inspectFont(element, expected, cell) {
    const style = getComputedStyle(element);
    textNodes++;
    if (style.fontSize === expected) return;
    const key = `${cell.tagName} ${element.tagName}.${element.className}: ${style.fontSize}`;
    const issue = fontIssues.get(key) || { element: `${element.tagName}.${element.className}`, actual: style.fontSize, expected, count: 0 };
    issue.count++;
    fontIssues.set(key, issue);
  }
  for (const cell of root.querySelectorAll("th, td")) {
    if (!cell.getBoundingClientRect().width) continue;
    const expected = cell.tagName === "TH" && !cell.closest("tfoot") ? "11px" : "11.5px";
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const element = node.parentElement;
      if (!node.textContent.trim() || element.closest("svg") || !element.getBoundingClientRect().width) continue;
      inspectFont(element, expected, cell);
    }
    for (const input of cell.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]), textarea'))
      if (input.getBoundingClientRect().width) inspectFont(input, expected, cell);
  }
  const scrolls = [...root.querySelectorAll("*")]
    .filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowX) && element.getBoundingClientRect().width > 0 && element.scrollWidth > element.clientWidth + 2)
    .map((element) => ({ element: `${element.tagName}.${element.className}`, width: element.clientWidth, contentWidth: element.scrollWidth, columns: element.querySelectorAll("thead th").length }));
  return {
    dialog: dialog ? { title: dialog.querySelector("h2")?.textContent, width: Math.round(dialog.getBoundingClientRect().width), overflow: dialog.scrollWidth - dialog.clientWidth } : null,
    textNodes,
    fontIssues: [...fontIssues.values()],
    scrolls,
  };
}
