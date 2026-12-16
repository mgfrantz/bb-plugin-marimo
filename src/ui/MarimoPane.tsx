import { useMemo } from "react";
import {
  experimental_copyToClipboard,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { OpenTarget, SessionMode } from "../../contract.js";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useMarimoSession } from "./useMarimoSession.js";

interface MarimoPaneProps {
  target: OpenTarget;
  mode: SessionMode;
  onModeChange?: (mode: SessionMode) => void;
  onBack?: () => void;
}

function fileName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter((part) => part !== "");
  return parts.length === 0 ? filePath : parts[parts.length - 1]!;
}

export function MarimoPane({
  target,
  mode,
  onModeChange,
  onBack,
}: MarimoPaneProps) {
  const navigate = useBbNavigate();
  const {
    session,
    status,
    error,
    frameKey,
    openNow,
    stop,
    restart,
    reloadFrame,
  } = useMarimoSession(target, mode);
  const displayPath = session?.path ?? target.path;
  const displayName = useMemo(
    () => session?.name ?? fileName(target.path),
    [session, target.path],
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-2 py-2 md:px-3">
        {onBack === undefined ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onBack}
          >
            <Icon name="ArrowLeft" className="size-4" />
            <span className="hidden sm:inline">Notebooks</span>
          </Button>
        )}
        <div className="min-w-0 flex-1 px-1">
          <div className="truncate text-sm font-medium">{displayName}</div>
          <div
            className="truncate font-mono text-xs text-muted-foreground"
            title={
              session === null
                ? displayPath
                : `${displayPath}\n${session.environment}`
            }
          >
            {displayPath}
            {session === null ? null : (
              <span className="font-sans"> · {session.environment}</span>
            )}
          </div>
        </div>
        <div
          className="flex items-center gap-0.5 rounded-md border border-border p-0.5"
          role="group"
          aria-label="Marimo view mode"
        >
          <Button
            type="button"
            variant={mode === "edit" ? "secondary" : "ghost"}
            size="sm"
            className="h-7 px-2"
            aria-pressed={mode === "edit"}
            disabled={onModeChange === undefined || status === "loading"}
            onClick={() => onModeChange?.("edit")}
          >
            Edit
          </Button>
          <Button
            type="button"
            variant={mode === "run" ? "secondary" : "ghost"}
            size="sm"
            className="h-7 px-2"
            aria-pressed={mode === "run"}
            disabled={onModeChange === undefined || status === "loading"}
            onClick={() => onModeChange?.("run")}
          >
            App
          </Button>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={reloadFrame}
          disabled={session === null}
          aria-label="Reload pane"
        >
          <Icon name="ArrowReloadHorizontal" className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={() => void restart()}
          disabled={status === "loading"}
          aria-label="Restart Marimo server"
        >
          <Icon name="RotateCcw" className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 px-2"
          onClick={() => {
            if (session === null) return;
            void experimental_copyToClipboard({ text: session.token }).then(
              (copied) => {
                if (copied) {
                  toast.success("Copied access token");
                } else {
                  toast.error("Could not copy access token");
                }
              },
            );
          }}
          disabled={session === null}
          aria-label="Copy access token"
        >
          <Icon name="marimo/copy" className="size-4" />
          <span>Copy token</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={() => {
            if (session !== null) navigate.openUrl(session.url);
          }}
          disabled={session === null}
          aria-label="Open in new tab"
        >
          <Icon name="ExternalLink" className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={() => void stop()}
          disabled={session === null}
          aria-label="Stop Marimo server"
        >
          <Icon name="Square" className="size-4" />
        </Button>
      </div>

      {session?.warning ? (
        <div
          role="status"
          className="border-b border-border bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground"
        >
          {session.warning}
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 bg-background">
        {status === "loading" ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
            <Icon name="ArrowReloadHorizontal" className="size-5 animate-spin" />
            <div>
              <div className="text-foreground">Starting Marimo…</div>
              <div className="mt-1">
                The first launch may install Marimo with uv and take a moment.
              </div>
            </div>
          </div>
        ) : null}

        {status === "error" ? (
          <div
            role="alert"
            className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
          >
            <Icon name="Limitation" className="size-5 text-muted-foreground" />
            <div className="max-w-md">
              <div className="text-sm font-medium">Could not start Marimo</div>
              <div className="mt-1 break-words text-sm text-muted-foreground">
                {error ?? "Unknown error"}
              </div>
            </div>
            <Button type="button" size="sm" onClick={() => void openNow()}>
              Try again
            </Button>
          </div>
        ) : null}

        {status === "stopped" ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <Icon name="marimo/notebook" className="size-5 text-muted-foreground" />
            <div className="text-sm text-muted-foreground">
              Marimo server is stopped.
            </div>
            <Button type="button" size="sm" onClick={() => void openNow()}>
              <Icon name="Play" className="size-4" />
              Start Marimo
            </Button>
          </div>
        ) : null}

        {status === "ready" && session !== null ? (
          <iframe
            key={`${session.id}:${frameKey}`}
            src={session.url}
            title={`${session.name} — Marimo ${
              session.mode === "edit" ? "editor" : "app"
            }`}
            className="h-full w-full border-0 bg-background"
            allow="clipboard-read; clipboard-write; fullscreen"
            referrerPolicy="no-referrer"
          />
        ) : null}
      </div>
    </div>
  );
}
