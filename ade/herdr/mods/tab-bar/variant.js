// Claude config variants (docs/left-panel.md "Claude config variants"). Verbatim copies live in mods/agent-list/variant.js and mods/session-panel/variant.js
// (mod folders cannot import each other): change both. Pure functions, no Herdr imports (tests/variant.test.mjs).
//
// Claude reports itself the same whatever its config dir, so a SessionStart hook labels the terminal
// `ai_env.claude=<config dir name without the dot>` (`claude-personal` for ~/.claude-personal) and removes the label for
// the default ~/.claude. The look of a variant is the programs.json entry with that key (knownAgents(): name, tile).

export const VARIANT_LABEL = "ai_env.claude";
export const FALLBACK_TILE = "#0f766e";

// address -> variant name, for the terminals that run Claude now (a label left by an earlier Claude run in a terminal that
// runs something else is ignored). `terms` = terminals().
export function variantsByAddress(terms) {
  const out = new Map();
  for (const term of terms ?? []) {
    const value = term?.labels?.[VARIANT_LABEL];
    if (!value || value === "claude" || term?.program?.key !== "claude" || !term.address) continue;
    out.set(term.address, value);
  }
  return out;
}

// The look of a variant: its programs.json entry (from knownAgents()), else a plain tile with the variant's name.
export function variantLook(value, known) {
  const entry = (known ?? []).find((k) => k?.key === value);
  return { key: value, name: entry?.name ?? value, tile: entry?.tile ?? FALLBACK_TILE };
}
