import { useMemo } from "react";
import {
  useBbContext,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import type { OpenTarget, SessionMode } from "../../contract.js";
import { MarimoBrowser } from "./MarimoBrowser.js";
import { MarimoPane } from "./MarimoPane.js";

interface ParsedTarget {
  readonly target: OpenTarget;
  readonly mode: SessionMode;
}

export function MarimoPage({ experimental_search }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const context = useBbContext();
  const search = experimental_search ?? "";

  const parsed = useMemo<ParsedTarget | null>(() => {
    const params = new URLSearchParams(search);
    const hostId = params.get("host");
    const path = params.get("path");
    if (!hostId || !path) return null;
    const root = params.get("root");
    return {
      target: {
        kind: "path",
        hostId,
        root: root && root !== "" ? root : null,
        path,
      },
      mode: params.get("mode") === "run" ? "run" : "edit",
    };
  }, [search]);

  const openPath = ({
    hostId,
    root,
    path,
    mode,
  }: {
    hostId: string;
    root: string | null;
    path: string;
    mode: SessionMode;
  }) => {
    const params = new URLSearchParams({ host: hostId, path, mode });
    if (root !== null) params.set("root", root);
    navigate.toPluginPanel("marimo", {
      experimental_search: params.toString(),
    });
  };

  if (parsed === null) {
    return (
      <MarimoBrowser
        currentProjectId={context.projectId}
        onOpenPath={openPath}
      />
    );
  }

  return (
    <MarimoPane
      target={parsed.target}
      mode={parsed.mode}
      onModeChange={(mode) => {
        const params = new URLSearchParams(search);
        params.set("mode", mode);
        navigate.toPluginPanel("marimo", {
          experimental_search: params.toString(),
        });
      }}
      onBack={() => navigate.toPluginPanel("marimo")}
    />
  );
}
