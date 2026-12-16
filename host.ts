import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as net from "node:net";
import * as path from "node:path";
import type { Duplex } from "node:stream";
import {
  experimental_defineHostEntry,
  type ExperimentalHostRpcContext,
  type ExperimentalHostWorkerLease,
} from "@get-bb/plugin-sdk/host";
import { hostContract, hostSignals, type HostSignals } from "./contract.js";
import {
  createMarimoNotebookDetector,
  type MarimoNotebookDetector,
} from "./src/shared/marimo.js";
import {
  loopbackOrigin,
  tunnelHostname,
  tunnelOrigin,
} from "./src/shared/tunnel.js";

const READY_TIMEOUT_MS = 90_000;
const READY_POLL_MS = 250;
const MAX_LOG_CHARS = 12_000;
const TAIL_LOG_CHARS = 2_000;
const MAX_SCAN_FILES = 5_000;
const DETECT_CHUNK_BYTES = 64 * 1024;
const DETECTION_CACHE_LIMIT = 20_000;
const SCAN_CACHE_LIMIT = 64;
const SCAN_CACHE_TTL_MS = 60_000;
const PAIR_OUTPUT_LIMIT = 200_000;

const SKIP_SCAN_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  ".venv",
  "venv",
  "env",
  "__pycache__",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".tox",
  "site-packages",
]);

interface SessionProxy {
  readonly server: http.Server;
  readonly sockets: Set<Duplex>;
}

interface ActiveSession {
  readonly sessionId: string;
  readonly child: ChildProcess;
  readonly port: number;
  publicPort: number;
  proxy: SessionProxy | null;
  readonly token: string;
  readonly tokenPath: string;
  readonly notebookPath: string;
  readonly invocation: Invocation;
  readonly lease: ExperimentalHostWorkerLease;
  readonly context: ExperimentalHostRpcContext<HostSignals>;
  readonly logs: string[];
  stopping: boolean;
  ready: boolean;
  exited: boolean;
  finalized: boolean;
  spawnError: string | null;
  cleanupPromise: Promise<void> | null;
}

const sessions = new Map<string, ActiveSession>();
let lifecycleBound = false;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isExecutableFile(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return false;
    await fs.access(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findOnPath(name: string): Promise<string | null> {
  const pathEnv = process.env.PATH ?? "";
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
      : [""];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const candidate = path.join(dir, name + extension);
      if (await isExecutableFile(candidate)) return candidate;
      if (process.platform === "win32") {
        const lower = path.join(dir, name + extension.toLowerCase());
        if (lower !== candidate && (await isExecutableFile(lower))) return lower;
      }
    }
  }
  return null;
}

function splitCommand(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!;
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      } else if (char === "\\" && quote === '"' && index + 1 < input.length) {
        index += 1;
        current += input[index]!;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (current !== "") {
        parts.push(current);
        current = "";
      }
    } else {
      current += char;
    }
  }
  if (quote !== null) {
    throw new Error("Unbalanced quote in the marimoCommand setting.");
  }
  if (current !== "") parts.push(current);
  return parts;
}

interface Invocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly description: string;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function candidateProjectDirs(
  notebookPath: string,
  workspaceRoot: string | null,
): Promise<string[]> {
  const start = path.dirname(path.resolve(notebookPath));
  const dirs: string[] = [];
  const resolvedRoot =
    workspaceRoot !== null && path.isAbsolute(workspaceRoot)
      ? path.resolve(workspaceRoot)
      : null;

  if (
    resolvedRoot !== null &&
    (start === resolvedRoot || start.startsWith(resolvedRoot + path.sep))
  ) {
    let current = start;
    while (true) {
      dirs.push(current);
      if (current === resolvedRoot) break;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return dirs;
  }

  let current = start;
  for (let depth = 0; depth < 10; depth += 1) {
    dirs.push(current);
    try {
      if ((await fs.stat(path.join(current, ".git"))).isDirectory()) break;
    } catch {
      // Keep walking.
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function venvExecutables(venvDir: string): {
  marimo: string;
  python: string;
} {
  if (process.platform === "win32") {
    return {
      marimo: path.join(venvDir, "Scripts", "marimo.exe"),
      python: path.join(venvDir, "Scripts", "python.exe"),
    };
  }
  return {
    marimo: path.join(venvDir, "bin", "marimo"),
    python: path.join(venvDir, "bin", "python"),
  };
}

async function resolveInvocation(options: {
  command: string;
  path: string;
  root: string | null;
  useProjectEnvironment: boolean;
}): Promise<Invocation> {
  const trimmed = options.command.trim();
  if (trimmed !== "") {
    const parts = splitCommand(trimmed);
    if (parts.length === 0) {
      throw new Error("The marimoCommand setting is empty after parsing.");
    }
    return {
      command: parts[0]!,
      args: parts.slice(1),
      description: `custom: ${trimmed}`,
    };
  }

  const uvPath = await findOnPath("uv");
  if (options.useProjectEnvironment) {
    const dirs = await candidateProjectDirs(options.path, options.root);
    for (const dir of dirs) {
      let dirPython: string | null = null;
      for (const venvName of [".venv", "venv"]) {
        const venvDir = path.join(dir, venvName);
        const executables = venvExecutables(venvDir);
        if (await isExecutableFile(executables.marimo)) {
          return {
            command: executables.marimo,
            args: [],
            description: `venv: ${venvDir}`,
          };
        }
        if (
          dirPython === null &&
          (await fileExists(executables.python))
        ) {
          dirPython = executables.python;
        }
      }

      if (
        (await fileExists(path.join(dir, "pyproject.toml"))) &&
        uvPath !== null
      ) {
        return {
          command: uvPath,
          args: ["run", "--project", dir, "--with", "marimo", "marimo"],
          description: `uv project: ${dir}`,
        };
      }

      if (dirPython !== null && uvPath !== null) {
        return {
          command: uvPath,
          args: [
            "run",
            "--no-project",
            "--python",
            dirPython,
            "--with",
            "marimo",
            "marimo",
          ],
          description: `uv venv: ${path.dirname(path.dirname(dirPython))}`,
        };
      }
    }
  }

  const candidates: Array<{
    name: string;
    args: string[];
    description: string;
  }> = [
    { name: "marimo", args: [], description: "global: marimo" },
    { name: "uvx", args: ["marimo"], description: "global: uvx marimo" },
    {
      name: "uv",
      args: ["tool", "run", "marimo"],
      description: "global: uv tool run marimo",
    },
  ];
  for (const candidate of candidates) {
    if (candidate.name === "uv" && uvPath !== null) {
      return {
        command: uvPath,
        args: candidate.args,
        description: candidate.description,
      };
    }
    if ((await findOnPath(candidate.name)) !== null) {
      return {
        command: candidate.name,
        args: candidate.args,
        description: candidate.description,
      };
    }
  }
  throw new Error(
    "The marimo CLI was not found on this machine. Install it with `uv tool install marimo` (or `pip install marimo`), or set the plugin's marimoCommand setting (for example `uvx marimo`).",
  );
}

function resolveInputPath(root: string | null, inputPath: string): string {
  if (inputPath.trim() === "") throw new Error("The path is empty.");
  if (inputPath.includes("\0")) throw new Error("The path contains a null byte.");
  if (path.isAbsolute(inputPath)) return path.normalize(inputPath);
  if (root === null || root === "") {
    throw new Error(`Path must be absolute: ${inputPath}`);
  }
  if (!path.isAbsolute(root)) {
    throw new Error(`Workspace root must be absolute: ${root}`);
  }
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, inputPath);
  const relative = path.relative(resolvedRoot, resolved);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path must stay inside the workspace: ${inputPath}`);
  }
  return resolved;
}

async function statTarget(targetPath: string): Promise<{
  exists: boolean;
  isFile: boolean;
  parentExists: boolean;
}> {
  try {
    const stat = await fs.stat(targetPath);
    return { exists: true, isFile: stat.isFile(), parentExists: true };
  } catch {
    let parentExists = false;
    try {
      parentExists = (await fs.stat(path.dirname(targetPath))).isDirectory();
    } catch {
      parentExists = false;
    }
    return { exists: false, isFile: false, parentExists };
  }
}

interface DetectionCacheEntry {
  readonly mtimeMs: number;
  readonly size: number;
  readonly isMarimo: boolean;
}

interface ScanResult {
  readonly notebooks: Array<{ path: string; name: string }>;
  readonly truncated: boolean;
}

const detectionCache = new Map<string, DetectionCacheEntry>();
const scanCache = new Map<string, { at: number; result: ScanResult }>();

function cacheDetection(filePath: string, entry: DetectionCacheEntry): void {
  if (detectionCache.size >= DETECTION_CACHE_LIMIT) detectionCache.clear();
  detectionCache.set(filePath, entry);
}

async function detectNotebookFile(filePath: string): Promise<boolean> {
  const info = await fs.stat(filePath);
  if (!info.isFile()) return false;
  const cached = detectionCache.get(filePath);
  if (
    cached !== undefined &&
    cached.mtimeMs === info.mtimeMs &&
    cached.size === info.size
  ) {
    return cached.isMarimo;
  }

  const handle = await fs.open(filePath, "r");
  let isMarimo = false;
  try {
    const detector: MarimoNotebookDetector = createMarimoNotebookDetector();
    const decoder = new TextDecoder("utf-8");
    const buffer = Buffer.alloc(DETECT_CHUNK_BYTES);
    let offset = 0;
    for (;;) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        buffer.length,
        offset,
      );
      if (bytesRead === 0) {
        detector.push(decoder.decode());
        isMarimo = detector.matched();
        break;
      }
      offset += bytesRead;
      if (
        detector.push(
          decoder.decode(buffer.subarray(0, bytesRead), { stream: true }),
        )
      ) {
        isMarimo = true;
        break;
      }
    }
  } finally {
    await handle.close().catch(() => {});
  }

  cacheDetection(filePath, {
    mtimeMs: info.mtimeMs,
    size: info.size,
    isMarimo,
  });
  return isMarimo;
}

function scanCacheKey(resolvedRoot: string, maxDepth: number, limit: number): string {
  return `${resolvedRoot}\0${maxDepth}\0${limit}`;
}

function invalidateScanCache(root: string | null): void {
  if (root === null) {
    scanCache.clear();
    return;
  }
  const resolved = path.resolve(root);
  for (const key of scanCache.keys()) {
    if (key.startsWith(`${resolved}\0`)) scanCache.delete(key);
  }
}

async function scanNotebooks(
  root: string,
  maxDepth: number,
  limit: number,
  force: boolean,
): Promise<ScanResult> {
  const resolvedRoot = path.resolve(root);
  const stat = await fs.stat(resolvedRoot);
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${resolvedRoot}`);
  }

  const cacheKey = scanCacheKey(resolvedRoot, maxDepth, limit);
  if (!force) {
    const cached = scanCache.get(cacheKey);
    if (cached !== undefined && Date.now() - cached.at < SCAN_CACHE_TTL_MS) {
      return cached.result;
    }
  }

  const notebooks: Array<{ path: string; name: string }> = [];
  let truncated = false;
  let visitedFiles = 0;

  async function walk(directory: string, depth: number): Promise<void> {
    if (truncated || depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (truncated) return;
      if (entry.name.startsWith(".")) continue;
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(entry.name)) continue;
        if (depth < maxDepth) await walk(entryPath, depth + 1);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".py")) continue;
      visitedFiles += 1;
      if (visitedFiles > MAX_SCAN_FILES) {
        truncated = true;
        return;
      }
      if (notebooks.length >= limit) {
        truncated = true;
        return;
      }
      try {
        if (await detectNotebookFile(entryPath)) {
          notebooks.push({
            path: path.relative(resolvedRoot, entryPath).split(path.sep).join("/"),
            name: entry.name,
          });
        }
      } catch {
        // Unreadable file: not a notebook we can open.
      }
    }
  }

  await walk(resolvedRoot, 1);
  const result: ScanResult = { notebooks, truncated };
  if (scanCache.size >= SCAN_CACHE_LIMIT) scanCache.clear();
  scanCache.set(cacheKey, { at: Date.now(), result });
  return result;
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : null;
      server.close(() => {
        if (port === null) reject(new Error("Could not allocate a local port."));
        else resolve(port);
      });
    });
  });
}

function sanitizeLogChunk(chunk: Buffer, token: string): string {
  const text = chunk.toString("utf8").split(token).join("***");
  return text;
}

function appendLog(session: ActiveSession, chunk: Buffer): void {
  const text = sanitizeLogChunk(chunk, session.token);
  if (text === "") return;
  session.logs.push(text);
  let total = session.logs.reduce((sum, part) => sum + part.length, 0);
  while (total > MAX_LOG_CHARS && session.logs.length > 1) {
    total -= session.logs.shift()!.length;
  }
}

function logTail(session: ActiveSession): string {
  return session.logs.join("").trim().slice(-TAIL_LOG_CHARS);
}

function cleanupSession(session: ActiveSession): Promise<void> {
  if (session.cleanupPromise === null) {
    session.cleanupPromise = (async () => {
      if (sessions.get(session.sessionId) === session) {
        sessions.delete(session.sessionId);
      }
      const proxy = session.proxy;
      session.proxy = null;
      if (proxy !== null) {
        await closeSessionProxy(proxy).catch(() => {});
      }
      await fs.rm(session.tokenPath, { force: true }).catch(() => {});
      await session.lease.dispose().catch(() => {});
    })();
  }
  return session.cleanupPromise;
}

function finalizeSession(
  session: ActiveSession,
  code: number | null,
  signal: NodeJS.Signals | null,
): void {
  if (session.finalized) return;
  session.finalized = true;
  session.exited = true;

  const detail =
    session.spawnError ??
    (signal !== null
      ? `terminated by ${signal}`
      : `exited with code ${code ?? "unknown"}`);
  const tail = logTail(session);
  const reason = session.ready && !session.stopping
    ? `${detail}${tail === "" ? "" : `: ${tail}`}`
    : null;

  void cleanupSession(session);

  if (session.ready && !session.stopping) {
    void session.context
      .experimental_emitSignal("sessionChanged", {
        sessionId: session.sessionId,
        reason,
      })
      .catch(() => {});
  }
}

function signalProcessGroup(session: ActiveSession, signal: NodeJS.Signals): void {
  const pid = session.child.pid;
  if (pid === undefined) return;
  try {
    if (process.platform !== "win32") {
      process.kill(-pid, signal);
    } else {
      session.child.kill(signal);
    }
  } catch {
    // Already gone.
  }
}

async function waitForExit(session: ActiveSession, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!session.exited && Date.now() < deadline) {
    await delay(50);
  }
}

async function terminateSession(session: ActiveSession, graceMs = 3_000): Promise<void> {
  session.stopping = true;
  signalProcessGroup(session, "SIGTERM");
  await waitForExit(session, graceMs);
  if (!session.exited) {
    signalProcessGroup(session, "SIGKILL");
    await waitForExit(session, 1_000);
  }
  await cleanupSession(session);
}

async function stopAllSessions(graceMs: number): Promise<void> {
  const active = Array.from(sessions.values());
  await Promise.allSettled(
    active.map((session) => terminateSession(session, graceMs)),
  );
}

function bindLifecycle(context: ExperimentalHostRpcContext<HostSignals>): void {
  if (lifecycleBound) return;
  lifecycleBound = true;
  const signal = context.lifecycle.signal;
  if (signal.aborted) {
    void stopAllSessions(1_500);
    return;
  }
  signal.addEventListener(
    "abort",
    () => {
      void stopAllSessions(1_500);
    },
    { once: true },
  );
}

async function waitUntilReady(session: ActiveSession): Promise<void> {
  const url = `http://127.0.0.1:${session.port}/?access_token=${encodeURIComponent(session.token)}`;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (session.exited) {
      await cleanupSession(session);
      const tail = logTail(session);
      throw new Error(
        session.spawnError ??
          `Marimo exited before it was ready${tail === "" ? "" : `: ${tail}`}`,
      );
    }
    try {
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(1_500),
      });
      if (response.status < 500) return;
    } catch {
      // Not listening yet.
    }
    await delay(READY_POLL_MS);
  }
  await terminateSession(session);
  const tail = logTail(session);
  throw new Error(
    `Timed out waiting for Marimo to start${tail === "" ? "" : `: ${tail}`}`,
  );
}

async function startSessionProxy(
  proxyPort: number,
  marimoPort: number,
  tunnel: { readonly label: string; readonly baseDomain: string },
): Promise<SessionProxy> {
  const publicHost = tunnelHostname(tunnel, proxyPort);
  const publicOrigin = tunnelOrigin(tunnel, proxyPort);
  const sockets = new Set<Duplex>();

  const upstreamHeaders = (
    incoming: http.IncomingHttpHeaders,
  ): http.OutgoingHttpHeaders => {
    const headers: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(incoming)) {
      if (value === undefined) continue;
      const lower = name.toLowerCase();
      if (lower === "host" || lower === "origin") continue;
      headers[name] = value;
    }
    headers.Host = publicHost;
    if (incoming.origin !== undefined) headers.Origin = publicOrigin;
    return headers;
  };

  const server = http.createServer((request, response) => {
    const upstream = http.request(
      {
        hostname: "127.0.0.1",
        port: marimoPort,
        method: request.method,
        path: request.url,
        headers: upstreamHeaders(request.headers),
      },
      (upstreamResponse) => {
        response.writeHead(
          upstreamResponse.statusCode ?? 502,
          upstreamResponse.headers,
        );
        upstreamResponse.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (!response.headersSent) {
        response.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      }
      response.end("Marimo server unavailable");
    });
    request.pipe(upstream);
  });

  server.on("upgrade", (request, socket, head) => {
    sockets.add(socket);
    const upstream = net.connect(marimoPort, "127.0.0.1", () => {
      const lines = [`${request.method ?? "GET"} ${request.url ?? "/"} HTTP/1.1`];
      for (let index = 0; index < request.rawHeaders.length; index += 2) {
        const name = request.rawHeaders[index]!;
        const value = request.rawHeaders[index + 1]!;
        const lower = name.toLowerCase();
        if (lower === "host") continue;
        if (lower === "origin") {
          lines.push(`${name}: ${publicOrigin}`);
          continue;
        }
        lines.push(`${name}: ${value}`);
      }
      lines.push(`Host: ${publicHost}`);
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    const destroy = (): void => {
      socket.destroy();
      upstream.destroy();
    };
    upstream.on("error", destroy);
    socket.on("error", destroy);
    socket.on("close", () => {
      sockets.delete(socket);
      upstream.destroy();
    });
    upstream.on("close", () => {
      socket.destroy();
    });
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(proxyPort, "127.0.0.1", () => resolve());
  });

  return { server, sockets };
}

async function closeSessionProxy(proxy: SessionProxy): Promise<void> {
  for (const socket of proxy.sockets) socket.destroy();
  await new Promise<void>((resolve) => {
    proxy.server.close(() => resolve());
  });
}

interface PairProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function hasLiveMarimoSession(
  session: ActiveSession,
  signal?: AbortSignal,
): Promise<boolean> {
  const url = `${loopbackOrigin(session.port)}/api/sessions?access_token=${encodeURIComponent(session.token)}`;
  try {
    const timeout = AbortSignal.timeout(2_000);
    const response = await fetch(url, {
      signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
    });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return (
      body !== null &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      Object.keys(body).length > 0
    );
  } catch {
    return false;
  }
}

async function waitForMarimoSession(
  session: ActiveSession,
  waitForSessionMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (waitForSessionMs <= 0) return;
  const deadline = Date.now() + waitForSessionMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) return;
    if (await hasLiveMarimoSession(session, signal)) return;
    await delay(Math.min(300, Math.max(0, deadline - Date.now())));
  }
}

function capOutput(value: string): string {
  if (value.length <= PAIR_OUTPUT_LIMIT) return value;
  return `${value.slice(0, PAIR_OUTPUT_LIMIT)}\n[truncated]`;
}

async function runPairExecute(
  session: ActiveSession,
  command: Invocation,
  code: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<PairProcessResult> {
  const args = [
    ...command.args,
    "pair",
    "execute",
    "--url",
    loopbackOrigin(session.port),
    "--file",
    "-",
  ];
  const child = spawn(command.command, args, {
    cwd: path.dirname(session.notebookPath),
    env: {
      ...process.env,
      MARIMO_TOKEN: session.token,
      NO_COLOR: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });

  const promise = new Promise<PairProcessResult>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const kill = (): void => {
      const pid = child.pid;
      if (pid === undefined) return;
      try {
        if (process.platform !== "win32") process.kill(-pid, "SIGTERM");
        else child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
      const hard = setTimeout(() => {
        const pid = child.pid;
        if (pid === undefined) return;
        try {
          if (process.platform !== "win32") process.kill(-pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }, 1_000);
      hard.unref();
    }, timeoutMs);
    timer.unref();

    const onAbort = (): void => {
      kill();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });

    const finish = (result: PairProcessResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = capOutput(stdout + sanitizeLogChunk(chunk, session.token));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = capOutput(stderr + sanitizeLogChunk(chunk, session.token));
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(new Error(`Failed to run ${command.command} pair execute: ${error.message}`));
    });
    child.once("close", (exitCode) => {
      const finalStderr = timedOut
        ? `${stderr}${stderr.endsWith("\n") ? "" : "\n"}[marimo pair execute timed out after ${timeoutMs} ms]`
        : stderr;
      finish({
        exitCode: timedOut ? 124 : (exitCode ?? 1),
        stdout,
        stderr: finalStderr,
      });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(code);
  });
  return await promise;
}


export default experimental_defineHostEntry({
  contract: hostContract,
  experimental_signals: hostSignals,
  handlers: {
    resolveTarget: async ({ root, path: inputPath }) => {
      const absolutePath = resolveInputPath(root, inputPath);
      const target = await statTarget(absolutePath);
      return { absolutePath, ...target };
    },

    classifyFile: async ({ root, path: inputPath }) => {
      const absolutePath = resolveInputPath(root, inputPath);
      const target = await statTarget(absolutePath);
      if (!target.exists || !target.isFile) {
        return {
          absolutePath,
          exists: target.exists,
          isFile: target.isFile,
          isMarimo: false,
          error: null,
        };
      }
      try {
        return {
          absolutePath,
          exists: true,
          isFile: true,
          isMarimo: await detectNotebookFile(absolutePath),
          error: null,
        };
      } catch (error) {
        return {
          absolutePath,
          exists: true,
          isFile: true,
          isMarimo: false,
          error: errorMessage(error),
        };
      }
    },

    existingPaths: async ({ root, paths }) => {
      const existing: string[] = [];
      for (const inputPath of paths) {
        try {
          const absolutePath = resolveInputPath(root, inputPath);
          const stat = await fs.stat(absolutePath);
          if (stat.isFile()) existing.push(inputPath);
        } catch {
          // Missing or outside the workspace: drop it.
        }
      }
      return { existing };
    },

    scanNotebooks: async ({ root, maxDepth, limit, force }) =>
      await scanNotebooks(root, maxDepth, limit, force),

    startSession: async (input, context) => {
      bindLifecycle(context);

      if (!path.isAbsolute(input.path)) {
        throw new Error(`Session path must be absolute: ${input.path}`);
      }
      const absolutePath = path.resolve(input.path);
      const target = await statTarget(absolutePath);
      invalidateScanCache(input.root);
      if (input.mode === "run") {
        if (!target.exists || !target.isFile) {
          throw new Error(`Notebook not found: ${absolutePath}`);
        }
      } else if (target.exists && !target.isFile) {
        throw new Error(`Not a file: ${absolutePath}`);
      } else if (!target.exists && !target.parentExists) {
        throw new Error(`Parent directory does not exist: ${path.dirname(absolutePath)}`);
      }

      const invocation = await resolveInvocation({
        command: input.command,
        path: absolutePath,
        root: input.root,
        useProjectEnvironment: input.useProjectEnvironment,
      });
      const port = await findFreePort();
      let proxyPort: number | null = null;
      if (input.tunnel !== null) {
        do {
          proxyPort = await findFreePort();
        } while (proxyPort === port);
      }
      const token = randomBytes(24).toString("base64url");
      const safeId = input.sessionId.replace(/[^A-Za-z0-9._-]/g, "_");
      const tokenDir = path.join(context.experimental_paths.tempDir, "sessions");
      await fs.mkdir(tokenDir, { recursive: true, mode: 0o700 });
      const tokenPath = path.join(tokenDir, `${safeId}.token`);
      await fs.writeFile(tokenPath, token, { encoding: "utf8", mode: 0o600 });

      const allowedOrigin =
        input.tunnel === null
          ? loopbackOrigin(port)
          : tunnelOrigin(input.tunnel, proxyPort!);

      const args = [
        ...invocation.args,
        input.mode,
        absolutePath,
        "--headless",
        "--port",
        String(port),
        "--host",
        "127.0.0.1",
        "--token",
        "--token-password-file",
        tokenPath,
        "--allow-origins",
        allowedOrigin,
        "--config",
        `server.timeout=${input.timeoutMinutes}`,
      ];
      if (input.mode === "edit") args.push("--skip-update-check");
      if (input.sandboxed) {
        args.push("--sandbox", "uv");
      } else {
        args.push("--no-sandbox");
      }
      if (input.watch) args.push("--watch");
      if (input.tunnel !== null) {
        args.push("--config", "server.session_cookie_partitioned=true");
      }

      const child = spawn(invocation.command, args, {
        cwd: path.dirname(absolutePath),
        env: { ...process.env, NO_COLOR: "1" },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });

      const lease = context.experimental_retainWorker();
      const session: ActiveSession = {
        sessionId: input.sessionId,
        child,
        port,
        publicPort: port,
        proxy: null,
        token,
        tokenPath,
        notebookPath: absolutePath,
        invocation,
        lease,
        context,
        logs: [],
        stopping: false,
        ready: false,
        exited: false,
        finalized: false,
        spawnError: null,
        cleanupPromise: null,
      };
      sessions.set(input.sessionId, session);

      const onAbort = (): void => {
        if (!session.ready) void terminateSession(session);
      };
      if (context.signal.aborted) onAbort();
      else context.signal.addEventListener("abort", onAbort, { once: true });

      child.stdout?.on("data", (chunk: Buffer) => appendLog(session, chunk));
      child.stderr?.on("data", (chunk: Buffer) => appendLog(session, chunk));
      child.on("error", (error) => {
        session.spawnError = `Failed to run ${invocation.command}: ${error.message}`;
        finalizeSession(session, null, null);
      });
      child.on("exit", (code, signal) => finalizeSession(session, code, signal));

      try {
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", () => resolve());
          child.once("error", (error) => reject(error));
        });
      } catch (error) {
        await cleanupSession(session);
        throw new Error(
          `Failed to run ${invocation.command}: ${errorMessage(error)}`,
        );
      }

      await waitUntilReady(session);
      if (input.tunnel !== null && proxyPort !== null) {
        try {
          session.proxy = await startSessionProxy(
            proxyPort,
            port,
            input.tunnel,
          );
          session.publicPort = proxyPort;
        } catch (error) {
          await terminateSession(session);
          throw new Error(`Could not start the Marimo tunnel proxy: ${errorMessage(error)}`);
        }
      }
      session.ready = true;

      const pid = child.pid ?? 0;
      if (pid <= 0) {
        await terminateSession(session);
        throw new Error("Marimo started without a process id.");
      }

      return {
        port: session.publicPort,
        token,
        pid,
        environment: session.invocation.description,
      };
    },

    stopSession: async ({ sessionId }) => {
      const session = sessions.get(sessionId);
      if (session === undefined) return { stopped: false };
      await terminateSession(session);
      return { stopped: true };
    },

    pairExecute: async (input, context) => {
      const session = sessions.get(input.sessionId);
      if (session === undefined) {
        throw new Error(`No active Marimo session with id ${input.sessionId}.`);
      }
      if (session.ready === false) {
        throw new Error("The Marimo server is still starting.");
      }
      await waitForMarimoSession(session, input.waitForSessionMs, context.signal);
      return await runPairExecute(
        session,
        session.invocation,
        input.code,
        input.timeoutMs,
        context.signal,
      );
    },
  },
  dispose: async () => {
    await stopAllSessions(2_000);
  },
});
