// What add-menu changes in the shipped `new-menu`, as pure functions (no Herdr imports: it runs under node, and Herdr's
// calls are passed in). Tests: tests/add-menu.test.mjs.

// The `tab.new` arguments for a new tab in space `spaceId`, starting in `folder` (the space's working folder W; on a
// remote space a path on that machine). No folder (null: W unknown, i.e. home) leaves the start folder to Herdr.
// `rest`: the other `tab.new` arguments (name, argv).
export function tabNewArgs(spaceId, folder, rest = {}) {
  return folder ? { ...rest, space: spaceId, folder } : { ...rest, space: spaceId };
}

// An agent's argv from the + menu, started through an interactive bash so ~/.bashrc runs in the tab's folder (its
// project_env_load block reads the project's .env, README "Project .env") and `exec` then puts the agent in bash's
// place. Only on this computer (`remote`: the space is on another machine, its shell may not be bash). Same wrapper as
// agent-list/sessions.py PROJECT_ENV.
export function projectEnvArgv(argv, remote = false) {
  return remote || !argv?.length ? argv : ["bash", "-ic", 'exec "$0" "$@"', ...argv];
}

// "New space" on `machine` (null: this computer), as in space-tree's newSpace: a remote machine gets a space as before
// (no picker: it is this computer's); here the folder is asked first, cancelling creates nothing, and a picker that
// fails falls back to a space with no folder. `pick`, `run`: Herdr's pickFolder and run. `close`: closes the menu,
// called once before any command (the popup stays open while the picker is up: closing it would cancel the pick).
export async function createSpace(machine, { pick, run, close }) {
  if (machine) { close(); run("space.new", { machine }); return; }
  let folder;
  try { folder = await pick({ prompt: "Create space" }); }
  catch { close(); run("space.new", { machine: "" }); return; }
  close();
  if (folder) run("space.new", { folder, machine: "" });
}

// The `programs.json` ids of the "Tools" group (docs/remote.md "Tools"): programs.json has no field for a group, so
// knownAgents() lists them with the agents and the menu splits them off by their `key`.
export const TOOL_IDS = ["lazygit", "fresh", "revdiff", "lazyvim"];

// Which row a key 1-9 starts: the installed programs, agents first, then tools.
const NUMBER_KEYS = 9;

// The menu's two groups from knownAgents() (`programs`, in its order), each as rows `{ program, number }`: the installed
// ones first, then up to two that are not installed (dimmed, "not installed"), unless the check `failed` (then the list
// is the last cached one and "not installed" is not known). `number`: the 1-9 key of an installed row, counted across
// the agents and then the tools; null for the rest. `numbered`: the programs by key, `numbered[n - 1]` for key n.
export function menuGroups(programs, failed = false) {
  const tool = new Set(TOOL_IDS);
  const pick = list => {
    const installed = list.filter(p => p.installed);
    return { installed, shown: failed ? installed : [...installed, ...list.filter(p => !p.installed).slice(0, 2)] };
  };
  const agents = pick(programs.filter(p => !tool.has(p.key)));
  const tools = pick(programs.filter(p => tool.has(p.key)));
  const numbered = [...agents.installed, ...tools.installed].slice(0, NUMBER_KEYS);
  const rows = shown => shown.map(program => {
    const index = numbered.indexOf(program);
    return { program, number: index < 0 ? null : index + 1 };
  });
  return { agents: rows(agents.shown), tools: rows(tools.shown), numbered };
}
