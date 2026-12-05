// Editing a file (docs/right-panel.md "Editing", "Editor and image viewer in the central window"): pure rules, kept apart
// so tests can load them. mods/file-view edits; Files uses editBlock (why ✎ is off) and clampRange. Both mods keep a
// byte-identical copy (mods cannot import each other; tests/file-view.test.mjs checks the copy).
// A draft is {base, text}: `base` is the disk text the edit started from (writeTextFile's `expected`), `text` the
// edited one. A draft lives in its file-view pane's memory until saved or dropped; a draft equal to its base is no draft.

// Why the open file cannot be edited, or null when it can. `kind` is preview.js previewKind; `translated`: the RU view
// is shown; `truncated`: only the head of the file was loaded (saving it would cut the file).
export function editBlock({ on, kind, error, loaded, truncated, translated }) {
  if (on) return "A file on another machine is read-only here";
  if (kind !== "text") return "Only text files can be edited";
  if (error || !loaded) return "Nothing to edit";
  if (truncated) return "Too large to edit here (only its start is shown)";
  if (translated) return "Show the original to edit";
  return null;
}

// The draft after an edit: null when the text is back to its base.
export function nextDraft(base, text) {
  return text === base ? null : { base, text };
}

// What a fresh read of the disk means for a draft: "saved" (the disk holds the draft's text), "same" (the disk still
// holds the base) or "conflict" (someone else changed it; `disk` null: the file is gone).
export function diskChange(draft, disk) {
  if (disk === draft.text) return "saved";
  if (disk === draft.base) return "same";
  return "conflict";
}

// A selection kept across a rebuilt editor, clamped to the new text's length.
export function clampRange(range, length) {
  if (!range) return null;
  const start = Math.min(Math.max(0, range.start), length), end = Math.min(Math.max(start, range.end), length);
  return { start, end };
}
