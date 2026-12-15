import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type {
  OpenTarget,
  rpcContract,
  SessionInfo,
  SessionMode,
} from "../../contract.js";

export type SessionStatus = "loading" | "ready" | "error" | "stopped";

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function useMarimoSession(target: OpenTarget, mode: SessionMode) {
  const rpc = useRpc<typeof rpcContract>();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [status, setStatus] = useState<SessionStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [frameKey, setFrameKey] = useState(0);

  const requestRef = useRef(0);
  const sessionRef = useRef<SessionInfo | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const targetKey = JSON.stringify(target);

  const openNow = useCallback(async () => {
    const requestId = ++requestRef.current;
    sessionRef.current = null;
    setSession(null);
    setStatus("loading");
    setError(null);
    try {
      const next = await rpc.call("open", { target: targetRef.current, mode });
      if (requestId !== requestRef.current) return;
      sessionRef.current = next;
      setSession(next);
      setStatus("ready");
    } catch (cause) {
      if (requestId !== requestRef.current) return;
      setError(errorMessage(cause));
      setStatus("error");
    }
  }, [rpc, targetKey, mode]);

  useEffect(() => {
    void openNow();
    return () => {
      requestRef.current += 1;
    };
  }, [openNow]);

  const stop = useCallback(async () => {
    const current = sessionRef.current;
    requestRef.current += 1;
    if (current !== null) {
      try {
        await rpc.call("stop", { sessionId: current.id });
      } catch {
        // The session may already be gone.
      }
    }
    sessionRef.current = null;
    setSession(null);
    setStatus("stopped");
    setError(null);
  }, [rpc]);

  const restart = useCallback(async () => {
    const current = sessionRef.current;
    requestRef.current += 1;
    if (current !== null) {
      try {
        await rpc.call("stop", { sessionId: current.id });
      } catch {
        // The session may already be gone.
      }
    }
    sessionRef.current = null;
    setSession(null);
    await openNow();
  }, [rpc, openNow]);

  const reloadFrame = useCallback(() => {
    setFrameKey((current) => current + 1);
  }, []);

  useRealtime("marimo:sessions", () => {
    const current = sessionRef.current;
    if (current === null) return;
    void rpc.call("sessions", null).then(
      ({ sessions }) => {
        if (sessionRef.current?.id !== current.id) return;
        const updated = sessions.find((item) => item.id === current.id);
        if (updated === undefined) {
          sessionRef.current = null;
          setSession(null);
          setStatus("stopped");
          return;
        }
        if (updated.url !== current.url) {
          sessionRef.current = updated;
          setSession(updated);
        }
      },
      () => {
        // Keep the current pane on a transient refresh failure.
      },
    );
  });

  return {
    session,
    status,
    error,
    frameKey,
    openNow,
    stop,
    restart,
    reloadFrame,
  };
}
