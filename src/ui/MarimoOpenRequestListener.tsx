import { useCallback, useRef } from "react";
import {
  useBbContext,
  useBbNavigate,
  useRealtime,
} from "@get-bb/plugin-sdk/app";
import { parseOpenRequest } from "./notebook-tab.js";

export function MarimoOpenRequestListener() {
  const context = useBbContext();
  const navigate = useBbNavigate();
  const stateRef = useRef({ context, navigate });
  stateRef.current = { context, navigate };

  const handle = useCallback((payload: unknown) => {
    const request = parseOpenRequest(payload);
    if (request === null) return;
    const { context: current, navigate: go } = stateRef.current;
    const onMarimoPanel =
      current.experimental_pluginPanel?.pluginId === "marimo";
    if (!onMarimoPanel) return;
    const params = new URLSearchParams({
      host: request.hostId,
      path: request.path,
      mode: request.mode,
    });
    if (request.root !== null) params.set("root", request.root);
    go.toPluginPanel("marimo", {
      experimental_search: params.toString(),
    });
  }, []);

  useRealtime("marimo:open-request", handle);
  return null;
}
