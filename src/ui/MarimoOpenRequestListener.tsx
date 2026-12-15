import { useCallback, useRef } from "react";
import {
  useBbContext,
  useBbNavigate,
  useRealtime,
} from "@get-bb/plugin-sdk/app";

interface OpenRequest {
  threadId: string;
  hostId: string;
  path: string;
  mode: "edit" | "run";
}

function parseOpenRequest(payload: unknown): OpenRequest | null {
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
  return {
    threadId: value.threadId,
    hostId: value.hostId,
    path: value.path,
    mode: value.mode,
  };
}

export function MarimoOpenRequestListener() {
  const context = useBbContext();
  const navigate = useBbNavigate();
  const stateRef = useRef({ context, navigate });
  stateRef.current = { context, navigate };

  const handle = useCallback((payload: unknown) => {
    const request = parseOpenRequest(payload);
    if (request === null) return;
    const { context: current, navigate: go } = stateRef.current;
    const sameThread =
      current.threadId !== null && current.threadId === request.threadId;
    const onMarimoPanel =
      current.experimental_pluginPanel?.pluginId === "marimo";
    if (!sameThread && !onMarimoPanel) return;
    const params = new URLSearchParams({
      host: request.hostId,
      path: request.path,
      mode: request.mode,
    });
    go.toPluginPanel("marimo", {
      experimental_search: params.toString(),
    });
  }, []);

  useRealtime("marimo:open-request", handle);
  return null;
}
