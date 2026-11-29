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
