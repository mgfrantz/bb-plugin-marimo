# bb-plugin-marimo

A light BB wrapper around the real Marimo server. BB owns the pane, thread,
and workspace context; Marimo owns the editor, kernel, and presentation layer.

## What it adds

- A **Marimo** page in the left sidebar (`app.slots.navPanel`). It lists
  Marimo notebooks found in project folders, remembers recently opened
  notebooks per workspace (BB storage, pruned when files disappear), caches
  workspace scans so reopening the pane is instant until **Refresh**, supports
  opening any absolute path on an enrolled machine, creates new notebooks, and
  embeds the running Marimo server in an iframe.
- A **Marimo** tab in a thread's right side panel (`experimental_tab`).
  Agent open requests and the side-panel launcher open notebooks there by
  default, keeping the conversation visible on the left. The tab also lists
  workspace notebooks when opened without a target.
- A **Marimo notebook** file opener for `.py` files. When a `.py` file is a
  Marimo notebook (`import marimo` + `marimo.App(...)`), it opens in the
  embedded editor; any other Python file delegates to BB's normal preview
  (`Original`). Pick it in **Settings → Files → File openers** for `.py`, or
  use **Open with → Marimo notebook** from a file link.
- **Edit** and **App** modes. Edit runs `marimo edit`; App runs `marimo run`
  for the read-only dashboard presentation.
- Toolbar controls for reloading the pane, restarting the server, copying the
  access token (for opening the notebook in an external browser), opening the
  session in a new tab, and stopping the server.

## Agent collaboration

The plugin gives agents native BB tools, a `bb marimo` CLI, and a bundled skill
so the user and the agent can work on the same notebook kernel.

| Tool | CLI | Effect |
| --- | --- | --- |
| `marimo_sessions` | `bb marimo sessions [--json]` | List live sessions and which one is in the current workspace. |
| `marimo_open` | `bb marimo open <path> [--mode edit\|run] [--no-pane]` | Start/reuse a session and show it in the user's pane. |
| `marimo_execute` | `bb marimo execute --code ... [--session <id>] [--path <path>] [--wait <s>]` | Run Python in a live Edit session via `marimo._code_mode`: inspect, create, edit, run, and delete cells. |
| `marimo_stop` | `bb marimo stop --session <id> \| --path <path>` | Stop a live notebook server. |

- `marimo_open` and `bb marimo open` publish a `marimo:open-request` realtime
  signal. The matching thread's client opens the notebook in its right side
  panel tab; the plugin page updates in place when the Marimo sidebar page is
  active.
- `marimo_execute` runs `marimo pair execute` on the notebook's machine using
  the session's private token through `MARIMO_TOKEN` (never process arguments).
  It waits briefly for the user's pane to connect, then returns stdout/stderr
  and Marimo's JSON outcome. Code that uses `marimo._code_mode` persists edits
  to the notebook file and the user sees cells and outputs update live.
- Only **Edit** sessions accept code-mode execution. App (`run`) sessions are
  read-only and refuse agent edits.
- `bb.agents.configure` selects all four tools and the `marimo-notebooks` skill
  on every thread resolution, and appends short dynamic instructions naming any
  live Edit session open in the thread's workspace.
- The skill (`skills/marimo-notebooks/SKILL.md`) documents the workflow and
  code-mode rules. `marimo pair` support in the installed Marimo release is
  required for agent execution.

## How it works

- `host.ts` runs on the selected BB machine and starts one `marimo` process per
  notebook and mode, bound to `127.0.0.1` on a free port with a random token.
  It also scans project folders, classifies files, and runs `marimo pair
  execute` against live edit sessions for agent tools.
- **Project Python environments:** before starting a session, the host walks
  from the notebook directory up to the workspace root (or the nearest `.git`
  ancestor) and prefers:
  1. A `.venv`/`venv` that already contains an executable `marimo` (used
     directly, so its Python and site-packages run both server and kernel).
  2. A `pyproject.toml` project with `uv`: `uv run --project <dir> --with
     marimo marimo ...`, which uses the project's resolved environment and
     dependencies while ensuring Marimo is available.
  3. A `.venv`/`venv` without Marimo, with `uv`: `uv run --no-project --python
     <venv-python> --with marimo marimo ...`.
  4. Global fallback: `marimo`, then `uvx marimo`, then `uv tool run marimo`.

  The chosen environment appears in the pane path line, session JSON, and
  `bb marimo sessions` output; `marimo pair execute` reuses the same invocation.
- `server.ts` manages sessions, deduplicates by `(machine, notebook, mode)`,
  exposes the RPC contract, registers agent tools/CLI/skill, and publishes
  session and open-request changes over BB realtime.
- In **Auto** or **Tunnel** connection mode, the server exposes the loopback
  port through BB Connect's shared-port tunnel and passes the tunnel origin to
  Marimo. A per-session loopback reverse proxy preserves the public tunnel
  `Host` and `Origin` headers when forwarding to Marimo, so Marimo's
  partitioned session cookie passes its own origin check on WebSocket
  handshakes (BB Connect rewrites those headers to loopback before forwarding).
  If the tunnel is unavailable, Auto falls back to a loopback URL
  (`http://127.0.0.1:<port>`) with a visible warning.
- Marimo's token is passed through a 0600 file on the host; the browser uses
  the `access_token` URL query only inside the authenticated BB RPC result.
- Servers stop after the configured idle timeout (via Marimo's
  `server.timeout` config, which both `marimo edit` and `marimo run` accept),
  on explicit Stop, when the host worker exits, or when the plugin unloads.
- The frontend includes an `experimental_appOverlay` listener that turns an
  agent's open request into navigation to the Marimo pane when the matching
  thread is visible or the Marimo panel is already open.

## Requirements

- BB with plugin SDK `>=0.6.255` and a `bb.host` entry.
- `marimo` on the notebook machine's `PATH`, or `uvx` / `uv` (the default
  auto-detection order is `marimo`, then `uvx marimo`, then
  `uv tool run marimo`).
- For remote browsers, BB Connect remote access (`bb connect on`), or set the
  plugin connection mode to `loopback` when the browser runs on the same
  machine as the notebook.

## Install

From this directory:

```sh
npm install
bb plugin install .
```

After editing sources:

```sh
bb plugin reload marimo
# or, while developing:
bb plugin dev
```

## Settings

| Setting | Default | Effect |
| --- | --- | --- |
| `connectionMode` | `auto` | `auto` tries the BB Connect tunnel, then loopback; `tunnel` requires the tunnel; `loopback` always returns `http://127.0.0.1:<port>`. |
| `useProjectEnvironment` | `true` | Prefer the notebook project's Python environment before global Marimo: nearest `.venv`/`venv` with a `marimo` executable, then `uv run --project` for a `pyproject.toml`, then `uv run --no-project --python` for a bare virtualenv. Falls back to global detection when no project environment is found. |
| `marimoCommand` | `""` | Explicit command override, such as `uvx marimo` or an absolute binary path. When set, project-environment detection is skipped. |
| `idleTimeoutMinutes` | `60` | Passed to `marimo --timeout`; a server with no browser connection shuts down after this many minutes. |
| `sandboxed` | `false` | When enabled, passes `--sandbox uv` instead of `--no-sandbox`. Requires `uv` on the notebook machine. |
| `watchFiles` | `false` | When enabled, passes `--watch` so external file edits reload the notebook. |

```sh
bb plugin config marimo
bb plugin config marimo set connectionMode loopback
bb plugin config marimo set sandboxed true
```

Settings are read when a session starts; no plugin reload is needed.

## Limitations

- Marimo runs on the selected machine; only hosts enrolled in BB can be used.
- Loopback mode only works when the browser and notebook are on the same
  machine. Remote browsers need BB Connect remote access for the tunnel.
- The plugin starts one Marimo process per `(machine, notebook, mode)` and
  keeps it alive until stopped or idle. It does not persist sessions across a
  BB server or host-worker restart.
- `.py` file openers are exclusive per extension in BB. If you choose Marimo
  for `.py`, non-Marimo Python files still render with BB's normal preview
  because the component delegates to `Original`.
- Agent execution needs an Edit session connected to the user's pane. If the
  pane has not opened yet, `marimo_execute` waits for `waitSeconds` (default
  10) and then reports Marimo's guidance; ask the user to open the pane or
  retry. App-mode sessions are intentionally read-only for agents.
- Agent tools rely on Marimo's `marimo pair` CLI and `marimo._code_mode` API;
  install a Marimo version that provides them.
