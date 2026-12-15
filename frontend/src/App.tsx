import { lazy, Suspense, useEffect, useState } from "react";
import { api, type StatusResponse } from "./api";
import { AutomationNotice, AutomationProvider, AutomationSwitch } from "./automation";
import { HardwareMeters } from "./hardware";
import { Main, Meta, Rail, setRootFontSize, Shell, type IconName, type NavItem } from "./kit";
import { useConnected, useStream } from "./live";
import { parseHash } from "./route";
import { useNewestRead } from "./ui";

// Each page is its own chunk, loaded when it is first opened: the script editor (CodeMirror) and the charts (recharts)
// come only with the pages that show them, so the first load is the shell and the page that is open.
const ApprovalsPage = lazy(() => import("./pages/Approvals").then((m) => ({ default: m.ApprovalsPage })));
const ChatPage = lazy(() => import("./pages/Chat").then((m) => ({ default: m.ChatPage })));
const DashboardPage = lazy(() => import("./pages/Dashboard").then((m) => ({ default: m.DashboardPage })));
const JobsPage = lazy(() => import("./pages/Jobs").then((m) => ({ default: m.JobsPage })));
const LogsPage = lazy(() => import("./pages/Logs").then((m) => ({ default: m.LogsPage })));
const McpToolsPage = lazy(() => import("./pages/McpTools").then((m) => ({ default: m.McpToolsPage })));
const BenchmarksPage = lazy(() => import("./pages/Benchmarks").then((m) => ({ default: m.BenchmarksPage })));
const ModelsPage = lazy(() => import("./pages/Models").then((m) => ({ default: m.ModelsPage })));
const MemoryPage = lazy(() => import("./pages/Memory").then((m) => ({ default: m.MemoryPage })));
const RulesPage = lazy(() => import("./pages/Rules").then((m) => ({ default: m.RulesPage })));
const ProposalsPage = lazy(() => import("./pages/Proposals").then((m) => ({ default: m.ProposalsPage })));
const SettingsPage = lazy(() => import("./pages/Settings").then((m) => ({ default: m.SettingsPage })));

const PAGES: { key: string & IconName; title: string; label: string }[] = [
  { key: "dashboard", title: "Dashboard", label: "dashboard" },
  { key: "jobs", title: "Jobs", label: "jobs" },
  { key: "rules", title: "Rules", label: "rules" },
  { key: "approvals", title: "Approvals", label: "approvals" },
  { key: "proposals", title: "Proposals", label: "proposals" },
  { key: "chat", title: "Chat", label: "chat" },
  { key: "mcp", title: "MCP tools", label: "mcp tools" },
  { key: "memory", title: "Memory", label: "memory" },
  { key: "models", title: "Models", label: "models" },
  { key: "benchmarks", title: "Benchmarks", label: "benchmarks" },
  { key: "logs", title: "Logs", label: "logs" },
  { key: "settings", title: "Settings", label: "settings" },
];

/** The path segments of the address, decoded once (see parseHash): the links encode each one (`#/jobs/test%3Adisk`, see
 *  EntityRefs), so a page gets the plain name ("test:disk") and encodes it itself where it puts it into a request. The
 *  query (the filters of a list) is the page's own business (useUrlFilters). */
const readRoute = () => parseHash(location.hash).path;

/** ["v0.8.5", "c2448e1"], once the server has said so (the rail joins the parts). */
function useVersion(): string[] | null {
  const [version, setVersion] = useState<string[] | null>(null);
  useEffect(() => {
    api.get<{ version: string; commit?: string | null }>("/api/info").then(
      (i) => setVersion([`v${i.version}`, i.commit ?? ""]),
      () => undefined,
    );
  }, []);
  return version;
}

/** The text size of the page is a server setting (general.root_font_size), so every device shows the same. */
function useRootFontSize(): void {
  useEffect(() => {
    api.get<{ values: { general: { root_font_size: number } } }>("/api/settings").then(
      (s) => setRootFontSize(s.values.general.root_font_size),
      () => undefined,
    );
  }, []);
}

export function App() {
  const [route, setRoute] = useState(readRoute);
  const connected = useConnected();
  const version = useVersion();
  useRootFontSize();
  const [pending, setPending] = useState(0);
  const [proposals, setProposals] = useState(0);

  useEffect(() => {
    const onHash = () => {
      setRoute(readRoute());
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // stream events come in bursts: only the newest read asked for sets the counts
  const ask = useNewestRead();
  const loadPending = () => {
    const isNewest = ask();
    return api.get<StatusResponse>("/api/status").then(
      (s) => {
        if (!isNewest()) return;
        setPending(s.pending_approvals);
        setProposals(s.pending_proposals);
      },
      () => undefined,
    );
  };
  useEffect(() => {
    void loadPending();
  }, []);
  useStream(["approval", "action", "proposal"], () => void loadPending());

  const page = PAGES.some((p) => p.key === route[0]) ? route[0] : "dashboard";
  const params = route.slice(1);
  // Tabs, history and screen readers tell pages apart by the title.
  const title = PAGES.find((p) => p.key === page)?.title ?? "Dashboard";
  useEffect(() => {
    document.title = `${title} · AI Server Monitor`;
  }, [title]);

  const items: NavItem[] = PAGES.map((p) => ({
    key: p.key,
    label: p.label,
    href: `#/${p.key}`,
    icon: p.key,
    count: p.key === "approvals" ? pending : p.key === "proposals" ? proposals : undefined,
  }));

  return (
    <AutomationProvider>
      <Shell>
        <Rail items={items} active={page} live={connected} version={version} meters={<HardwareMeters />}>
          <AutomationSwitch />
        </Rail>
        <Main resetOn={route.join("/")}>
          <AutomationNotice />
          <Suspense fallback={<Meta>Loading…</Meta>}>
            {page === "jobs" ? (
              <JobsPage params={params} />
            ) : page === "rules" ? (
              <RulesPage params={params} />
            ) : page === "approvals" ? (
              <ApprovalsPage params={params} />
            ) : page === "proposals" ? (
              <ProposalsPage params={params} />
            ) : page === "chat" ? (
              <ChatPage />
            ) : page === "mcp" ? (
              <McpToolsPage />
            ) : page === "memory" ? (
              <MemoryPage params={params} />
            ) : page === "models" ? (
              <ModelsPage />
            ) : page === "benchmarks" ? (
              <BenchmarksPage params={params} />
            ) : page === "logs" ? (
              <LogsPage params={params} />
            ) : page === "settings" ? (
              <SettingsPage />
            ) : (
              <DashboardPage />
            )}
          </Suspense>
        </Main>
      </Shell>
    </AutomationProvider>
  );
}
