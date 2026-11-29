// A multi-file diff (an opened commit in History, a comparison in Branches) as collapsible file sections:
// one header row per file (chevron, path, +N/−N), its diff rows under it while it is open. Pure (no herdr /
// gpui imports), tested by tests/git-sections.test.mjs. The open set lives only as long as the view it
// belongs to (one commit, one comparison): it is not saved.

export const AUTO_OPEN_MAX = 5; // a diff of at most this many files opens with every file expanded

// Diff rows (parseDiff(text, false): a `file` row before each file's rows) → [{file, rows}].
export function fileSections(rows) {
  const out = [];
  for (const row of rows) {
    if (row.t === "file") out.push({ file: row, rows: [] });
    else if (out.length) out[out.length - 1].rows.push(row);
  }
  return out;
}

// The files open when the view is first shown: all of them for a small diff, none otherwise.
export function defaultOpen(sections) {
  return new Set(sections.length <= AUTO_OPEN_MAX ? sections.map((_, i) => i) : []);
}

// The open set with file `i` flipped.
export function toggled(open, i) {
  const out = new Set(open);
  if (out.has(i)) out.delete(i); else out.add(i);
  return out;
}

// The toolbar's one toggle: anything open → collapse every file, else expand every file.
export function foldAll(sections, open) {
  return open.size ? new Set() : new Set(sections.map((_, i) => i));
}

// The flat items a virtual list draws: {key, row} with `row` a section header ({t: "section", i, file, open})
// or one of the file's rows (through `shape`, e.g. inline → side-by-side pairs).
export function sectionItems(sections, open, shape = (rows) => rows) {
  const items = [];
  sections.forEach((s, i) => {
    const isOpen = open.has(i);
    items.push({ key: `f:${i}`, row: { t: "section", i, file: s.file, open: isOpen } });
    if (isOpen) shape(s.rows).forEach((row, j) => items.push({ key: `r:${i}:${j}`, row }));
  });
  return items;
}

// The file index of a section header's key ("f:3" → 3), else null.
export function sectionOfKey(key) {
  const m = /^f:(\d+)$/.exec(key);
  return m ? Number(m[1]) : null;
}
