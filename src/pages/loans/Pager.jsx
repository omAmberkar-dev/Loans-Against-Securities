import React from "react";
/* ‹ 1 2 3 4 › with at most five page numbers around the current one. */
export function Pager({ page, pages, onPage }) {
  const from = Math.max(0, Math.min(page - 2, pages - 5)),
    nums = Array.from({ length: Math.min(5, pages) }, (_, i) => from + i);
  return (
    <div className="ld-pager">
      <button disabled={page === 0} onClick={() => onPage(page - 1)} aria-label="Previous page">
        ‹
      </button>
      {nums.map((n) => (
        <button key={n} className={n === page ? "active" : ""} onClick={() => onPage(n)}>
          {n + 1}
        </button>
      ))}
      <button disabled={page >= pages - 1} onClick={() => onPage(page + 1)} aria-label="Next page">
        ›
      </button>
    </div>
  );
}
