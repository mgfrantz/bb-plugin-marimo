import { PluginCliError, cliCommand, defineCli } from "@get-bb/plugin-sdk";
import {
  formatPairExecution,
  formatSessionLine,
  sessionSummary,
  type MarimoAgentService,
} from "./agent-service.js";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cliFailure(error: unknown, hint?: string): never {
  if (error instanceof PluginCliError) throw error;
  throw new PluginCliError(errorMessage(error), {
    code: "marimo_error",
    ...(hint === undefined ? {} : { hint }),
  });
}

export function buildMarimoCli(agent: MarimoAgentService) {
  return defineCli({
    name: "marimo",
    summary: "Inspect and edit live Marimo notebooks",
    description:
      "Work with Marimo notebooks running in BB: list live sessions, open a notebook in the user's Marimo pane, execute code in a live edit kernel through marimo._code_mode, and stop sessions.",
    commands: {
      sessions: cliCommand({
        summary: "List active Marimo notebook sessions",
        aliases: ["list"],
        options: {
          json: {
            type: "boolean",
            description: "Emit machine-readable JSON",
          },
        },
        async run({ options }, ctx) {
          try {
            const { workspace, sessions } = await agent.list(
              ctx.threadId ?? null,
              ctx.projectId ?? null,
            );
            if (options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  {
                    workspace,
                    sessions: sessions.map(sessionSummary),
                  },
                  null,
                  2,
                ),
              };
            }
            if (sessions.length === 0) {
              return { exitCode: 0, stdout: "No active Marimo sessions." };
            }
            return {
              exitCode: 0,
              stdout: [
                "Active Marimo sessions:",
                ...sessions.map(
                  (session) =>
                    `- ${formatSessionLine(session, workspace ?? undefined)}`,
                ),
              ].join("\n"),
            };
          } catch (error) {
            return cliFailure(error);
          }
        },
      }),

      open: cliCommand({
        summary: "Open or reuse a Marimo notebook in the user's pane",
        positionals: [
          {
            name: "path",
            description:
              "Notebook path relative to the workspace, or absolute on the current machine",
            required: true,
          },
        ],
        options: {
          mode: {
            type: "enum",
            values: ["edit", "run"],
            default: "edit",
            description: "edit opens the editor; run opens the read-only App",
          },
          "no-pane": {
            type: "boolean",
            description: "Do not navigate the user's Marimo pane",
          },
          json: {
            type: "boolean",
            description: "Emit machine-readable JSON",
          },
        },
        async run({ options, positionals }, ctx) {
          try {
            const session = await agent.open({
              threadId: ctx.threadId ?? null,
              projectId: ctx.projectId ?? null,
              path: positionals.path,
              mode: options.mode as "edit" | "run",
              notify: !options["no-pane"],
            });
            if (options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(sessionSummary(session), null, 2),
              };
            }
            return {
              exitCode: 0,
              stdout: `Opened Marimo ${session.mode} session ${session.id} for ${session.path}`,
            };
          } catch (error) {
            return cliFailure(
              error,
              "Use `bb marimo open <path> --mode edit`, or check the path and workspace.",
            );
          }
        },
      }),

      execute: cliCommand({
        summary: "Run Python in a live Marimo edit kernel via code mode",
        description:
          "Runs Python through `marimo pair execute` against an open edit session. Use marimo._code_mode in the code to inspect cells, create/edit/delete cells, and run cells. The user sees changes live.",
        options: {
          code: {
            type: "string",
            required: true,
            description:
              "Python code to run in the live notebook kernel (pass multiline code as one shell string)",
          },
          session: {
            type: "string",
            description: "Session id from `bb marimo sessions`",
          },
          path: {
            type: "string",
            description:
              "Notebook path relative to the workspace or absolute; opens in Edit mode if needed",
          },
          wait: {
            type: "integer",
            min: 0,
            max: 60,
            default: 10,
            description:
              "Seconds to wait for the user's pane to open the notebook before failing",
          },
          json: {
            type: "boolean",
            description: "Emit machine-readable JSON",
          },
        },
        async run({ options }, ctx) {
          try {
            const { session, result } = await agent.execute({
              threadId: ctx.threadId ?? null,
              projectId: ctx.projectId ?? null,
              sessionId: options.session ?? null,
              path: options.path ?? null,
              code: options.code,
              waitSeconds: options.wait,
              ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
            });
            if (options.json) {
              return {
                exitCode: result.success ? 0 : 1,
                stdout: JSON.stringify(
                  { session: sessionSummary(session), result },
                  null,
                  2,
                ),
              };
            }
            const text = formatPairExecution(result);
            return result.success
              ? { exitCode: 0, stdout: text }
              : { exitCode: 1, stderr: text };
          } catch (error) {
            return cliFailure(
              error,
              "Use `bb marimo sessions` to find a session id, or `bb marimo open <path> --mode edit` first.",
            );
          }
        },
      }),

      stop: cliCommand({
        summary: "Stop a live Marimo notebook server",
        options: {
          session: {
            type: "string",
            description: "Session id from `bb marimo sessions`",
          },
          path: {
            type: "string",
            description:
              "Notebook path relative to the workspace or absolute to select the session",
          },
          json: {
            type: "boolean",
            description: "Emit machine-readable JSON",
          },
        },
        async run({ options }, ctx) {
          try {
            const session = await agent.stop({
              threadId: ctx.threadId ?? null,
              projectId: ctx.projectId ?? null,
              sessionId: options.session ?? null,
              path: options.path ?? null,
            });
            if (options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  { stopped: true, session: sessionSummary(session) },
                  null,
                  2,
                ),
              };
            }
            return {
              exitCode: 0,
              stdout: `Stopped Marimo session ${session.id} for ${session.path}.`,
            };
          } catch (error) {
            return cliFailure(
              error,
              "Run `bb marimo sessions` to see active session ids.",
            );
          }
        },
      }),
    },
  });
}
