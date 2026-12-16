import { z } from "zod";

export const sessionModeSchema = z.enum(["edit", "run"]);
export type SessionMode = z.infer<typeof sessionModeSchema>;

export const fileSourceSchema = z.object({
  kind: z.enum(["host", "thread-storage", "workspace"]),
  threadId: z.string().nullable(),
  environmentId: z.string().nullable(),
  projectId: z.string().nullable(),
  experimental_hostId: z.string().optional(),
});
export type FileSource = z.infer<typeof fileSourceSchema>;

export const pathTargetSchema = z
  .object({
    kind: z.literal("path"),
    hostId: z.string().min(1),
    root: z.string().min(1).nullable(),
    path: z.string().min(1),
  })
  .strict();

export const fileTargetSchema = z
  .object({
    kind: z.literal("file"),
    path: z.string().min(1),
    source: fileSourceSchema,
  })
  .strict();

export const openTargetSchema = z.discriminatedUnion("kind", [
  pathTargetSchema,
  fileTargetSchema,
]);
export type OpenTarget = z.infer<typeof openTargetSchema>;
