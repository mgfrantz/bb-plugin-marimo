import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import type { OpenTarget, SessionInfo, SessionMode } from "../../contract.js";
import {
  MarimoSessionManager,
  type PairExecution,
} from "./session-manager.js";

const OPEN_REQUEST_CHANNEL = "marimo:open-request";

export interface AgentWorkspace {
  readonly hostId: string;
  readonly root: string | null;
  readonly projectId: string | null;
}

export interface AgentOpenArgs {
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly path: string;
  readonly mode: SessionMode;
  readonly notify?: boolean;
}

export interface AgentExecuteArgs {
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly sessionId?: string | null;
  readonly path?: string | null;
  readonly code: string;
  readonly waitSeconds?: number;
  readonly signal?: AbortSignal;
}

export interface AgentStopArgs {
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly sessionId?: string | null;
  readonly path?: string | null;
}

export interface AgentExecutionContext {
  readonly host: { readonly id: string } | null;
  readonly environment: { readonly path: string | null } | null;
}

function normalizeSlashes(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function isAbsolutePath(filePath: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|[\\/])/.test(filePath);
}

function trimRoot(root: string): string {
  const normalized = normalizeSlashes(root);
  return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

export function formatPairExecution(result: PairExecution): string {
  if (result.success) {
    const parts: string[] = [];
    if (result.stdout.trim() !== "") parts.push(result.stdout.trimEnd());
    if (result.output !== null && result.output.trim() !== "") {
      parts.push(result.output.trimEnd());
    }
    if (result.stderr.trim() !== "") {
      parts.push(`stderr:\n${result.stderr.trimEnd()}`);
    }
    return parts.length === 0 ? "Completed with no output." : parts.join("\n");
  }

  const lines = [
    `Marimo execution failed${result.error === null ? "." : `: ${result.error}`}`,
  ];
  if (result.stderr.trim() !== "") {
    lines.push(`stderr:\n${result.stderr.trimEnd()}`);
  }
  if (result.stdout.trim() !== "") {
    lines.push(`stdout:\n${result.stdout.trimEnd()}`);
  }
  if (result.next !== null && result.next.trim() !== "") {
    lines.push(`Next:\n${result.next.trimEnd()}`);
  }
  return lines.join("\n");
}

export interface SessionSummary {
  readonly id: string;
  readonly hostId: string;
  readonly path: string;
  readonly root: string | null;
  readonly name: string;
  readonly mode: SessionMode;
  readonly transport: SessionInfo["transport"];
  readonly startedAt: number;
  readonly warning: string | null;
  readonly environment: string;
}

export function sessionSummary(session: SessionInfo): SessionSummary {
  return {
    id: session.id,
    hostId: session.hostId,
    path: session.path,
    root: session.root,
    name: session.name,
    mode: session.mode,
    transport: session.transport,
    startedAt: session.startedAt,
    warning: session.warning,
    environment: session.environment,
  };
}

export function formatSessionLine(
  session: SessionInfo,
  currentWorkspace?: AgentWorkspace,
): string {
  const marker =
    currentWorkspace !== undefined &&
    thisWorkspaceMatches(session, currentWorkspace)
      ? " (current workspace)"
      : "";
  return `${session.id}  ${session.mode}  ${session.path}  [host ${session.hostId}]  [${session.environment}]${marker}`;
}

function thisWorkspaceMatches(
  session: SessionInfo,
  workspace: AgentWorkspace,
): boolean {
  if (session.hostId !== workspace.hostId) return false;
  if (workspace.root === null) return true;
  const root = trimRoot(workspace.root);
  const sessionPath = normalizeSlashes(session.path);
  if (session.root !== null && trimRoot(session.root) === root) return true;
  return sessionPath === root || sessionPath.startsWith(`${root}/`);
}

function matchesPathHint(
  session: SessionInfo,
  workspace: AgentWorkspace,
  pathHint: string,
): boolean {
  const hint = pathHint.startsWith("./") ? pathHint.slice(2) : pathHint;
  if (isAbsolutePath(hint)) {
    return normalizeSlashes(session.path) === normalizeSlashes(hint);
  }
  if (workspace.root !== null) {
    const root = trimRoot(workspace.root);
    const sessionPath = normalizeSlashes(session.path);
    if (sessionPath.startsWith(`${root}/`)) {
      return sessionPath.slice(root.length + 1) === normalizeSlashes(hint);
    }
  }
  return normalizeSlashes(session.path).endsWith(`/${normalizeSlashes(hint)}`);
}

export class MarimoAgentService {
  constructor(
    private readonly bb: BbPluginApi,
    private readonly manager: MarimoSessionManager,
  ) {}

  async resolveWorkspace(
    threadId: string | null,
    projectId: string | null,
  ): Promise<AgentWorkspace> {
    let effectiveProjectId = projectId;
    let hostId: string | null = null;
    let root: string | null = null;

    if (threadId !== null) {
      try {
        const thread = await this.bb.sdk.threads.get({ threadId });
        if (effectiveProjectId === null) effectiveProjectId = thread.projectId;
        if (thread.environmentId !== null) {
          const environment = await this.bb.sdk.environments.get({
            environmentId: thread.environmentId,
          });
          hostId = environment.hostId;
          root = environment.path;
        }
      } catch {
        // Fall through to the project.
      }
    }

    if (effectiveProjectId !== null) {
      try {
        const project = await this.bb.sdk.projects.get({
          projectId: effectiveProjectId,
        });
        const sources = project.sources ?? [];
        const preferred =
          (hostId === null
            ? undefined
            : sources.find((source) => source.hostId === hostId)) ??
          sources.find((source) => source.isDefault) ??
          sources[0];
        if (preferred !== undefined) {
          if (hostId === null) hostId = preferred.hostId;
          if (root === null && (hostId === preferred.hostId)) {
            root = preferred.path;
          }
        }
      } catch {
        // Fall through to the primary host.
      }
    }

    if (hostId === null) {
      try {
        const config = await this.bb.sdk.system.config();
        hostId = config.primaryHostId ?? null;
      } catch {
        hostId = null;
      }
    }
    if (hostId === null) {
      try {
        const hosts = await this.bb.sdk.hosts.list();
        hostId =
          hosts.find((host) => host.status === "connected")?.id ?? null;
      } catch {
        hostId = null;
      }
    }
    if (hostId === null) {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: "No BB machine is available for this notebook.",
      });
    }

    return { hostId, root, projectId: effectiveProjectId };
  }

  private notifyOpen(threadId: string, session: SessionInfo): void {
    this.bb.realtime.publish(OPEN_REQUEST_CHANNEL, {
      threadId,
      sessionId: session.id,
      hostId: session.hostId,
      root: session.root,
      path: session.path,
      mode: session.mode,
    });
  }

  async list(
    threadId: string | null,
    projectId: string | null,
  ): Promise<{
    workspace: AgentWorkspace | null;
    sessions: SessionInfo[];
  }> {
    let workspace: AgentWorkspace | null = null;
    try {
      workspace = await this.resolveWorkspace(threadId, projectId);
    } catch {
      workspace = null;
    }
    return { workspace, sessions: this.manager.listSessions() };
  }

  async open(args: AgentOpenArgs): Promise<SessionInfo> {
    const workspace = await this.resolveWorkspace(
      args.threadId,
      args.projectId,
    );
    const target: OpenTarget = {
      kind: "path",
      hostId: workspace.hostId,
      root: isAbsolutePath(args.path) ? null : workspace.root,
      path: args.path,
    };
    if (target.kind === "path" && target.root === null && !isAbsolutePath(args.path)) {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message:
          "This thread has no workspace folder; pass an absolute notebook path.",
      });
    }
    const session = await this.manager.open(target, args.mode);
    if (args.notify !== false && args.threadId !== null) {
      this.notifyOpen(args.threadId, session);
    }
    return session;
  }

  private sessionsForWorkspace(
    workspace: AgentWorkspace,
    pathHint: string | null,
    modes: readonly SessionMode[],
  ): SessionInfo[] {
    return this.manager
      .listSessions()
      .filter((session) => modes.includes(session.mode))
      .filter((session) => {
        if (
          pathHint !== null &&
          pathHint !== "" &&
          matchesPathHint(session, workspace, pathHint)
        ) {
          return session.hostId === workspace.hostId;
        }
        if (pathHint !== null && pathHint !== "") return false;
        return thisWorkspaceMatches(session, workspace);
      });
  }

  private ambiguous(
    matches: readonly SessionInfo[],
    action: string,
  ): never {
    const lines = matches
      .map(
        (session) =>
          `- ${session.id} (${session.mode}): ${JSON.stringify(session.path)}`,
      )
      .join("\n");
    throw new experimental_PluginRpcRefusal({
      code: "invalid",
      message: `${action}: multiple Marimo sessions match. Pass sessionId explicitly:\n${lines}`,
    });
  }

  async execute(args: AgentExecuteArgs): Promise<{
    session: SessionInfo;
    result: PairExecution;
  }> {
    const workspace = await this.resolveWorkspace(
      args.threadId,
      args.projectId,
    );

    let session: SessionInfo | null = null;
    if (args.sessionId !== undefined && args.sessionId !== null) {
      session =
        this.manager
          .listSessions()
          .find((candidate) => candidate.id === args.sessionId) ?? null;
      if (session === null) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `No active Marimo session with id ${args.sessionId}. Run marimo_sessions to see active sessions.`,
        });
      }
    } else {
      const matches = this.sessionsForWorkspace(
        workspace,
        args.path ?? null,
        ["edit"],
      );
      if (matches.length > 1) {
        this.ambiguous(matches, "Cannot choose a Marimo session");
      } else if (matches.length === 1) {
        session = matches[0]!;
      } else if (args.path !== undefined && args.path !== null) {
        session = await this.open({
          threadId: args.threadId,
          projectId: args.projectId,
          path: args.path,
          mode: "edit",
          notify: true,
        });
      } else {
        const other = this.manager
          .listSessions()
          .filter(
            (candidate) =>
              thisWorkspaceMatches(candidate, workspace) &&
              candidate.mode === "run",
          );
        const hint =
          other.length === 0
            ? "Use marimo_open to start one, or pass path/sessionId."
            : "Only App (read-only) sessions are open; open the notebook in Edit mode first.";
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `No active Marimo edit session for this workspace. ${hint}`,
        });
      }
    }

    if (session.mode !== "edit") {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: `Marimo session ${session.id} is in App (read-only) mode. Open the notebook in Edit mode to run agent code.`,
      });
    }

    const waitSeconds = Math.min(60, Math.max(0, args.waitSeconds ?? 10));
    const result = await this.manager.executeSession(session.id, args.code, {
      waitForSessionMs: Math.round(waitSeconds * 1000),
      ...(args.signal === undefined ? {} : { signal: args.signal }),
    });
    return { session, result };
  }

  async stop(args: AgentStopArgs): Promise<SessionInfo> {
    const workspace = await this.resolveWorkspace(
      args.threadId,
      args.projectId,
    );
    let session: SessionInfo | null = null;
    if (args.sessionId !== undefined && args.sessionId !== null) {
      session =
        this.manager
          .listSessions()
          .find((candidate) => candidate.id === args.sessionId) ?? null;
    } else {
      const matches = this.sessionsForWorkspace(
        workspace,
        args.path ?? null,
        ["edit", "run"],
      );
      if (matches.length > 1) {
        this.ambiguous(matches, "Cannot choose a Marimo session to stop");
      } else if (matches.length === 1) {
        session = matches[0]!;
      }
    }
    if (session === null) {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message:
          args.sessionId !== undefined && args.sessionId !== null
            ? `No active Marimo session with id ${args.sessionId}.`
            : "No matching active Marimo session. Run marimo_sessions to see active sessions.",
      });
    }
    await this.manager.stop(session.id);
    return session;
  }

  instructionsForContext(context: AgentExecutionContext): string | null {
    if (context.host === null || context.environment === null) return null;
    const root = context.environment.path;
    const sessions = this.manager
      .listSessions()
      .filter((session) => session.mode === "edit")
      .filter((session) => session.hostId === context.host?.id)
      .filter((session) => {
        if (root === null) return true;
        const normalizedRoot = trimRoot(root);
        const normalizedSession = normalizeSlashes(session.path);
        return (
          normalizedSession === normalizedRoot ||
          normalizedSession.startsWith(`${normalizedRoot}/`) ||
          (session.root !== null &&
            trimRoot(session.root) === normalizedRoot)
        );
      });
    if (sessions.length === 0) return null;
    const lines = sessions.map(
      (session) =>
        `- ${session.id}: ${JSON.stringify(session.path)} (host ${session.hostId})`,
    );
    return [
      "Marimo collaboration: a live Marimo edit session is open in this workspace.",
      ...lines,
      "Use marimo_execute with that sessionId (or path) to inspect cells, edit cells, and run them with marimo._code_mode. The user sees edits and outputs live in the Marimo pane. Do not edit the notebook file directly while the session is open; ask before deleting cells, and use ctx.packages.add for package installs.",
    ].join("\n");
  }
}

