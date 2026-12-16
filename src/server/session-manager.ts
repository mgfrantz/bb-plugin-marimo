import { randomUUID } from "node:crypto";
import * as path from "node:path";
import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import {
  hostContract,
  hostSignals,
  recentNotebookSchema,
  type FileSource,
  type HostSummary,
  type OpenTarget,
  type ProjectSummary,
  type RecentNotebook,
  type SessionInfo,
  type SessionMode,
  type TunnelIdentity,
} from "../../contract.js";
import { loopbackUrl, tunnelUrl } from "../shared/tunnel.js";
import { resolveOpenTarget, resolveSourceFile } from "./targets.js";

export interface MarimoSettings {
  readonly connectionMode: "auto" | "tunnel" | "loopback";
  readonly marimoCommand: string;
  readonly useProjectEnvironment: boolean;
  readonly idleTimeoutMinutes: number;
  readonly sandboxed: boolean;
  readonly watchFiles: boolean;
}

interface InternalSession {
  readonly id: string;
  readonly hostId: string;
  readonly path: string;
  readonly root: string | null;
  readonly name: string;
  readonly mode: SessionMode;
  readonly url: string;
  readonly transport: "tunnel" | "loopback";
  readonly startedAt: number;
  readonly warning: string | null;
  readonly environment: string;
  readonly port: number;
  readonly token: string;
  readonly key: string;
}

export interface PairExecution {
  readonly success: boolean;
  readonly outcome: string | null;
  readonly output: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error: string | null;
  readonly next: string | null;
  readonly exitCode: number;
}

const SESSIONS_CHANGED = "marimo:sessions";
const RECENTS_LIMIT = 20;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter((part) => part !== "");
  return parts.length === 0 ? filePath : parts[parts.length - 1]!;
}

function relativeToRoot(root: string, absolutePath: string): string | null {
  const relative = path.relative(path.resolve(root), path.resolve(absolutePath));
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    return null;
  }
  return relative.split(path.sep).join("/");
}

class TunnelExposureError extends Error {
  constructor(
    readonly port: number,
    message: string,
  ) {
    super(message);
    this.name = "TunnelExposureError";
  }
}

function refusal(error: unknown, hostId?: string): Error {
  if (error instanceof experimental_PluginRpcRefusal) return error;
  const prefix = hostId === undefined ? "Marimo" : `Marimo on ${hostId}`;
  return new experimental_PluginRpcRefusal({
    code: "invalid",
    message: `${prefix}: ${message(error)}`,
  });
}

function parsePairExecution(raw: {
  exitCode: number;
  stdout: string;
  stderr: string;
}): PairExecution {
  const trimmed = raw.stdout.trim();
  if (trimmed !== "") {
    try {
      const value: unknown = JSON.parse(trimmed);
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        const str = (key: string): string | null => {
          const entry = record[key];
          return typeof entry === "string" ? entry : null;
        };
        const outputValue = record.output;
        const output =
          outputValue === null || outputValue === undefined
            ? null
            : typeof outputValue === "string"
              ? outputValue
              : JSON.stringify(outputValue);
        return {
          success: record.success === true,
          outcome: str("outcome"),
          output,
          stdout: str("stdout") ?? raw.stdout,
          stderr: str("stderr") ?? raw.stderr,
          error: str("error"),
          next: str("next"),
          exitCode: raw.exitCode,
        };
      }
    } catch {
      // Not JSON; fall through to the raw process result.
    }
  }
  return {
    success: raw.exitCode === 0,
    outcome: null,
    output: null,
    stdout: raw.stdout,
    stderr: raw.stderr,
    error:
      raw.exitCode === 0
        ? null
        : raw.stderr.trim() ||
          raw.stdout.trim() ||
          `marimo pair execute exited with code ${raw.exitCode}`,
    next: null,
    exitCode: raw.exitCode,
  };
}

export class MarimoSessionManager {
  private readonly hostClient;
  private readonly sessions = new Map<string, InternalSession>();
  private readonly keyToId = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<SessionInfo>>();
  private readonly portsByHost = new Map<string, Set<number>>();
  private readonly declaredHosts = new Set<string>();
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    private readonly bb: BbPluginApi,
    private readonly getSettings: () => Promise<MarimoSettings>,
  ) {
    this.hostClient = bb.hosts.experimental_client({
      contract: hostContract,
      experimental_signals: hostSignals,
    });

    this.unsubscribers.push(
      this.hostClient.experimental_onSignal(
        "sessionChanged",
        ({ hostId, payload }) => {
          const session = this.sessions.get(payload.sessionId);
          if (session === undefined || session.hostId !== hostId) return;
          this.sessions.delete(session.id);
          if (this.keyToId.get(session.key) === session.id) {
            this.keyToId.delete(session.key);
          }
          this.removeTunnelPort(hostId, session.port);
          this.bb.log.info(
            `Marimo session ${session.id} ended for ${session.path}${
              payload.reason ? `: ${payload.reason}` : ""
            }`,
          );
          this.publish();
        },
      ),
    );

    this.unsubscribers.push(
      this.hostClient.experimental_onWorkerExit(({ hostId }) => {
        const removed = this.dropHostSessions(hostId);
        if (removed > 0) {
          this.bb.log.warn(
            `Notebook host worker exited on ${hostId}; dropped ${removed} Marimo session(s).`,
          );
          this.publish();
        }
      }),
    );
  }

  private publish(): void {
    this.bb.realtime.publish(SESSIONS_CHANGED, { at: Date.now() });
  }

  private toInfo(session: InternalSession): SessionInfo {
    return {
      id: session.id,
      hostId: session.hostId,
      path: session.path,
      root: session.root,
      name: session.name,
      mode: session.mode,
      url: session.url,
      token: session.token,
      transport: session.transport,
      startedAt: session.startedAt,
      warning: session.warning,
      environment: session.environment,
    };
  }

  listSessions(): SessionInfo[] {
    return Array.from(this.sessions.values())
      .sort((left, right) => right.startedAt - left.startedAt)
      .map((session) => this.toInfo(session));
  }

  async browse(): Promise<{
    hosts: HostSummary[];
    projects: ProjectSummary[];
    sessions: SessionInfo[];
  }> {
    const [rawProjects, hosts, config] = await Promise.all([
      this.bb.sdk.projects.list().catch(() => []),
      this.bb.sdk.hosts.list().catch(() => []),
      this.bb.sdk.system.config().catch(() => null),
    ]);
    const primaryId = config?.primaryHostId ?? null;
    const liveHosts = hosts.filter(
      (host) => host.lifecycle.phase !== "destroyed",
    );
    const hostsById = new Map(liveHosts.map((host) => [host.id, host]));
    const summaries: HostSummary[] = liveHosts.map((host) => ({
      id: host.id,
      name: host.name,
      status: host.status,
      isPrimary: host.id === primaryId,
    }));

    const projects: ProjectSummary[] = [];
    for (const project of rawProjects) {
      const sources = (project.sources ?? []).map((source) => ({
        hostId: source.hostId,
        hostName: hostsById.get(source.hostId)?.name ?? source.hostId,
        path: source.path,
        isDefault: source.isDefault,
      }));
      if (sources.length === 0) continue;
      projects.push({ id: project.id, name: project.name, sources });
    }

    return { hosts: summaries, projects, sessions: this.listSessions() };
  }

  async scan(
    hostId: string,
    root: string,
    force: boolean,
  ): Promise<{
    notebooks: Array<{ path: string; name: string }>;
    truncated: boolean;
  }> {
    try {
      return await this.hostClient.call(
        "scanNotebooks",
        { root, maxDepth: 6, limit: 200, force },
        { hostId, timeoutMs: 45_000 },
      );
    } catch (error) {
      throw refusal(error, hostId);
    }
  }

  private recentsKey(hostId: string, root: string): string {
    return `recents:${hostId}:${root}`;
  }

  private async readRecents(
    hostId: string,
    root: string,
  ): Promise<RecentNotebook[]> {
    let raw: unknown;
    try {
      raw = await this.bb.storage.kv.get<unknown>(
        this.recentsKey(hostId, root),
      );
    } catch (error) {
      this.bb.log.warn(`Could not read recent notebooks: ${message(error)}`);
      return [];
    }
    if (raw === undefined) return [];
    const parsed = recentNotebookSchema.array().safeParse(raw);
    if (!parsed.success) return [];
    return [...parsed.data].sort(
      (left, right) => right.lastOpenedAt - left.lastOpenedAt,
    );
  }

  private async recordRecent(
    hostId: string,
    root: string,
    absolutePath: string,
    mode: SessionMode,
  ): Promise<void> {
    const relative = relativeToRoot(root, absolutePath);
    if (relative === null) return;
    const current = await this.readRecents(hostId, root);
    const entry: RecentNotebook = {
      path: relative,
      name: baseName(absolutePath),
      mode,
      lastOpenedAt: Date.now(),
    };
    const next = [
      entry,
      ...current.filter((candidate) => candidate.path !== relative),
    ].slice(0, RECENTS_LIMIT);
    try {
      await this.bb.storage.kv.set(this.recentsKey(hostId, root), next);
    } catch (error) {
      this.bb.log.warn(`Could not record recent notebook: ${message(error)}`);
    }
  }

  async recents(
    hostId: string,
    root: string,
  ): Promise<{ notebooks: RecentNotebook[] }> {
    const stored = await this.readRecents(hostId, root);
    if (stored.length === 0) return { notebooks: [] };

    let existing: Set<string>;
    try {
      const result = await this.hostClient.call(
        "existingPaths",
        { root, paths: stored.map((entry) => entry.path) },
        { hostId, timeoutMs: 10_000 },
      );
      existing = new Set(result.existing);
    } catch {
      // Host unreachable: keep the stored list rather than hiding it.
      return { notebooks: stored };
    }

    const notebooks = stored.filter((entry) => existing.has(entry.path));
    if (notebooks.length !== stored.length) {
      try {
        await this.bb.storage.kv.set(
          this.recentsKey(hostId, root),
          notebooks,
        );
      } catch (error) {
        this.bb.log.warn(`Could not prune recent notebooks: ${message(error)}`);
      }
    }
    return { notebooks };
  }

  async classify(
    inputPath: string,
    source: FileSource,
  ): Promise<{
    absolutePath: string;
    exists: boolean;
    isFile: boolean;
    isMarimo: boolean;
    error: string | null;
  }> {
    let resolved;
    try {
      resolved = await resolveSourceFile(this.bb, source, inputPath);
    } catch (error) {
      throw refusal(error);
    }
    try {
      return await this.hostClient.call(
        "classifyFile",
        { root: resolved.root, path: resolved.path },
        { hostId: resolved.hostId, timeoutMs: 15_000 },
      );
    } catch (error) {
      throw refusal(error, resolved.hostId);
    }
  }

  async open(target: OpenTarget, mode: SessionMode): Promise<SessionInfo> {
    const settings = await this.getSettings();
    const resolved = await resolveOpenTarget(this.bb, target);
    let inspected;
    try {
      inspected = await this.hostClient.call(
        "resolveTarget",
        { root: resolved.root, path: resolved.path },
        { hostId: resolved.hostId, timeoutMs: 15_000 },
      );
    } catch (error) {
      throw refusal(error, resolved.hostId);
    }

    const absolutePath = inspected.absolutePath;
    if (mode === "run") {
      if (!inspected.exists || !inspected.isFile) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Notebook not found: ${absolutePath}`,
        });
      }
    } else if (inspected.exists && !inspected.isFile) {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: `Not a file: ${absolutePath}`,
      });
    } else if (!inspected.exists && !inspected.parentExists) {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: `Parent folder does not exist: ${absolutePath}`,
      });
    }

    const key = `${resolved.hostId}\0${absolutePath}\0${mode}`;
    const finish = async (info: SessionInfo): Promise<SessionInfo> => {
      if (resolved.root !== null) {
        await this.recordRecent(
          resolved.hostId,
          resolved.root,
          info.path,
          info.mode,
        );
      }
      return info;
    };

    const existingId = this.keyToId.get(key);
    if (existingId !== undefined) {
      const existing = this.sessions.get(existingId);
      if (existing !== undefined) return await finish(this.toInfo(existing));
      this.keyToId.delete(key);
    }

    const pending = this.inflight.get(key);
    if (pending !== undefined) return await finish(await pending);

    const start = this.startSession({
      hostId: resolved.hostId,
      root: resolved.root,
      absolutePath,
      mode,
      key,
      settings,
    });
    this.inflight.set(key, start);
    try {
      return await finish(await start);
    } finally {
      this.inflight.delete(key);
    }
  }

  private async startSession(args: {
    hostId: string;
    root: string | null;
    absolutePath: string;
    mode: SessionMode;
    key: string;
    settings: MarimoSettings;
  }): Promise<SessionInfo> {
    const { hostId, root, absolutePath, mode, key, settings } = args;
    let tunnel: TunnelIdentity | null = null;
    let warning: string | null = null;

    if (settings.connectionMode !== "loopback") {
      try {
        tunnel = await this.bb.hosts.ensureSharedPortTunnel(hostId);
      } catch (error) {
        if (settings.connectionMode === "tunnel") {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: `BB Connect tunnel is unavailable for ${hostId}: ${message(error)}. Enable remote access with \`bb connect on\`, or set the Marimo connection mode to loopback.`,
          });
        }
        warning = `BB Connect tunnel unavailable (${message(error)}); using loopback 127.0.0.1. The browser must be able to reach the notebook's machine.`;
      }
    }

    const sessionId = randomUUID();
    try {
      return await this.launchSession({
        sessionId,
        hostId,
        root,
        absolutePath,
        mode,
        key,
        settings,
        tunnel,
        warning,
      });
    } catch (error) {
      if (error instanceof TunnelExposureError) {
        if (settings.connectionMode === "auto") {
          return await this.launchSession({
            sessionId: randomUUID(),
            hostId,
            root,
            absolutePath,
            mode,
            key,
            settings,
            tunnel: null,
            warning: `${error.message}. Using loopback 127.0.0.1; the browser must be able to reach the notebook's machine.`,
          });
        }
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: error.message,
        });
      }
      throw error;
    }
  }

  private async launchSession(args: {
    sessionId: string;
    hostId: string;
    root: string | null;
    absolutePath: string;
    mode: SessionMode;
    key: string;
    settings: MarimoSettings;
    tunnel: TunnelIdentity | null;
    warning: string | null;
  }): Promise<SessionInfo> {
    const {
      sessionId,
      hostId,
      root,
      absolutePath,
      mode,
      key,
      settings,
      tunnel,
      warning,
    } = args;

    let started;
    try {
      started = await this.hostClient.call(
        "startSession",
        {
          sessionId,
          path: absolutePath,
          root,
          mode,
          command: settings.marimoCommand,
          useProjectEnvironment: settings.useProjectEnvironment,
          timeoutMinutes: settings.idleTimeoutMinutes,
          sandboxed: settings.sandboxed,
          watch: settings.watchFiles,
          tunnel,
        },
        { hostId, timeoutMs: 120_000 },
      );
    } catch (error) {
      throw refusal(error, hostId);
    }

    if (tunnel !== null) {
      const ports = this.portsByHost.get(hostId) ?? new Set<number>();
      ports.add(started.port);
      this.portsByHost.set(hostId, ports);
      try {
        this.pushSharedPorts(hostId);
      } catch (error) {
        this.removeTunnelPort(hostId, started.port);
        await this.hostClient
          .call(
            "stopSession",
            { sessionId },
            { hostId, timeoutMs: 10_000 },
          )
          .catch(() => {});
        throw new TunnelExposureError(
          started.port,
          `Could not expose Marimo port ${started.port} through BB Connect: ${message(error)}`,
        );
      }
    }

    const transport: "tunnel" | "loopback" =
      tunnel === null ? "loopback" : "tunnel";
    const url =
      tunnel === null
        ? loopbackUrl(started.port, started.token)
        : tunnelUrl(tunnel, started.port, started.token);
    const session: InternalSession = {
      id: sessionId,
      hostId,
      path: absolutePath,
      root,
      name: baseName(absolutePath),
      mode,
      url,
      transport,
      startedAt: Date.now(),
      warning,
      environment: started.environment,
      port: started.port,
      token: started.token,
      key,
    };
    this.sessions.set(sessionId, session);
    this.keyToId.set(key, sessionId);
    this.publish();
    return this.toInfo(session);
  }

  private pushSharedPorts(hostId: string): void {
    const ports = Array.from(this.portsByHost.get(hostId) ?? []).sort(
      (left, right) => left - right,
    );
    this.bb.hosts.declareSharedPorts(hostId, ports);
    if (ports.length === 0) this.declaredHosts.delete(hostId);
    else this.declaredHosts.add(hostId);
  }

  private removeTunnelPort(hostId: string, port: number): void {
    const ports = this.portsByHost.get(hostId);
    if (ports === undefined) return;
    ports.delete(port);
    if (ports.size === 0) this.portsByHost.delete(hostId);
    try {
      this.pushSharedPorts(hostId);
    } catch (error) {
      this.bb.log.warn(
        `Could not update shared ports for ${hostId}: ${message(error)}`,
      );
    }
  }

  private dropHostSessions(hostId: string): number {
    let removed = 0;
    for (const [id, session] of this.sessions) {
      if (session.hostId !== hostId) continue;
      this.sessions.delete(id);
      if (this.keyToId.get(session.key) === id) {
        this.keyToId.delete(session.key);
      }
      removed += 1;
    }
    this.portsByHost.delete(hostId);
    try {
      this.pushSharedPorts(hostId);
    } catch {
      // The daemon is already gone.
    }
    return removed;
  }

  async executeSession(
    sessionId: string,
    code: string,
    options: { waitForSessionMs: number; signal?: AbortSignal },
  ): Promise<PairExecution> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: `No active Marimo session with id ${sessionId}.`,
      });
    }
    if (session.mode !== "edit") {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: `Marimo session ${sessionId} is running in App (read-only) mode. Open the notebook in Edit mode to run agent code.`,
      });
    }
    let raw;
    try {
      raw = await this.hostClient.call(
        "pairExecute",
        {
          sessionId,
          code,
          timeoutMs: 120_000,
          waitForSessionMs: options.waitForSessionMs,
        },
        {
          hostId: session.hostId,
          timeoutMs: 130_000,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        },
      );
    } catch (error) {
      throw refusal(error, session.hostId);
    }
    return parsePairExecution(raw);
  }

  async stop(sessionId: string): Promise<{ stopped: boolean }> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return { stopped: false };

    this.sessions.delete(session.id);
    if (this.keyToId.get(session.key) === session.id) {
      this.keyToId.delete(session.key);
    }
    this.removeTunnelPort(session.hostId, session.port);
    try {
      await this.hostClient.call(
        "stopSession",
        { sessionId: session.id },
        { hostId: session.hostId, timeoutMs: 10_000 },
      );
    } catch (error) {
      this.bb.log.warn(
        `Could not stop Marimo session ${session.id} on ${session.hostId}: ${message(error)}`,
      );
    }
    this.publish();
    return { stopped: true };
  }

  async dispose(): Promise<void> {
    for (const unsubscribe of this.unsubscribers) {
      try {
        unsubscribe();
      } catch {
        // Ignore.
      }
    }
    this.unsubscribers.length = 0;

    const sessions = Array.from(this.sessions.values());
    const hostsToClear = Array.from(this.declaredHosts);
    this.sessions.clear();
    this.keyToId.clear();
    this.portsByHost.clear();
    this.declaredHosts.clear();

    await Promise.allSettled(
      sessions.map((session) =>
        this.hostClient.call(
          "stopSession",
          { sessionId: session.id },
          { hostId: session.hostId, timeoutMs: 8_000 },
        ),
      ),
    );
    for (const hostId of hostsToClear) {
      try {
        this.bb.hosts.declareSharedPorts(hostId, []);
      } catch {
        // The host may already be gone.
      }
    }
  }
}
