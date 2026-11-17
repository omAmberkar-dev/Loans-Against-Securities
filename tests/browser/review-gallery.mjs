import { readdir, mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

const [target = "test-results/ui-complete-gallery.html", ...roots] = process.argv.slice(2);
if (!roots.length) throw new Error("Provide one or more browser output directories.");
async function pictures(dir) {
  return (await Promise.all((await readdir(dir, { withFileTypes: true })).map(e => e.isDirectory() ? pictures(`${dir}/${e.name}`) : e.name.endsWith(".png") ? [`${dir}/${e.name}`] : []))).flat();
}
const paths = (await Promise.all(roots.map(pictures))).flat().sort();
const escape = value => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const cards = paths.map(path => {
  const link = relative(dirname(resolve(target)), resolve(path)).replaceAll("\\", "/");
  const label = path.replace(/^test-results\//, "").replaceAll("\\", "/");
  return `<figure data-search="${escape(label.toLowerCase())}"><a href="${escape(link)}" target="_blank" rel="noopener"><img loading="lazy" src="${escape(link)}" alt="${escape(label)}"></a><figcaption>${escape(label)}</figcaption></figure>`;
}).join("\n");
await mkdir(dirname(target), { recursive: true });
await writeFile(target, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>UI regression screenshots</title>
<style>body{font:14px system-ui;margin:0;background:#eef3f8;color:#19344e}header{position:sticky;top:0;background:#fff;padding:18px 24px;border-bottom:1px solid #c9d8e6;z-index:1}h1{font-size:21px;margin:0 0 8px}p{margin:6px 0}input{font:inherit;padding:10px;width:min(500px,90%);border:1px solid #91abc3;border-radius:5px}main{padding:20px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(340px,100%),1fr));gap:16px}figure{margin:0;background:white;border:1px solid #c9d8e6;border-radius:6px;overflow:hidden}figure[hidden]{display:none}img{width:100%;height:280px;object-fit:contain;background:#dfe7ef}figcaption{padding:10px;overflow-wrap:anywhere;font-size:12px}a:focus-visible{outline:3px solid #06f}small{color:#526b83}</style>
<header><h1>UI regression screenshots</h1><p>Generated ${new Date().toISOString().slice(0, 10)} · <b id="count">${paths.length}</b> captures shown. Select a capture to inspect its full size.</p><label>Search screenshots <input id="search" type="search" placeholder="e.g. 390, dark, edit-application, delete, sap-facility"></label><p><small>These captures accompany the automated test results and coverage report.</small></p></header><main>${cards}</main><script>const search=document.querySelector('#search'),cards=[...document.querySelectorAll('figure')];search.addEventListener('input',()=>{const words=search.value.toLowerCase().trim().split(/\s+/);let shown=0;for(const card of cards){card.hidden=!words.every(word=>card.dataset.search.includes(word));if(!card.hidden)shown++}document.querySelector('#count').textContent=shown})</script></html>`);
console.log(JSON.stringify({ target, screenshots: paths.length }));
