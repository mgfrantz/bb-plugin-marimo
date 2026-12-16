import {
  defineRpcContract,
  type ExperimentalHostSignals,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  fileSourceSchema,
  openTargetSchema,
  sessionModeSchema,
  type FileSource,
  type OpenTarget,
  type SessionMode,
} from "./src/shared/open-target.js";

export {
  fileSourceSchema,
  fileTargetSchema,
  openTargetSchema,
  pathTargetSchema,
  sessionModeSchema,
} from "./src/shared/open-target.js";
export type {
  FileSource,
  OpenTarget,
  SessionMode,
} from "./src/shared/open-target.js";

export const tunnelIdentitySchema = z
  .object({
    label: z.string().min(1),
    baseDomain: z.string().min(1),
  })
  .strict();
export type TunnelIdentity = z.infer<typeof tunnelIdentitySchema>;

export const hostContract = defineRpcContract({
  resolveTarget: {
    input: z
      .object({
        root: z.string().min(1).nullable(),
        path: z.string().min(1),
      })
      .strict(),
    output: z
      .object({
        absolutePath: z.string().min(1),
        exists: z.boolean(),
        isFile: z.boolean(),
        parentExists: z.boolean(),
      })
      .strict(),
  },
  classifyFile: {
    input: z
      .object({
        root: z.string().min(1).nullable(),
        path: z.string().min(1),
      })
      .strict(),
    output: z
      .object({
        absolutePath: z.string().min(1),
        exists: z.boolean(),
        isFile: z.boolean(),
        isMarimo: z.boolean(),
        error: z.string().nullable(),
      })
      .strict(),
  },
  existingPaths: {
    input: z
      .object({
        root: z.string().min(1),
        paths: z.array(z.string().min(1)).max(100),
      })
      .strict(),
    output: z
      .object({
        existing: z.array(z.string().min(1)),
      })
      .strict(),
  },
  scanNotebooks: {
    input: z
      .object({
        root: z.string().min(1),
        maxDepth: z.number().int().min(1).max(12),
        limit: z.number().int().min(1).max(500),
        force: z.boolean(),
      })
      .strict(),
    output: z
      .object({
        notebooks: z.array(
          z
            .object({
              path: z.string().min(1),
              name: z.string().min(1),
            })
            .strict(),
        ),
        truncated: z.boolean(),
      })
      .strict(),
  },
  startSession: {
    input: z
      .object({
        sessionId: z.string().min(1),
        path: z.string().min(1),
        root: z.string().min(1).nullable(),
        mode: sessionModeSchema,
        command: z.string(),
        useProjectEnvironment: z.boolean(),
        timeoutMinutes: z.number().int().min(1).max(1440),
        sandboxed: z.boolean(),
        watch: z.boolean(),
        tunnel: tunnelIdentitySchema.nullable(),
      })
      .strict(),
    output: z
      .object({
        port: z.number().int().min(1).max(65535),
        token: z.string().min(1),
        pid: z.number().int().positive(),
        environment: z.string().min(1),
      })
      .strict(),
  },
  stopSession: {
    input: z.object({ sessionId: z.string().min(1) }).strict(),
    output: z.object({ stopped: z.boolean() }).strict(),
  },
  pairExecute: {
    input: z
      .object({
        sessionId: z.string().min(1),
        code: z.string().min(1).max(200_000),
        timeoutMs: z.number().int().min(1).max(300_000),
        waitForSessionMs: z.number().int().min(0).max(60_000),
      })
      .strict(),
    output: z
      .object({
        exitCode: z.number().int(),
        stdout: z.string(),
        stderr: z.string(),
      })
      .strict(),
  },
});

export const hostSignals = {
  sessionChanged: {
    payload: z
      .object({
        sessionId: z.string().min(1),
        reason: z.string().nullable(),
      })
      .strict(),
  },
} satisfies ExperimentalHostSignals;
export type HostSignals = typeof hostSignals;

const hostSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    status: z.enum(["connected", "disconnected"]),
    isPrimary: z.boolean(),
  })
  .strict();
export type HostSummary = z.infer<typeof hostSummarySchema>;

const projectSourceSummarySchema = z
  .object({
    hostId: z.string(),
    hostName: z.string(),
    path: z.string(),
    isDefault: z.boolean(),
  })
  .strict();
export type ProjectSourceSummary = z.infer<
  typeof projectSourceSummarySchema
>;

const projectSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    sources: z.array(projectSourceSummarySchema),
  })
  .strict();
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const sessionInfoSchema = z
  .object({
    id: z.string(),
    hostId: z.string(),
    path: z.string(),
    root: z.string().nullable(),
    name: z.string(),
    mode: sessionModeSchema,
    url: z.string(),
    token: z.string().min(1),
    transport: z.enum(["tunnel", "loopback"]),
    startedAt: z.number().int(),
    warning: z.string().nullable(),
    environment: z.string(),
  })
  .strict();
export type SessionInfo = z.infer<typeof sessionInfoSchema>;

const notebookEntrySchema = z
  .object({
    path: z.string(),
    name: z.string(),
  })
  .strict();

export const recentNotebookSchema = z
  .object({
    path: z.string().min(1),
    name: z.string().min(1),
    mode: sessionModeSchema,
    lastOpenedAt: z.number().int(),
  })
  .strict();
export type RecentNotebook = z.infer<typeof recentNotebookSchema>;

export const rpcContract = defineRpcContract({
  browse: {
    input: z.null(),
    output: z
      .object({
        hosts: z.array(hostSummarySchema),
        projects: z.array(projectSummarySchema),
        sessions: z.array(sessionInfoSchema),
      })
      .strict(),
  },
  scan: {
    input: z
      .object({
        hostId: z.string().min(1),
        root: z.string().min(1),
        force: z.boolean(),
      })
      .strict(),
    output: z
      .object({
        notebooks: z.array(notebookEntrySchema),
        truncated: z.boolean(),
      })
      .strict(),
  },
  recents: {
    input: z
      .object({
        hostId: z.string().min(1),
        root: z.string().min(1),
      })
      .strict(),
    output: z
      .object({
        notebooks: z.array(recentNotebookSchema),
      })
      .strict(),
  },
  classify: {
    input: z
      .object({
        path: z.string().min(1),
        source: fileSourceSchema,
      })
      .strict(),
    output: z
      .object({
        absolutePath: z.string().min(1),
        exists: z.boolean(),
        isFile: z.boolean(),
        isMarimo: z.boolean(),
        error: z.string().nullable(),
      })
      .strict(),
  },
  open: {
    input: z
      .object({
        target: openTargetSchema,
        mode: sessionModeSchema,
      })
      .strict(),
    output: sessionInfoSchema,
  },
  sessions: {
    input: z.null(),
    output: z
      .object({
        sessions: z.array(sessionInfoSchema),
      })
      .strict(),
  },
  stop: {
    input: z.object({ sessionId: z.string().min(1) }).strict(),
    output: z.object({ stopped: z.boolean() }).strict(),
  },
});
