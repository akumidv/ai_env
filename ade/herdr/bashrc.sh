# >>> project .env (ai_env ade/herdr README "Project .env"; managed by herdr_sync.py, edit it in the repo) >>>
# Load the .env at the git root of the folder the shell starts in (else that folder), like VS Code's envFile.
# Herdr's + menu, its restore and the Sessions panel start agents through `bash -ic`, so they get it too.
project_env_load() {
  local root
  root=$(git rev-parse --show-toplevel 2>/dev/null) || root=$PWD
  [ -f "$root/.env" ] || return 0
  set -a; . "$root/.env"; set +a
}
project_env_load
# <<< project .env <<<
