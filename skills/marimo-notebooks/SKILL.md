---
name: marimo-notebooks
description: "Collaborate with the user in live Marimo notebooks in BB: open notebooks in the Marimo pane, inspect and edit cells through marimo._code_mode, and stop sessions when done. Use when the user asks to build, edit, debug, or run a Marimo notebook/dashboard alongside them."
---

# Marimo notebooks in BB

The Marimo plugin runs the real Marimo server inside a BB pane. A live
**Edit** session lets you and the user work on the same notebook kernel: your
cell edits and runs appear immediately in the user's pane, and the notebook
file is saved through Marimo's code mode.

## Tools

- `marimo_sessions` — list active sessions (`id`, mode, path, machine).
- `marimo_open` — start or reuse a session and show it in the right side panel
  of the user's current thread. Accepts a workspace-relative or absolute path
  and `mode: "edit"` (default) or `"run"` (read-only dashboard).
- `marimo_execute` — run Python in a live **edit** session's kernel through
  `marimo._code_mode`. Omit `sessionId` when the current workspace has one
  edit session, or pass `path` to open it in Edit mode if needed.
- `marimo_stop` — stop a session by `sessionId` or `path`.

The same operations are available from the shell:

```sh
bb marimo sessions [--json]
bb marimo open <path> [--mode edit|run] [--no-pane] [--json]
bb marimo execute --session <id> --code 'print("hi")'
bb marimo execute --path examples/hello.py --code '...'
bb marimo stop --session <id>
```

## Collaborative workflow

1. Run `marimo_sessions` (or `bb marimo sessions`) before touching a notebook.
2. If no edit session matches, call `marimo_open` with the notebook path. It
   opens the notebook in the thread's right side panel beside the chat. Wait
   for the user's pane to connect;
   `marimo_execute` waits up to 10 seconds by default (pass `waitSeconds` or
   `--wait` to adjust).
3. Inspect cells, edit cells, and run cells via `marimo_execute`. Do **not**
   edit an open notebook file directly with file tools; use code mode so the
   live kernel and the user's view stay in sync.
4. Run cells after creating or editing them. Check errors/output and iterate
   with the user.
5. Use App mode (`mode: "run"`) only for presenting; it is read-only. Switch
   back to Edit mode when you need to change cells.
6. Stop sessions you opened only for a one-off task with `marimo_stop`, unless
   the user wants to keep working in them.

## Code-mode rules

Inside `marimo_execute` code, use top-level async and never `await ctx`
methods:

```python
import marimo._code_mode as cm

async with cm.get_context() as ctx:
    for cid, cell in ctx.cells.items():
        print(cid, cell.status, repr(cell.code), cell.errors)
    cid = ctx.create_cell("x = 1")
    ctx.run_cell(cid)
```

- Cells are the unit of work. Edits persist through code mode; the kernel
  keeps variables between cells.
- Cells do not run on creation. Call `ctx.run_cell(cid)` after
  `ctx.create_cell` or `ctx.edit_cell`.
- Edit an existing cell with `ctx.edit_cell(cid, code)`. If an empty cell
  exists, edit it instead of creating another.
- `ctx.delete_cell(cid)` drops that cell's variables. Ask the user before
  deleting meaningful work.
- Install packages with `ctx.packages.add("pkg>=1")`, never `pip` or `uv`
  directly; confirm with the user when they did not ask for an install.
- `cell.console_outputs` holds captured cell prints; your own `print()` in the
  code-mode script is returned as stdout.
- If execution reports that the headless server has no session, the user's
  pane has not opened/connected yet: ask them to open the notebook or retry.
- Do not edit the notebook file directly while the session is open. In App
  mode only inspect/run, without code-mode edits.

For deeper guidance from Marimo itself on the notebook machine, run:

```sh
marimo pair docs
marimo pair docs gotchas
marimo pair docs notebook-improvements
```
