import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  formatPairExecution,
  formatSessionLine,
  type MarimoAgentService,
} from "./agent-service.js";

export const AGENT_TOOL_NAMES = [
  "marimo_sessions",
  "marimo_open",
  "marimo_execute",
  "marimo_stop",
] as const;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorResult(error: unknown) {
  return {
    content: [{ type: "text" as const, text: errorText(error) }],
    isError: true,
  };
}

const CODE_MODE_INSTRUCTIONS = `Run Python in the open notebook's live kernel through marimo._code_mode. Cells are the unit of work; code-mode edits persist to the notebook file and the user sees them live in the Marimo pane.

Use top-level async (do not await ctx methods, and do not edit the notebook file directly while the session is open):
import marimo._code_mode as cm
async with cm.get_context() as ctx:
    for cid, cell in ctx.cells.items():
        print(cid, cell.status, repr(cell.code), cell.errors)
    cid = ctx.create_cell("x = 1")
    ctx.run_cell(cid)

Cells do not run on creation. Call ctx.run_cell(cid) after ctx.create_cell or ctx.edit_cell. Use ctx.delete_cell(cid) only when needed; it drops the cell's variables, so ask the user first. If an empty cell exists, edit it instead of creating one. Install packages with ctx.packages.add("pkg>=1"), never pip or uv directly unless the user asked. If the result says the headless server has no session, the user's pane has not connected yet: ask them to open the notebook or retry.`;

export function registerAgentTools(
  bb: BbPluginApi,
  agent: MarimoAgentService,
): void {
  bb.agents.registerTool({
    name: "marimo_sessions",
    description:
      "List active Marimo notebook servers in BB with session ids, paths, modes, and machines. Use before marimo_execute when more than one notebook may be open.",
    presentation: {
      label: {
        pending: "Listing Marimo sessions",
        completed: "Listed Marimo sessions",
      },
      icon: { glyph: "marimo/notebook" },
    },
    parameters: z.object({}),
    async execute(_params, ctx) {
      try {
        const { workspace, sessions } = await agent.list(
          ctx.threadId,
          ctx.projectId,
        );
        if (sessions.length === 0) {
          return "No active Marimo sessions. Use marimo_open with a notebook path to start one.";
        }
        return [
          "Active Marimo sessions:",
          ...sessions.map(
            (session) => `- ${formatSessionLine(session, workspace ?? undefined)}`,
          ),
        ].join("\n");
      } catch (error) {
        return errorResult(error);
      }
    },
  });

  bb.agents.registerTool({
    name: "marimo_open",
    description:
      "Open or reuse a Marimo notebook session and show it in the user's Marimo pane. Use Edit mode when you and the user will work on cells together; App mode is a read-only dashboard.",
    instructions:
      "marimo_open accepts a workspace-relative or absolute notebook path. After opening, use marimo_execute with the returned session id to inspect and change cells.",
    presentation: {
      label: {
        pending: "Opening Marimo notebook",
        completed: "Opened Marimo notebook",
      },
      icon: { glyph: "marimo/notebook" },
    },
    parameters: z.object({
      path: z
        .string()
        .min(1)
        .describe(
          "Notebook path relative to the current workspace, or an absolute path on the current machine.",
        ),
      mode: z
        .enum(["edit", "run"])
        .optional()
        .describe(
          "edit (default) opens the editor; run opens the read-only App dashboard.",
        ),
    }),
    async execute({ path, mode }, ctx) {
      try {
        const session = await agent.open({
          threadId: ctx.threadId,
          projectId: ctx.projectId,
          path,
          mode: mode ?? "edit",
          notify: true,
        });
        const next =
          session.mode === "edit"
            ? "Use marimo_execute with this sessionId to inspect or edit cells."
            : "App mode is read-only; open in edit mode to let the agent modify cells.";
        return `Opened Marimo ${session.mode} session ${session.id} for ${session.path} in the user's pane.\n${next}`;
      } catch (error) {
        return errorResult(error);
      }
    },
  });

  bb.agents.registerTool({
    name: "marimo_execute",
    description:
      "Run Python in a live Marimo edit session's kernel using marimo._code_mode: inspect cells, create/edit/delete cells, run cells, and install packages. Changes persist and appear live in the user's Marimo pane.",
    instructions: CODE_MODE_INSTRUCTIONS,
    presentation: {
      label: {
        pending: "Running in Marimo notebook",
        completed: "Ran in Marimo notebook",
      },
      icon: { glyph: "marimo/notebook" },
    },
    parameters: z.object({
      code: z
        .string()
        .min(1)
        .max(200_000)
        .describe(
          "Python code to run in the live notebook kernel via marimo._code_mode.",
        ),
      sessionId: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Session id from marimo_sessions. Omit when this workspace has one edit session or pass path.",
        ),
      path: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Notebook path relative to the workspace or absolute. Opens the notebook in Edit mode if it is not open yet.",
        ),
      waitSeconds: z
        .number()
        .int()
        .min(0)
        .max(60)
        .optional()
        .describe(
          "Seconds to wait for the user's pane to connect before failing (default 10).",
        ),
    }),
    async execute(params, ctx) {
      try {
        const { session, result } = await agent.execute({
          threadId: ctx.threadId,
          projectId: ctx.projectId,
          sessionId: params.sessionId ?? null,
          path: params.path ?? null,
          code: params.code,
          waitSeconds: params.waitSeconds ?? 10,
          signal: ctx.signal,
        });
        const text = formatPairExecution(result);
        return result.success
          ? `${text}`
          : {
              content: [
                {
                  type: "text" as const,
                  text: `${text}\n(session ${session.id})`,
                },
              ],
              isError: true,
            };
      } catch (error) {
        return errorResult(error);
      }
    },
  });

  bb.agents.registerTool({
    name: "marimo_stop",
    description:
      "Stop a live Marimo notebook server. Pass a session id from marimo_sessions, or a notebook path to stop the matching session. Use when you are done with a notebook the agent opened.",
    presentation: {
      label: {
        pending: "Stopping Marimo server",
        completed: "Stopped Marimo server",
      },
      icon: { glyph: "Square" },
    },
    parameters: z.object({
      sessionId: z
        .string()
        .min(1)
        .optional()
        .describe("Session id from marimo_sessions."),
      path: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Notebook path relative to the workspace or absolute to select the matching session.",
        ),
    }),
    async execute(params, ctx) {
      try {
        const session = await agent.stop({
          threadId: ctx.threadId,
          projectId: ctx.projectId,
          sessionId: params.sessionId ?? null,
          path: params.path ?? null,
        });
        return `Stopped Marimo session ${session.id} for ${session.path}.`;
      } catch (error) {
        return errorResult(error);
      }
    },
  });
}
