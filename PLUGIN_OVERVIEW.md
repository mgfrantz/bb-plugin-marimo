Open and edit Marimo notebooks in BB without leaving the app. This plugin is a
thin pane around the real Marimo server, so editing, kernels, outputs, and
dashboard presentation all come from Marimo itself.

## What you get

- A **Marimo** page in BB's sidebar with notebook discovery across project
  folders, absolute-path opening, and new-notebook creation.
- An embedded **Edit** view powered by `marimo edit` and an **App** view
  powered by `marimo run`.
- An optional `.py` file opener that detects Marimo notebooks and opens them
  in the embedded editor; ordinary Python files fall back to BB's preview.
- A **Marimo** tab in the right side panel of threads, so agent-opened
  notebooks sit beside the conversation by default.
- Toolbar controls for reloading the pane, restarting or stopping the server,
  copying the access token for external browsers, and opening the session in
  a new tab.
- Native agent tools (`marimo_sessions`, `marimo_open`, `marimo_execute`,
  `marimo_stop`) plus a `bb marimo` CLI and a bundled skill. Agents can open a
  notebook in the user's pane and inspect, edit, and run cells through
  Marimo's live code-mode API while the user watches and collaborates in real
  time.

## How it runs

Each notebook gets a Marimo server on the selected machine, bound to loopback
and protected by a random token. The plugin exposes that port through BB
Connect when available, or falls back to loopback with a warning. Idle
servers time out automatically, and stopping or unloading the plugin stops its
processes. For collaboration, native tools run `marimo pair execute` against
live Edit sessions; changes go through code mode so the notebook file and the
user's pane stay in sync.

## Requirements

Marimo must be available on the notebook machine: in the project's `.venv`
or `pyproject.toml`/`uv` environment, or globally through `marimo`, `uvx`, or
`uv`. Remote browsers need BB Connect remote access; local browsers can use
loopback mode.
