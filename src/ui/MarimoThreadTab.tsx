import { useMemo, useState } from "react";
import {
  experimental_useAppPanel,
  useBbContext,
} from "@get-bb/plugin-sdk/app";
import type { SessionMode } from "../../contract.js";
import { MarimoBrowser, type OpenPathRequest } from "./MarimoBrowser.js";
import { MarimoPane } from "./MarimoPane.js";
import {
  NOTEBOOK_TAB,
  notebookTabTitle,
  parseNotebookTabParams,
} from "./notebook-tab.js";

export function MarimoThreadTab({ params }: { params: unknown }) {
  const context = useBbContext();
  const panel = experimental_useAppPanel();
  const parsed = useMemo(() => parseNotebookTabParams(params), [params]);
  const [mode, setMode] = useState<SessionMode>(parsed?.mode ?? "edit");

  if (parsed === null) {
    return (
      <MarimoBrowser
        currentProjectId={context.projectId}
        onOpenPath={(request: OpenPathRequest) => {
          panel.openTab({
            tab: NOTEBOOK_TAB,
            params: {
              target: {
                kind: "path",
                hostId: request.hostId,
                root: request.root,
                path: request.path,
              },
              mode: request.mode,
            },
            title: notebookTabTitle(request.path),
          });
        }}
      />
    );
  }

  return (
    <MarimoPane
      target={parsed.target}
      mode={mode}
      onModeChange={setMode}
    />
  );
}
