import { useEffect, useMemo, useState } from "react";
import {
  useRpc,
  type PluginFileOpenerProps,
} from "@get-bb/plugin-sdk/app";
import type {
  FileSource,
  OpenTarget,
  rpcContract,
  SessionMode,
} from "../../contract.js";
import { MarimoPane } from "./MarimoPane.js";

type CheckState = "checking" | "marimo" | "plain";

export function MarimoFileOpener({
  path,
  source,
  Original,
}: PluginFileOpenerProps) {
  const rpc = useRpc<typeof rpcContract>();
  const [check, setCheck] = useState<CheckState>("checking");
  const [mode, setMode] = useState<SessionMode>("edit");

  const fileSource = useMemo<FileSource>(
    () => ({
      kind: source.kind,
      threadId: source.threadId,
      environmentId: source.environmentId,
      projectId: source.projectId,
      ...(source.experimental_hostId
        ? { experimental_hostId: source.experimental_hostId }
        : {}),
    }),
    [
      source.kind,
      source.threadId,
      source.environmentId,
      source.projectId,
      source.experimental_hostId,
    ],
  );

  const sourceKey = useMemo(
    () => JSON.stringify({ path, source: fileSource }),
    [path, fileSource],
  );

  useEffect(() => {
    let cancelled = false;
    setCheck("checking");
    setMode("edit");
    rpc.call("classify", { path, source: fileSource }).then(
      (result) => {
        if (cancelled) return;
        setCheck(result.isMarimo ? "marimo" : "plain");
      },
      () => {
        if (!cancelled) setCheck("plain");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, sourceKey]);

  const target = useMemo<OpenTarget>(
    () => ({ kind: "file", path, source: fileSource }),
    [path, fileSource],
  );

  if (check === "checking") {
    return (
      <div
        role="status"
        className="flex h-full min-h-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground"
      >
        Checking notebook…
      </div>
    );
  }

  if (check === "plain") {
    return <Original />;
  }

  return (
    <MarimoPane target={target} mode={mode} onModeChange={setMode} />
  );
}
