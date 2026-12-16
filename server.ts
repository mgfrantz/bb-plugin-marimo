import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { rpcContract } from "./contract.js";
import {
  AGENT_TOOL_NAMES,
  registerAgentTools,
} from "./src/server/agent-tools.js";
import { MarimoAgentService } from "./src/server/agent-service.js";
import { buildMarimoCli } from "./src/server/cli.js";
import {
  MarimoSessionManager,
  type MarimoSettings,
} from "./src/server/session-manager.js";

export { rpcContract } from "./contract.js";
export type {
  FileSource,
  HostSummary,
  OpenTarget,
  ProjectSummary,
  SessionInfo,
  SessionMode,
} from "./contract.js";

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");

  const settings = bb.settings.define({
    connectionMode: {
      type: "select",
      label: "Browser connection",
      description:
        "How the browser reaches the Marimo server. Auto uses a BB Connect tunnel and falls back to 127.0.0.1; loopback works only when the browser runs on the same machine as the notebook.",
      options: ["auto", "tunnel", "loopback"],
      experimental_optionLabels: {
        auto: "Auto (BB Connect tunnel, then loopback)",
        tunnel: "BB Connect tunnel only",
        loopback: "Loopback only (127.0.0.1)",
      },
      default: "auto",
    },
    marimoCommand: {
      type: "string",
      label: "Marimo command",
      description:
        "Explicit command that starts marimo, for example `marimo` or `uvx marimo`. Overrides project-environment detection when set; leave empty for automatic detection.",
      default: "",
    },
    idleTimeoutMinutes: {
      type: "number",
      label: "Idle timeout (minutes)",
      description:
        "Stop a Marimo server after this many minutes without a connected browser.",
      experimental_schema: z.number().int().min(1).max(1440),
      default: 60,
    },
    useProjectEnvironment: {
      type: "boolean",
      label: "Use project Python environment",
      description:
        "Prefer the notebook project's nearest .venv with marimo installed, uv pyproject, or .venv Python before falling back to the global marimo command. marimoCommand overrides this when set.",
      default: true,
    },
    sandboxed: {
      type: "boolean",
      label: "Run notebooks in a uv sandbox",
      description:
        "Pass --sandbox uv to Marimo so notebooks with inline dependencies install into an isolated environment. Requires uv on the notebook's machine.",
      default: false,
    },
    watchFiles: {
      type: "boolean",
      label: "Watch notebook files",
      description:
        "Pass --watch to Marimo so external file edits reload the notebook.",
      default: false,
    },
  });

  async function readSettings(): Promise<MarimoSettings> {
    const values = await settings.get();
    const connectionMode =
      values.connectionMode === "tunnel" ||
      values.connectionMode === "loopback"
        ? values.connectionMode
        : "auto";
    return {
      connectionMode,
      marimoCommand: String(values.marimoCommand ?? ""),
      useProjectEnvironment: values.useProjectEnvironment !== false,
      idleTimeoutMinutes: Number(values.idleTimeoutMinutes ?? 60),
      sandboxed: values.sandboxed === true,
      watchFiles: values.watchFiles === true,
    };
  }

  const manager = new MarimoSessionManager(bb, readSettings);

  bb.rpc.register(rpcContract, {
    browse: async () => await manager.browse(),
    scan: async ({ hostId, root, force }) =>
      await manager.scan(hostId, root, force),
    recents: async ({ hostId, root }) => await manager.recents(hostId, root),
    classify: async ({ path, source }) =>
      await manager.classify(path, source),
    open: async ({ target, mode }) => await manager.open(target, mode),
    sessions: () => ({ sessions: manager.listSessions() }),
    stop: async ({ sessionId }) => await manager.stop(sessionId),
  });

  const agent = new MarimoAgentService(bb, manager);
  registerAgentTools(bb, agent);
  bb.cli.register(buildMarimoCli(agent));
  bb.agents.configure((context) => {
    const instructions = agent.instructionsForContext(context);
    return {
      tools: [...AGENT_TOOL_NAMES],
      skills: ["marimo-notebooks"],
      ...(instructions === null ? {} : { instructions }),
    };
  });

  bb.onDispose(async () => {
    await manager.dispose();
    bb.log.info("disposed");
  });
}
