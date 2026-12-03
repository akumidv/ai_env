// Moving a space to another profile (docs/profiles.md): pure rules, no Herdr imports, so tests run them under node.
// profiles.json = { "default": "<profile>", "spaces": { "<spaceId>": "<profile>" } }; the owner of a space is
// spaces[id] ?? default. Same file shape as space-tree/profile.js, which reads it.

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isName = (value) => typeof value === "string" && value !== "";

// The profile that owns space `id`, or null when the text is not a profiles file or nobody owns it.
export function ownerIn(text, id) {
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  if (!isObject(data)) return null;
  const own = isObject(data.spaces) && isName(data.spaces[id]) ? data.spaces[id] : null;
  return own ?? (isName(data.default) ? data.default : null);
}

// The profiles a space can move to: every name the file knows (default, owners) plus the profile folders on disk
// (`folders`), minus the space's own owner, sorted. Null when the text is not a valid profiles file (nothing to offer).
export function targetsFor(text, id, folders) {
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  if (!isObject(data)) return null;
  const owned = isObject(data.spaces) ? Object.values(data.spaces) : [];
  const names = new Set([data.default, ...owned, ...folders].filter(isName));
  names.delete(ownerIn(text, id));
  return [...names].sort();
}

// The file's text with space `id` owned by `name`; every other key stays. Throws on text that is not a JSON object,
// so a damaged file is never rewritten (it would lose the default owner).
export function movedText(text, id, name) {
  const data = JSON.parse(text);
  if (!isObject(data)) throw new Error("profiles.json is not an object");
  const spaces = isObject(data.spaces) ? data.spaces : {};
  return `${JSON.stringify({ ...data, spaces: { ...spaces, [id]: name } }, null, 2)}\n`;
}
