import { useCallback, useEffect, useMemo, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type {
  HostSummary,
  ProjectSummary,
  RecentNotebook,
  rpcContract,
  SessionInfo,
  SessionMode,
} from "../../contract.js";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";

export interface OpenPathRequest {
  hostId: string;
  root: string | null;
  path: string;
  mode: SessionMode;
}

interface MarimoBrowserProps {
  currentProjectId: string | null;
  onOpenPath: (request: OpenPathRequest) => void;
}

interface SourceOption {
  readonly key: string;
  readonly project: ProjectSummary;
  readonly source: ProjectSummary["sources"][number];
}

interface ScanState {
  status: "loading" | "ready" | "error";
  notebooks: Array<{ path: string; name: string }>;
  truncated: boolean;
  error: string | null;
}

function sourceKey(hostId: string, path: string): string {
  return `${hostId}\0${path}`;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function EmptyState({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

export function MarimoBrowser({
  currentProjectId,
  onOpenPath,
}: MarimoBrowserProps) {
  const rpc = useRpc<typeof rpcContract>();
  const [hosts, setHosts] = useState<HostSummary[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState("");
  const [scans, setScans] = useState<Record<string, ScanState>>({});
  const [recents, setRecents] = useState<Record<string, RecentNotebook[]>>({});
  const [newName, setNewName] = useState("");
  const [manualHostId, setManualHostId] = useState("");
  const [manualPath, setManualPath] = useState("");

  const refresh = useCallback(() => {
    rpc.call("browse", null).then(
      (result) => {
        setHosts(result.hosts);
        setProjects(result.projects);
        setSessions(result.sessions);
        setError(null);
        setLoaded(true);
        setManualHostId((current) => {
          if (current !== "") return current;
          const primary =
            result.hosts.find((host) => host.isPrimary && host.status === "connected") ??
            result.hosts.find((host) => host.status === "connected") ??
            result.hosts[0];
          return primary?.id ?? "";
        });
      },
      (cause) => {
        setError(errorMessage(cause));
        setLoaded(true);
      },
    );
  }, [rpc]);

  useEffect(() => {
    refresh();
  }, [refresh]);
  useRealtime("marimo:sessions", refresh);

  const sourceOptions = useMemo<SourceOption[]>(() => {
    const options: SourceOption[] = [];
    for (const project of projects) {
      for (const source of project.sources) {
        options.push({
          key: sourceKey(source.hostId, source.path),
          project,
          source,
        });
      }
    }
    return options;
  }, [projects]);

  useEffect(() => {
    if (!loaded) return;
    setSelectedKey((current) => {
      if (
        current !== "" &&
        sourceOptions.some((option) => option.key === current)
      ) {
        return current;
      }
      const currentProject = projects.find(
        (project) => project.id === currentProjectId,
      );
      const source =
        currentProject?.sources.find((candidate) => candidate.isDefault) ??
        currentProject?.sources[0] ??
        projects[0]?.sources.find((candidate) => candidate.isDefault) ??
        projects[0]?.sources[0];
      return source === undefined ? "" : sourceKey(source.hostId, source.path);
    });
  }, [loaded, projects, sourceOptions, currentProjectId]);

  const selected = useMemo(
    () => sourceOptions.find((option) => option.key === selectedKey) ?? null,
    [sourceOptions, selectedKey],
  );

  const scan = useCallback(
    async (hostId: string, root: string, force: boolean) => {
      const key = sourceKey(hostId, root);
      setScans((current) => {
        const previous = current[key];
        if (!force && previous?.status === "ready") return current;
        return {
          ...current,
          [key]: {
            status: "loading",
            notebooks: previous?.notebooks ?? [],
            truncated: false,
            error: null,
          },
        };
      });
      try {
        const result = await rpc.call("scan", { hostId, root, force });
        setScans((current) => ({
          ...current,
          [key]: {
            status: "ready",
            notebooks: result.notebooks,
            truncated: result.truncated,
            error: null,
          },
        }));
      } catch (cause) {
        setScans((current) => ({
          ...current,
          [key]: {
            status: "error",
            notebooks: [],
            truncated: false,
            error: errorMessage(cause),
          },
        }));
      }
    },
    [rpc],
  );

  useEffect(() => {
    if (selected === null) return;
    if (scans[selected.key] !== undefined) return;
    void scan(
      selected.source.hostId,
      selected.source.path,
      false,
    );
  }, [selected, scans, scan]);

  const loadRecents = useCallback(
    async (hostId: string, root: string) => {
      const key = sourceKey(hostId, root);
      try {
        const result = await rpc.call("recents", { hostId, root });
        setRecents((current) => ({ ...current, [key]: result.notebooks }));
      } catch {
        // Recents are best-effort; keep whatever is already shown.
      }
    },
    [rpc],
  );

  useEffect(() => {
    if (selected === null) return;
    void loadRecents(selected.source.hostId, selected.source.path);
  }, [selected, sessions, loadRecents]);

  const currentScan = selected === null ? undefined : scans[selected.key];
  const currentRecents = selected === null ? [] : (recents[selected.key] ?? []);
  const workspaceNotebooks = useMemo(() => {
    if (currentScan?.status !== "ready") return [];
    const recentPaths = new Set(currentRecents.map((entry) => entry.path));
    return currentScan.notebooks.filter(
      (notebook) => !recentPaths.has(notebook.path),
    );
  }, [currentScan, currentRecents]);

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-3xl px-4 pb-6 pt-3 md:px-5 md:pt-4">
        <p className="text-sm text-muted-foreground">
          Open a Marimo notebook in the embedded editor, or switch a notebook to
          App mode to present it as a dashboard.
        </p>

        {error === null ? null : (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        )}

        {sessions.length > 0 ? (
          <section className="mt-5">
            <h2 className="text-sm font-medium">Active servers</h2>
            <ul className="mt-2 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
              {sessions.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left text-sm transition-colors hover:bg-state-hover"
                    onClick={() =>
                      onOpenPath({
                        hostId: session.hostId,
                        root: session.root,
                        path: session.path,
                        mode: session.mode,
                      })
                    }
                  >
                    <Icon
                      name="marimo/notebook"
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {session.name}
                      </span>
                      <span className="block truncate font-mono text-xs text-muted-foreground">
                        {session.path}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                      {session.mode === "edit" ? "Edit" : "App"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium">Workspace notebooks</h2>
            {selected === null ? null : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={currentScan?.status === "loading"}
                onClick={() =>
                  void scan(
                    selected.source.hostId,
                    selected.source.path,
                    true,
                  )
                }
              >
                <Icon
                  name="ArrowReloadHorizontal"
                  className={
                    currentScan?.status === "loading"
                      ? "size-4 animate-spin"
                      : "size-4"
                  }
                />
                Refresh
              </Button>
            )}
          </div>

          {!loaded ? (
            <div className="mt-2">
              <EmptyState>Loading workspaces…</EmptyState>
            </div>
          ) : sourceOptions.length === 0 ? (
            <div className="mt-2">
              <EmptyState>
                No project folders are configured. Open a notebook by absolute
                path below, or open a Marimo `.py` file from BB&apos;s file
                browser with the Marimo opener.
              </EmptyState>
            </div>
          ) : (
            <>
              <label className="mt-2 block">
                <span className="sr-only">Workspace folder</span>
                <select
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  value={selectedKey}
                  onChange={(event) => setSelectedKey(event.target.value)}
                >
                  {sourceOptions.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.project.name} — {option.source.hostName} —{" "}
                      {option.source.path}
                    </option>
                  ))}
                </select>
              </label>

              {selected === null ? null : (
                <form
                  className="mt-3 flex items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const name = newName.trim();
                    if (name === "") return;
                    onOpenPath({
                      hostId: selected.source.hostId,
                      root: selected.source.path,
                      path: name,
                      mode: "edit",
                    });
                  }}
                >
                  <Input
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    placeholder="new_notebook.py"
                    aria-label="New notebook filename"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    className="shrink-0"
                    disabled={newName.trim() === ""}
                  >
                    <Icon name="Plus" className="size-4" />
                    New
                  </Button>
                </form>
              )}

              {currentRecents.length === 0 ? null : (
                <div className="mt-3">
                  <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Recent
                  </h3>
                  <ul className="mt-1.5 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                    {currentRecents.map((notebook) => (
                      <li key={notebook.path}>
                        <button
                          type="button"
                          className="flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-state-hover"
                          onClick={() => {
                            if (selected === null) return;
                            onOpenPath({
                              hostId: selected.source.hostId,
                              root: selected.source.path,
                              path: notebook.path,
                              mode: notebook.mode,
                            });
                          }}
                        >
                          <Icon
                            name="marimo/notebook"
                            className="size-4 shrink-0 text-muted-foreground"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">
                              {notebook.name}
                            </span>
                            <span className="block truncate font-mono text-xs text-muted-foreground">
                              {notebook.path}
                            </span>
                          </span>
                          <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                            {notebook.mode === "edit" ? "Edit" : "App"}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-3">
                {currentScan === undefined ||
                currentScan.status === "loading" ? (
                  <EmptyState>Scanning for Marimo notebooks…</EmptyState>
                ) : currentScan.status === "error" ? (
                  <p role="alert" className="text-sm text-destructive">
                    {currentScan.error ?? "Scan failed."}
                  </p>
                ) : workspaceNotebooks.length === 0 ? (
                  currentRecents.length === 0 ? (
                    <EmptyState>
                      No Marimo notebooks found in this folder. Create one
                      above.
                    </EmptyState>
                  ) : null
                ) : (
                  <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                    {workspaceNotebooks.map((notebook) => (
                      <li key={notebook.path}>
                        <button
                          type="button"
                          className="flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-state-hover"
                          onClick={() => {
                            if (selected === null) return;
                            onOpenPath({
                              hostId: selected.source.hostId,
                              root: selected.source.path,
                              path: notebook.path,
                              mode: "edit",
                            });
                          }}
                        >
                          <Icon
                            name="FileText"
                            className="size-4 shrink-0 text-muted-foreground"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">
                              {notebook.name}
                            </span>
                            <span className="block truncate font-mono text-xs text-muted-foreground">
                              {notebook.path}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {currentScan?.truncated ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Showing the first matches only; narrow the workspace to see
                    more.
                  </p>
                ) : null}
              </div>
            </>
          )}
        </section>

        <section className="mt-6">
          <h2 className="text-sm font-medium">Open by path</h2>
          <form
            className="mt-2 flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const path = manualPath.trim();
              const hostId = manualHostId.trim();
              if (path === "" || hostId === "") return;
              onOpenPath({ hostId, root: null, path, mode: "edit" });
            }}
          >
            <select
              aria-label="Machine"
              className="h-9 rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              value={manualHostId}
              onChange={(event) => setManualHostId(event.target.value)}
            >
              {hosts.map((host) => (
                <option key={host.id} value={host.id}>
                  {host.name}
                </option>
              ))}
            </select>
            <Input
              className="min-w-[220px] flex-1"
              value={manualPath}
              onChange={(event) => setManualPath(event.target.value)}
              placeholder="/absolute/path/notebook.py"
              aria-label="Absolute notebook path"
            />
            <Button
              type="submit"
              size="sm"
              disabled={manualHostId === "" || manualPath.trim() === ""}
            >
              Open
            </Button>
          </form>
          <p className="mt-2 text-xs text-muted-foreground">
            The path is resolved on the selected machine. New files are created
            when opened in Edit mode.
          </p>
        </section>
      </div>
    </div>
  );
}
