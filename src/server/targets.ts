import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import type { FileSource, OpenTarget } from "../../contract.js";

export interface ResolvedTarget {
  readonly hostId: string;
  readonly root: string | null;
  readonly path: string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function primaryHostId(bb: BbPluginApi): Promise<string | null> {
  try {
    const config = await bb.sdk.system.config();
    return config.primaryHostId ?? null;
  } catch {
    return null;
  }
}

async function hostForSource(
  bb: BbPluginApi,
  source: FileSource,
): Promise<string> {
  if (source.experimental_hostId) return source.experimental_hostId;

  if (source.environmentId) {
    try {
      const environment = await bb.sdk.environments.get({
        environmentId: source.environmentId,
      });
      if (environment.hostId) return environment.hostId;
    } catch {
      // Try the remaining source identifiers.
    }
  }

  if (source.threadId) {
    try {
      const thread = await bb.sdk.threads.get({ threadId: source.threadId });
      if (thread.environmentId) {
        try {
          const environment = await bb.sdk.environments.get({
            environmentId: thread.environmentId,
          });
          if (environment.hostId) return environment.hostId;
        } catch {
          // Fall through to the project.
        }
      }
    } catch {
      // Fall through.
    }
  }

  if (source.projectId) {
    try {
      const project = await bb.sdk.projects.get({
        projectId: source.projectId,
      });
      const sources = project.sources ?? [];
      const preferred =
        sources.find((candidate) => candidate.isDefault) ?? sources[0];
      if (preferred) return preferred.hostId;
    } catch {
      // Fall through to the primary host.
    }
  }

  const primary = await primaryHostId(bb);
  if (primary) return primary;

  throw new experimental_PluginRpcRefusal({
    code: "not_found",
    message: "Could not determine which BB machine holds this file.",
  });
}

async function resolveFileSource(
  bb: BbPluginApi,
  source: FileSource,
  inputPath: string,
): Promise<ResolvedTarget> {
  if (source.kind === "host") {
    return {
      hostId: await hostForSource(bb, source),
      root: null,
      path: inputPath,
    };
  }

  if (source.kind === "thread-storage") {
    if (!source.threadId) {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: "Thread storage files need a thread id.",
      });
    }
    try {
      const location = await bb.sdk.threads.storageLocation({
        threadId: source.threadId,
      });
      return {
        hostId: location.hostId,
        root: location.storageRootPath,
        path: inputPath,
      };
    } catch (error) {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: `Could not resolve thread storage: ${message(error)}`,
      });
    }
  }

  let root: string | null = null;
  let hostId: string | null = null;

  if (source.environmentId) {
    try {
      const environment = await bb.sdk.environments.get({
        environmentId: source.environmentId,
      });
      if (environment.path) {
        root = environment.path;
        hostId = environment.hostId;
      }
    } catch {
      // Try the thread or project.
    }
  }

  if ((root === null || hostId === null) && source.threadId) {
    try {
      const thread = await bb.sdk.threads.get({ threadId: source.threadId });
      if (thread.environmentId) {
        const environment = await bb.sdk.environments.get({
          environmentId: thread.environmentId,
        });
        if (environment.path) {
          root = environment.path;
          hostId = environment.hostId;
        }
      }
    } catch {
      // Try the project.
    }
  }

  if ((root === null || hostId === null) && source.projectId) {
    try {
      const project = await bb.sdk.projects.get({
        projectId: source.projectId,
      });
      const sources = project.sources ?? [];
      const preferred =
        (source.experimental_hostId
          ? sources.find(
              (candidate) => candidate.hostId === source.experimental_hostId,
            )
          : undefined) ??
        sources.find((candidate) => candidate.isDefault) ??
        sources[0];
      if (preferred) {
        root = preferred.path;
        hostId = preferred.hostId;
      }
    } catch {
      // Fall through to the error.
    }
  }

  if (root === null || hostId === null) {
    throw new experimental_PluginRpcRefusal({
      code: "invalid",
      message: "Could not resolve the workspace root for this file.",
    });
  }

  return { hostId, root, path: inputPath };
}

export async function resolveOpenTarget(
  bb: BbPluginApi,
  target: OpenTarget,
): Promise<ResolvedTarget> {
  if (target.kind === "path") {
    return { hostId: target.hostId, root: target.root, path: target.path };
  }
  return await resolveFileSource(bb, target.source, target.path);
}

export async function resolveSourceFile(
  bb: BbPluginApi,
  source: FileSource,
  inputPath: string,
): Promise<ResolvedTarget> {
  return await resolveFileSource(bb, source, inputPath);
}
