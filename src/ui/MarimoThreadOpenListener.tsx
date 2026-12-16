import { useCallback, useRef } from "react";
import {
  experimental_useAppPanel,
  useBbNavigate,
  useRealtime,
} from "@get-bb/plugin-sdk/app";
import {
  NOTEBOOK_TAB,
  notebookTabParams,
  notebookTabTitle,
  parseOpenRequest,
} from "./notebook-tab.js";

export function MarimoThreadOpenListener({
  threadId,
}: {
  threadId: string;
}) {
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const stateRef = useRef({ threadId, panel, navigate });
  stateRef.current = { threadId, panel, navigate };

  const handle = useCallback((payload: unknown) => {
    const request = parseOpenRequest(payload);
    if (request === null) return;
    const current = stateRef.current;
    if (current.threadId !== request.threadId) return;
    const opened = current.panel.openTab({
      tab: NOTEBOOK_TAB,
      params: notebookTabParams(request),
      title: notebookTabTitle(request.path),
    });
    if (opened) return;
    const params = new URLSearchParams({
      host: request.hostId,
      path: request.path,
      mode: request.mode,
    });
    if (request.root !== null) params.set("root", request.root);
    current.navigate.toPluginPanel("marimo", {
      experimental_search: params.toString(),
    });
  }, []);

  useRealtime("marimo:open-request", handle);
  return null;
}
