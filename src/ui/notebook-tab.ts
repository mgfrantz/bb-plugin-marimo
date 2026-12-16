import { z } from "zod";
import type { JsonValue } from "@get-bb/plugin-sdk/app";
import {
  openTargetSchema,
  sessionModeSchema,
  type OpenTarget,
  type SessionMode,
} from "../shared/open-target.js";

export const NOTEBOOK_TAB = {
  id: "notebook",
  context: { kind: "thread" },
  availability: "action",
} as const;

export interface OpenRequest {
  threadId: string;
  hostId: string;
  root: string | null;
  path: string;
  mode: SessionMode;
}

export interface NotebookTabParams {
  target: OpenTarget;
  mode: SessionMode;
}

const notebookTabParamsSchema = z
  .object({
    target: openTargetSchema,
    mode: sessionModeSchema,
  })
  .strict();

export function parseOpenRequest(payload: unknown): OpenRequest | null {
  if (payload === null || typeof payload !== "object") return null;
  const value = payload as Record<string, unknown>;
  if (
    typeof value.threadId !== "string" ||
    typeof value.hostId !== "string" ||
    typeof value.path !== "string" ||
    (value.mode !== "edit" && value.mode !== "run")
  ) {
    return null;
  }
  const root =
    typeof value.root === "string" && value.root !== "" ? value.root : null;
  return {
    threadId: value.threadId,
    hostId: value.hostId,
    root,
    path: value.path,
    mode: value.mode,
  };
}

export function parseNotebookTabParams(
  raw: unknown,
): NotebookTabParams | null {
  const parsed = notebookTabParamsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function notebookTabParams(request: OpenRequest): JsonValue {
  return {
    target: {
      kind: "path",
      hostId: request.hostId,
      root: request.root,
      path: request.path,
    },
    mode: request.mode,
  };
}

export function fileName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter((part) => part !== "");
  return parts.length === 0 ? filePath : parts[parts.length - 1]!;
}

export function notebookTabTitle(filePath: string): string {
  return fileName(filePath);
}
