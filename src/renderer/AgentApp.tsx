import { AttentionInbox } from "./AttentionInbox";
import { inboxItems,readInbox,isSnoozed } from "./attention-inbox";
import { DraftHistory } from "./DraftHistory";
import { draftSpeed, parseFastCommand, setDraftSpeed, type ChatSpeed } from "./chat-speed";
import { recordWorkspaceRoute, workspaceHistoryTarget, type WorkspaceNavigation } from "./workspace-navigation";
import { RelayMark } from "./RelayArt";
import { WorkspaceHome } from "./WorkspaceHome";
import { CommandPalette } from "./CommandPalette";
import { t, useI18n, setLanguage, errorText } from "./i18n";
import { MessageQueue } from "./MessageQueue";
import { loadDraftState, saveDraftState, remainingDraft, remainingFiles,confirmNativeDraft } from "./drafts";
import {NativeFollowupRecovery,type PendingNativeFollowup} from "./native-followup-recovery";
import {nativeFollowupSchema} from "../shared/native-followup";
import {parseSubagentCommand, type SubagentPolicy} from "../shared/subagents";
import {NativeCreationRecovery,type PendingNativeCreation} from "./native-creation-recovery";
import { ChatSearch } from "./ChatSearch";
import { TaskCenter } from "./TaskCenter";
import { WindowsMissionWorkspace } from "./WindowsMissionWorkspace";
import { WindowsCommandPalette } from "./WindowsCommandPalette";
import { WindowsWorkNavigator } from "./WindowsWorkNavigator";
import { useWindowsShellNavigation } from "./useWindowsShellNavigation";
import { WindowsTaskNotebook } from "./WindowsTaskNotebook";
import { desktopShortcut } from "./windows-keyboard";
import { colorContrast, windowsAppearanceStyle } from "./windows-theme";
import { TaskTemplates } from "./TaskTemplates";
import { TaskReport } from "./TaskReport";
import { DeliveryDialog, DeliverySummary } from "./DeliveryDialog";
import { readDeliveryDraft, writeDeliveryDraft, clearDeliveryDraft } from "./delivery-draft";
import {RefreshQueue} from "../shared/refresh-queue";
import { CopyButton } from "./CopyButton";
import { CliSetupNotice } from "./CliSetupNotice";
import { RecoveryNotice, RecoveryHistory } from "./RecoveryNotice";
import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
} from "react";
import type {
  Account,
  Approval,
  ChatAttachment,
  ChatItem,
  ChatPage,
  HistoryEntry,
  Job,
  Snapshot,
} from "../shared/types";
import { capabilities } from "../shared/capabilities";
import { GOAL_OBJECTIVE_MAX_LENGTH } from "../shared/goal";
import { Dialog } from "./Dialog";
import { ModelPicker } from "./ModelPicker";
import { providerBucket, providerLabel, providerOf, routedProviderAccounts } from "../shared/providers";
import type { Provider } from "../shared/providers";
import { PermissionPicker } from "./PermissionPicker";
import { ImageThumbnail } from "./ChatImages";
import { WorkProgress } from "./WorkProgress";
import { ActivityTimeline } from "./ActivityTimeline";
import { importPastedFiles } from "./paste-files";
import { MotionRegion, ModalPresence } from "./MotionRegion";
import { mergePage } from "./chat-view";
import { followChat } from "./chat-scroll";
import { TerminalPane } from "./TerminalPane";
import { Workbench, type WorkbenchTab } from "./Workbench";
import { ExtensionsPage, SchedulesPage } from "./FeaturePages";
import { SettingsPage } from "./SettingsPage";
import { TurnHistory } from "./TurnHistory";
import { ImportAllControl } from "./ImportAllControl";
import { pruneQuestionDrafts } from "./QuestionPanel";
import type { DesktopData } from "../core/desktop";
import {
  Archive,
  ArrowLeft,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  Blocks,
  BookOpen,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleHelp,
  Clipboard,
  Command,
  Download,
  Ellipsis,
  ExternalLink,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  GitBranch,
  GitCompareArrows,
  MessagesSquare,
  ListTodo,
  LayoutDashboard,
  LoaderCircle,
  Menu,
  MessageSquare,
  MessageCircleQuestion,
  Network,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquarePen,
  SquareTerminal,
  Target,
  Undo2,
  Zap,
  X,
} from "lucide-react";
import "./agent.css";
import "./desktop.css";
import "./workspace-shell.css";

const names: Record<string, string> = {
  queued: "排队中",
  preparing: "连接中",
  running: "正在工作",
  pausing: "正在停止",
  rotating: "自动切换账户",
  waiting: "等待可用额度",
  paused: "已暂停",
  watching: "监控中",
  needs_attention: "需要处理",
  completed: "本轮完成",
  cancelled: "已取消",
};
const running = (j?: Job) =>
  !!j &&
  (!!j.autoRecovery ||
    [
      "queued",
      "preparing",
      "running",
      "pausing",
      "rotating",
      "waiting",
      "watching",
    ].includes(j.state));
const jobLabel = (j: Job) =>
  j.autoRecovery
    ? "正在自动恢复"
    : j.state === "waiting" && j.waitingFor === "model"
      ? "等待模型账户"
      : names[j.state];
const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) || p;
function fitComposer(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = `${Math.min(200, Math.max(40, input.scrollHeight))}px`;
}
export function providerReadyAccountCount(accounts: Account[], provider: Provider) {
  return accounts.filter((account) => account.enabled && account.status === "ready" && providerOf(account) === provider).length;
}
export function geminiModelReadiness(account: Account | Account[] | undefined, model: string) {
  const accounts = account ? Array.isArray(account) ? account : [account] : [];
  const readyAccounts = accounts.filter((item) => item.enabled && item.status === "ready");
  if (!readyAccounts.length) return "account" as const;
  const models = readyAccounts.flatMap((item) => item.gemini?.models || []);
  if (!models.length) return "refresh" as const;
  if (!model) return "choose" as const;
  return models.some((entry) => entry.model === model || entry.id === model) ? "ready" as const : "refresh" as const;
}
export function supportsCodexNativeOperations(provider: Provider) {
  return provider === "codex";
}
export function AgentApp({
  management,
  approval,
}: {
  management: (tab: string) => React.ReactNode;
  approval: (a: Approval, respond: (v: unknown) => void) => React.ReactNode;
}) {
  useI18n();

  const [snapshot, setSnapshot] = useState<Snapshot>();
  const platformRef = useRef("");
  platformRef.current = snapshot?.platform || "";
  const [turnHistory, setTurnHistory] = useState(false);
  const [contentSearch, setContentSearch] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false), [deliveryVersion,setDeliveryVersion]=useState(0);
  const [visibleProjects, setVisibleProjects] = useState(30),
    [visibleThreads, setVisibleThreads] = useState<Record<string, number>>({});
  const [selected, setSelectedValue] = useState<string | undefined>(
    () => localStorage.getItem("relay.lastChat") || undefined,
  );
  const selectionVersion=useRef(0);
  const setSelected=(value:string|undefined)=>{selectionVersion.current++;setSelectedValue(value);};
  const [manage, setManageValue] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const actionPending=useRef(false);
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [inspector, setInspector] = useState(
    () => localStorage.getItem("relay.inspector") !== "false",
  );
  const [workspaceTab, setWorkspaceTab] = useState<WorkbenchTab>("summary");
  const [previewFile, setPreviewFile] = useState("");
  const [desktop, setDesktop] = useState<DesktopData>({
    projects: [],
    schedules: [],
    preferences: { theme: "dark", notifications: true },
  });
  const desktopReads=useRef<RefreshQueue<DesktopData>|undefined>(undefined);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [screen, setScreenValue] = useState("chat");
  const [taskFocus, setTaskFocus] = useState({ filter: "active", project: "", visit: 0 });
  // Keep the project list and chat history independent. Utility pages have
  // their own navigation and can opt into chat history via the same toggle.
  const sidebarContext = manage || !["chat", "workspace"].includes(screen) ? "tools" : screen === "workspace" ? "projects" : "chat";
  const [sidebars, setSidebars] = useState({ chat: true, projects: true, tools: false });
  const sidebarHidden = !sidebars[sidebarContext];
  const [focusMode, setFocusMode] = useState(() => localStorage.getItem("relay.focusMode") === "true");
  const toggleSidebar = useCallback(() => {
    setFocusMode(false);
    setSidebars(previous => ({ ...previous, [sidebarContext]: focusMode || !previous[sidebarContext] }));
  }, [sidebarContext, focusMode]);
  useEffect(() => localStorage.setItem("relay.focusMode", String(focusMode)), [focusMode]);
  const [terminal, setTerminal] = useState(false);
  const [composerMenu, setComposerMenu] = useState(false);
  const [threadMenu, setThreadMenu] = useState(false);
  const [palette, setPalette] = useState(false);
  const [inboxOpen,setInboxOpen]=useState(false);
  const [inboxClock,setInboxClock]=useState(Date.now());
  useEffect(()=>{const update=()=>setInboxClock(Date.now()),timer=setInterval(update,15000);window.addEventListener("storage",update);return()=>{clearInterval(timer);window.removeEventListener("storage",update);};},[]);
  const [commandOpen, setCommandOpen] = useState(false);
  const [notebookOpen, setNotebookOpen] = useState(false);
  const [navigationIssue, setNavigationIssue] = useState("");
  const navigateAction = useRef<(direction: -1 | 1) => void>(() => {});
  const manageAction = useRef<(section: string) => void>(() => {});
  const openJobAction = useRef<(id: string) => void>(() => {});
  const [planMode, setPlanMode] = useState(false);
  const [goalMode, setGoalMode] = useState(false);
  const [goalBudget, setGoalBudget] = useState("");
  const [multiAgent, setMultiAgent] = useState(false);
  const [subagentPolicy, setSubagentPolicy] = useState<SubagentPolicy>({ maxAgents: 10 });
  const [subagentNotice, setSubagentNotice] = useState("");
  const [environment, setEnvironment] = useState("local");
  const [branch, setBranch] = useState("HEAD");
  const [branchList, setBranchList] = useState<string[]>([]);
  const [history, setHistory] = useState(false);
  const [operations, setOperations] = useState(false);
  const [operationMethod, setOperationMethod] = useState(
    "thread/compact/start",
  );
  const [rename, setRename] = useState(false);
  const [title, setTitle] = useState("");
  const [initialDrafts] = useState(() => loadDraftState(localStorage));
  const [drafts, setDraftValues] = useState(initialDrafts.drafts);
  const [files, setFileValues] = useState(initialDrafts.files);
  const draftStateRef=useRef(initialDrafts);
  const setDrafts=(update:React.SetStateAction<Record<string,string>>)=>{
    const next=typeof update==="function"?update(draftStateRef.current.drafts):update;
    draftStateRef.current={...draftStateRef.current,drafts:next};setDraftValues(next);
  };
  const setFiles=(update:React.SetStateAction<Record<string,ChatAttachment[]>>)=>{
    const next=typeof update==="function"?update(draftStateRef.current.files):update;
    draftStateRef.current={...draftStateRef.current,files:next};setFileValues(next);
  };
  const nativeFollowups=useRef<NativeFollowupRecovery|undefined>(undefined);
  const [nativeReady,setNativeReady]=useState(false);
  const [nativeEntries,setNativeEntries]=useState<PendingNativeFollowup[]>([]);
  const [nativeFault,setNativeFault]=useState("");
  const [nativeMessages,setNativeMessages]=useState<Record<string,string>>({});
  const nativeCreations=useRef<NativeCreationRecovery|undefined>(undefined);
  const [creationReady,setCreationReady]=useState(false),[creationFault,setCreationFault]=useState("");
  const [creationEntries,setCreationEntries]=useState<PendingNativeCreation[]>([]);
  const [creationMessages,setCreationMessages]=useState<Record<string,{text:string;jobId?:string;cwd:string}>>({});
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const [pasting, setPasting] = useState<Record<string, number>>({});
  const pasteLocks = useRef(new Map<string, number>());
  const [cwd, setCwd] = useState(
    () => localStorage.getItem("relay.project") || "",
  );
  const [model, setModel] = useState("");
  const [provider, setProvider] = useState<"codex" | "gemini">("codex");
  const [effort, setEffort] = useState("");
  const [sandbox, setSandbox] = useState<Job["sandbox"]>("workspaceWrite");
  const [modelPicker, setModelPicker] = useState(false);
  const [page, setPage] = useState<ChatPage>({ items: [], total: 0 });
  const [older, setOlder] = useState<ChatItem[]>([]);
  const [olderBefore, setOlderBefore] = useState<number>();
  const transcript = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const scrollControl = useRef<ReturnType<typeof followChat> | null>(null);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const lastScroll = useRef<{ id?: string; top: number } | undefined>(
    undefined,
  );
  const viewCache = useRef(
    new Map<
      string,
      {
        page: ChatPage;
        older: ChatItem[];
        before?: number;
        top: number;
        follow: boolean;
      }
    >(),
  );
  const following = useRef(true);
  const selectedRef = useRef(selected);
  const selectAction = useRef(() => {});
  const preferencesRef = useRef(desktop.preferences);
  preferencesRef.current = desktop.preferences;
  const initialSelection = useRef(false);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const focusAfterHistory = useRef(false);
  const modelDirty = useRef(false);
  selectedRef.current = selected;
  const job = snapshot?.jobs.find((j) => j.id === selected);
  const activeProvider = job ? providerOf(job) : provider;
  const providerAccounts = snapshot?.accounts || [];
  const pools = {
    codex: routedProviderAccounts(providerAccounts, "codex", job?.mode),
    gemini: routedProviderAccounts(providerAccounts, "gemini"),
  };
  const providerAccountIds = {
    codex: pools.codex.find(account => account.status === "ready")?.id,
    gemini: pools.gemini.find(account => account.status === "ready")?.id,
  };
  const providerAccountsForProvider = pools[activeProvider];
  const providerReady = providerReadyAccountCount(providerAccountsForProvider, activeProvider);
  const providerAccount = providerAccountsForProvider.find(account => account.status === "ready")
    || providerAccountsForProvider[0] || providerAccounts.find(account => providerOf(account) === activeProvider);
  const geminiReadiness = activeProvider === "gemini" ? geminiModelReadiness(providerAccountsForProvider, model) : "ready";
  const providerModelBlocked = activeProvider === "gemini" && geminiReadiness !== "ready";
  const activeTaskCount =
    snapshot?.jobs.filter((j) =>
      ["preparing", "running", "pausing"].includes(j.state),
    ).length || 0;
  const familyOwner =
    job &&
    snapshot?.jobs.find(
      (other) =>
        other.id !== job.id &&
        (other.runtimeHomeId || other.id) === (job.runtimeHomeId || job.id) &&
        ["preparing", "running", "pausing", "rotating"].includes(other.state),
    );
  const inputRequests = (snapshot?.approvals || []).filter(
    (a) => a.kind === "input",
  );
  const chatQuestions = inputRequests.filter((a) => a.jobId === selected);
  const questionsSignature = inputRequests
    .map((a) => `${a.jobId}:${a.historyId}:${a.responsePending}`)
    .join("|");
  const seenQuestions = useRef(new Set<string>());
  useEffect(() => {
    pruneQuestionDrafts(undefined, inputRequests);
    const fresh = chatQuestions.filter(
      (a) => !seenQuestions.current.has(`${a.jobId}:${a.historyId || a.id}`),
    );
    for (const a of fresh)
      seenQuestions.current.add(`${a.jobId}:${a.historyId || a.id}`);
    while (seenQuestions.current.size > 200)
      seenQuestions.current.delete(
        seenQuestions.current.values().next().value!,
      );
    if (fresh.some((a) => (a.params as any)?.isBlocking !== false)) {
      setWorkspaceTab("questions");
      setInspector(true);
      setPreviewFile("");
    }
  }, [selected, questionsSignature]);
  const key = selected ?? `new:${cwd}`;
  const [, refreshDraftSpeed] = React.useReducer((value: number) => value + 1, 0);
  const speed = job ? job.serviceTier || "auto" : draftSpeed(key);
  const customSpeed = !["auto","fast","default"].includes(speed);
  const deliveryDraft = useMemo(()=>readDeliveryDraft(key),[key,deliveryVersion]);
  const draft = drafts[key] ?? "",
    attachments = files[key] ?? [];
  const pendingNative=nativeEntries.find(record=>record.request.input.id===job?.id);
  const pendingCreation=!job?creationEntries.find(record=>record.draftKey===key||record.request.input.cwd===cwd):undefined;
  const creationMessage=creationMessages[key]||(!job?Object.values(creationMessages).find(value=>value.cwd===cwd):undefined);
  const call = useCallback(async (name: string, args?: unknown): Promise<any> => {
    try {
      return await window.relay.command(name, args);
    } catch (e) {
      // Git controls retain actionable errors beside the affected draft/diff.
      if (!name.startsWith("telegram.") && !name.startsWith("checkpoints.") && ![
        "workspace.branchList", "workspace.switchBranch", "workspace.changes",
        "workspace.diff", "workspace.git", "workspace.gitHunk",
      ].includes(name))
        setError(errorText(e));
      throw e;
    } finally {
      if(["schedule.save","schedule.remove","schedule.run","schedule.abandon"].includes(name))desktopReads.current?.invalidate();
    }
  }, []);
  const action = (fn: () => Promise<unknown>) => {
    if (actionPending.current) return;
    actionPending.current=true;
    setPending(true);
    setError("");
    void fn()
      .catch((e) => setError(errorText(e)))
      .finally(() => {actionPending.current=false;setPending(false);});
  };
  const addPastedFiles = (
    target: string,
    operation: () => Promise<ChatAttachment[]>,
  ) => {
    pasteLocks.current.set(target, (pasteLocks.current.get(target) || 0) + 1);
    setPasting(Object.fromEntries(pasteLocks.current));
    void operation()
      .then((added) => {
        setFiles((previous) => ({
          ...previous,
          [target]: [...(previous[target] || []), ...added].slice(0, 20),
        }));
      })
      .catch((e) => setError(t(String(e).replace(/^Error: /, ""))))
      .finally(() => {
        const remaining = (pasteLocks.current.get(target) || 1) - 1;
        if (remaining) pasteLocks.current.set(target, remaining);
        else pasteLocks.current.delete(target);
        setPasting(Object.fromEntries(pasteLocks.current));
      });
  };
  const refreshDesktop = () => {
    desktopReads.current?.invalidate();
  };
  const openTaskCenter = (filter = "active", project = "") => {
    setTaskFocus(previous => ({ filter, project, visit: previous.visit + 1 }));
    setManage("");
    setScreen("tasks");
  };
  const openFile = (path: string) => {
    setWorkspaceTab("files");
    setPreviewFile(path);
    setInspector(true);
  };
  useEffect(() => {
    const queue=new RefreshQueue<DesktopData>(async()=>await window.relay.command("desktop.read") as DesktopData,setDesktop,error=>setError(String(error)));
    desktopReads.current=queue;queue.refresh();
    return()=>{queue.dispose();if(desktopReads.current===queue)desktopReads.current=undefined;};
  }, []);
  useEffect(() => {
    setLanguage(desktop.preferences?.language || "auto");
  }, [desktop.preferences?.language]);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    const save = () => {
      try { saveDraftState(localStorage, draftStateRef.current); setDraftSaveFailed(false); }
      catch { setDraftSaveFailed(true); }
    };
    const timer = setTimeout(save, 250);
    window.addEventListener("pagehide", save);
    window.addEventListener("beforeunload", save);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("beforeunload", save);
      // Flush the previous render before switching chats or unmounting.
      try { saveDraftState(localStorage, draftStateRef.current); } catch {}
    };
  }, [drafts, files]);
  useLayoutEffect(() => {
    if (messageInput.current) fitComposer(messageInput.current);
  }, [draft, key, screen, manage, desktop.preferences?.uiFont]);
  useEffect(() => {
    const input = messageInput.current;
    if (!input) return;
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      fitComposer(input);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [screen, manage]);
  const lastJobProvider = useRef<{ id: string; provider: Provider } | undefined>(undefined);
  useEffect(() => {
    if (!job) {
      lastJobProvider.current = undefined;
      return;
    }
    const currentProvider = providerOf(job);
    const jobChanged = lastJobProvider.current?.id !== job.id;
    const providerChanged =
      !!lastJobProvider.current &&
      lastJobProvider.current.id === job.id &&
      lastJobProvider.current.provider !== currentProvider;
    lastJobProvider.current = { id: job.id, provider: currentProvider };
    if (jobChanged || providerChanged) {
      modelDirty.current = false;
      setProvider(currentProvider);
    }
    if (jobChanged || providerChanged || !modelDirty.current) {
      setModel(job.model);
      setEffort(job.effort || "");
    }
  }, [job?.id, job?.provider, job?.model, job?.effort]);
  useEffect(() => {
    localStorage.setItem("relay.inspector", String(inspector));
  }, [inspector]);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (platformRef.current === "win32") {
        const shortcut = desktopShortcut(e, { modal: !!document.querySelector("dialog:modal"), terminal: e.target instanceof Element && !!e.target.closest(".xterm") });
        if (!shortcut) return;
        e.preventDefault();
        if (shortcut === "commands") setCommandOpen(true);
        else if (shortcut === "search") setPalette(true);
        else if (shortcut === "newChat") selectAction.current();
        else if (shortcut === "sidebar") toggleSidebar();
        else if (shortcut === "terminal") setTerminal(value => !value);
        else if (shortcut === "settings") manageAction.current("settings");
        else if (shortcut === "back" || shortcut === "forward") navigateAction.current(shortcut === "back" ? -1 : 1);
        else { setPalette(false); setComposerMenu(false); setThreadMenu(false); }
        return;
      }
      if (document.querySelector("dialog:modal")) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((v) => !v);
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        selectAction.current();
      }
      if (mod && e.key === "b") {
        e.preventDefault();
        toggleSidebar();
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFocusMode(v => !v);
      }
      if (mod && e.key === "j") {
        e.preventDefault();
        setTerminal((v) => !v);
      }
      if (mod && e.key === ",") {
        e.preventDefault();
        manageAction.current("settings");
      }
      if (e.key === "Escape") {
        setPalette(false);
        setComposerMenu(false);
        setThreadMenu(false);
      }
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [toggleSidebar]);
  useEffect(() => {
    let alive = true;
    void window.relay
      .snapshot()
      .then((s) => {
        if (alive) setSnapshot(s);
      })
      .catch((e) => setError(String(e)));
    const offOpen = window.relay.onOpenJob?.(id => openJobAction.current(id));
    const off = window.relay.onSnapshot((s) => {
      if (alive) setSnapshot(s);
    });
    return () => {
      alive = false;
      off();
      offOpen?.();
    };
  }, []);
  useEffect(() => {
    const cached = selected ? viewCache.current.get(selected) : undefined;
    setPage(cached?.page || { items: [], total: 0 });
    setOlder(cached?.older || []);
    setOlderBefore(cached?.before);
    following.current = cached?.follow ?? true;
    void window.relay.command("chat.watch", { id: selected }).catch(() => {});
    if (!selected) return;
    let alive = true,
      loading = false;
    const read = async () => {
      if (loading) return;
      loading = true;
      try {
        const value = (await window.relay.command("chat.read", {
          id: selected,
        })) as ChatPage;
        if (alive) setPage((previous) => mergePage(previous, value));
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        loading = false;
      }
    };
    void read();
    const offChat = window.relay.onChat?.((update) => {
      if (alive && update.id === selected)
        setPage((previous) => mergePage(previous, update.page));
    });
    const timer = setInterval(read, window.relay.onChat ? 8000 : 1200);
    return () => {
      alive = false;
      clearInterval(timer);
      offChat?.();
    };
  }, [selected]);
  useEffect(() => {
    if (!scroll.current || !transcript.current) return;
    const viewport = scroll.current;
    if (!selected) { viewport.scrollTop = 0; setAwayFromLatest(false); return; }
    const position =
      lastScroll.current?.id === selected
        ? lastScroll.current
        : selected
          ? viewCache.current.get(selected)
          : undefined;
    const control = followChat(
      viewport,
      transcript.current,
      following,
      (away) => {
        lastScroll.current = { id: selected, top: viewport.scrollTop };
        setAwayFromLatest(away);
      },
      !following.current ? position?.top : undefined,
    );
    scrollControl.current = control;
    return () => {
      control.destroy();
      scrollControl.current = null;
    };
  }, [selected, screen, manage]);
  const selectNow = (j?: Job) => {
    setManageValue("");
    if (selected) {
      viewCache.current.set(selected, {
        page,
        older,
        before: olderBefore,
        top: scroll.current?.scrollTop || 0,
        follow: following.current,
      });
      while (viewCache.current.size > 5)
        viewCache.current.delete(viewCache.current.keys().next().value!);
    }
    setScreenValue("chat");
    setPreviewFile("");
    setThreadMenu(false);
    setSelected(j?.id);
    if (snapshot?.platform === "win32") setArchived(!!j?.archived);
    if (j) localStorage.setItem("relay.lastChat", j.id);
    else localStorage.removeItem("relay.lastChat");
    modelDirty.current = false;
    setError("");
    if (j) {
      setProvider(providerOf(j));
      setModel(j.model);
      setEffort(j.effort || "");
      setSandbox(j.sandbox);
      setPlanMode(!!j.planMode);
      setMultiAgent(j.multiAgent === true);
      setSubagentPolicy(j.subagentPolicy || { maxAgents: 10 });
    }
    setSubagentNotice("");
  };
  const [navigation, setNavigation] = useState<WorkspaceNavigation>({entries: [], index: -1});
  useEffect(() => {
    if (!snapshot) return;
    setNavigation(previous => recordWorkspaceRoute(previous, {screen, manage, jobId: selected, cwd}));
  }, [screen, manage, selected, cwd, !!snapshot]);
  const availableNavigationJobs = new Set(snapshot?.jobs.map(item => item.id) || []);
  const previousRoute = workspaceHistoryTarget(navigation, -1, availableNavigationJobs);
  const nextRoute = workspaceHistoryTarget(navigation, 1, availableNavigationJobs);
  function goToLegacyRoute(index: number) {
    if (index < 0) return;
    const route = navigation.entries[index];
    const destination = snapshot?.jobs.find(item => item.id === route.jobId);
    setNavigation(previous => ({...previous,index}));
    select(destination);
    setArchived(!!destination?.archived);
    if (!destination) { setCwd(route.cwd); localStorage.setItem("relay.project", route.cwd); }
    setScreen(route.screen); setManage(route.manage);
  }
  const shellNavigation = useWindowsShellNavigation({ snapshot, screen, manage, selected, call,
    readSnapshot: () => window.relay.snapshot(), acceptSnapshot: setSnapshot,
    openWorkspace: () => { setManageValue(""); setScreenValue("workspace"); }, selectJob: selectNow, onIssue: setNavigationIssue });
  const navigationError = (cause: unknown) => setNavigationIssue(errorText(cause));
  const setManage = (section: string) => {
    if (!section || snapshot?.platform !== "win32") { setManageValue(section); return; }
    void shellNavigation.leave(() => setManageValue(section)).catch(navigationError);
  };
  const setScreen = (destination: string) => {
    if (destination === "workspace" || snapshot?.platform !== "win32") { setScreenValue(destination); return; }
    void shellNavigation.leave(() => setScreenValue(destination)).catch(navigationError);
  };
  const select = (value?: Job) => {
    if (snapshot?.platform !== "win32") { selectNow(value); return; }
    if (value) void shellNavigation.navigateRecorded({ kind: "job", jobId: value.id }).catch(navigationError);
    else void shellNavigation.leave(() => selectNow()).catch(navigationError);
  };
  const changeComposerProvider = (next: Provider) => {
    if (job || next === activeProvider) return;
    setProvider(next);
    setModel("");
    setEffort("");
    modelDirty.current = true;
    setModelPicker(true);
  };
  const switchConversationProvider = async (
    nextProvider: Provider,
    nextModel: string,
    nextEffort: string,
  ) => {
    if (!job) return;
    if (nextProvider === activeProvider) {
      modelDirty.current = true;
      setModel(nextModel);
      setEffort(nextEffort);
      return;
    }
    if (actionPending.current) throw new Error(t("当前操作尚未完成，请稍后重试。"));
    actionPending.current = true;
    setPending(true);
    setError("");
    const targetJobId = job.id;
    try {
      const updated = await call("chat.switchProvider", {
        id: targetJobId,
        provider: nextProvider,
        model: nextModel,
        effort: nextEffort,
      });
      const candidate =
        updated &&
        typeof updated === "object" &&
        "id" in updated &&
        (updated as Job).id === targetJobId &&
        (updated as Job).provider === nextProvider &&
        typeof (updated as Job).model === "string" &&
        typeof (updated as Job).updatedAt === "number"
          ? (updated as Job)
          : undefined;
      if (!candidate) {
        const message = t("切换平台返回无效会话状态，请重试。");
        setError(message);
        throw new Error(message);
      }
      setSnapshot((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          jobs: prev.jobs.map((item) => {
            if (item.id !== targetJobId) return item;
            if (item.updatedAt > candidate.updatedAt) return item;
            return candidate;
          }),
        };
      });
      if (selectedRef.current === targetJobId) {
        lastJobProvider.current = { id: targetJobId, provider: providerOf(candidate) };
        modelDirty.current = false;
        setProvider(providerOf(candidate));
        setModel(candidate.model);
        setEffort(candidate.effort || "");
      }
    } finally {
      actionPending.current = false;
      setPending(false);
    }
  };
  selectAction.current = () => select();
  manageAction.current = setManage;
  openJobAction.current = id => {
    if (snapshot?.platform === "win32") void shellNavigation.navigateRecorded({ kind: "job", jobId: id }).catch(navigationError);
    else {
      const target = snapshot?.jobs.find((item) => item.id === id);
      if (target) selectNow(target);
      else { setSelected(id); setManageValue(""); setScreenValue("chat"); }
    }
  };
  useEffect(() => {
    if (!snapshot || initialSelection.current) return;
    initialSelection.current = true;
    const saved = snapshot.jobs.find((j) => j.id === selected);
    if (saved) {
      selectNow(saved);
      setArchived(!!saved.archived);
    } else {
      if (selected) setSelected(undefined);
      if (snapshot.platform === "win32") setScreen("workspace");
    }
  }, [snapshot]);
  const navigate = (direction: -1 | 1) => { void shellNavigation.move(direction); };
  navigateAction.current = navigate;
  const chooseProject = async () => {
    const dir = await call("choose.directory");
    if (dir) {
      setCwd(dir);
      localStorage.setItem("relay.project", dir);
      await call("project.add", dir);
      refreshDesktop();
      if (job) await call("chat.update", { id: job.id, cwd: dir });
    }
  };
  const newProject = async () => {
    const dir = await call("choose.directory");
    if (dir) {
      await call("project.add", dir);
      setCwd(dir);
      localStorage.setItem("relay.project", dir);
      select();
      refreshDesktop();
    }
  };
  useEffect(()=>{
    let alive=true,initializing=false,controller:NativeFollowupRecovery|undefined;
    const fail=(error:unknown)=>{if(alive)setNativeFault(errorText(error));};
    const initialize=()=>{
    if(initializing||controller||!alive)return;initializing=true;
    void window.relay.command("chat.submission.identity").then(identity=>{
      if(!alive)return;
      const id=nativeFollowupSchema.shape.installationId.parse(identity);
      controller=new NativeFollowupRecovery({storage:localStorage,identity:id,call:(name,args)=>window.relay.command(name,args),
        accepted:record=>{
          const next=confirmNativeDraft(localStorage,draftStateRef.current,record.request.requestId,record.request.input.id,record.draft,record.request.input.attachments);
          draftStateRef.current=next;setDrafts(next.drafts);setFiles(next.files);
          setNativeMessages(values=>({...values,[record.request.input.id]:""}));
        },
        rejected:(record,result)=>{if(result.state==="rejected")setNativeMessages(values=>({...values,[record.request.input.id]:result.error}));},
        changed:()=>{if(alive&&controller)setNativeEntries(controller.entries());},
      });
      nativeFollowups.current=controller;setNativeReady(true);setNativeFault("");setNativeEntries(controller.entries());
      return controller.drain();
    }).catch(fail).finally(()=>{initializing=false;});
    };initialize();
    const timer=setInterval(()=>{if(controller)void controller.drain().catch(fail);else initialize();},3000);
    return()=>{alive=false;clearInterval(timer);controller?.dispose();if(nativeFollowups.current===controller)nativeFollowups.current=undefined;};
  },[]);
  useEffect(()=>{
    let alive=true,initializing=false,controller:NativeCreationRecovery|undefined;
    const fail=(error:unknown)=>{if(alive)setCreationFault(errorText(error));};
    const initialize=()=>{
      if(initializing||controller||!alive)return;initializing=true;
      void window.relay.command("chat.submission.identity").then(identity=>{
        if(!alive)return;
        const id=nativeFollowupSchema.shape.installationId.parse(identity);
        controller=new NativeCreationRecovery({storage:localStorage,identity:id,call:(name,args)=>window.relay.command(name,args),
          accepted:(record,result)=>{
            const next=confirmNativeDraft(localStorage,draftStateRef.current,record.request.requestId,record.draftKey,record.draft,record.request.input.attachments||[]);
            draftStateRef.current=next;setDrafts(next.drafts);setFiles(next.files);
            clearDeliveryDraft(record.draftKey,record.request.input.deliveryChecks||[]);setDeliveryVersion(value=>value+1);
            if (draftSpeed(record.draftKey) === record.request.input.serviceTier)
              setDraftSpeed(record.draftKey, "auto");
            setCreationMessages(values=>({...values,[record.draftKey]:{text:"原创建请求已确认，聊天已保留。",jobId:result.jobId,cwd:record.request.input.cwd}}));
          },
          rejected:(record,result)=>{if(result.state==="rejected")setCreationMessages(values=>({...values,[record.draftKey]:{text:result.error,cwd:record.request.input.cwd}}));},
          changed:()=>{if(alive&&controller){setCreationEntries(controller.entries());setCreationFault("");}},
        });
        nativeCreations.current=controller;setCreationReady(true);setCreationFault("");setCreationEntries(controller.entries());
        return controller.drain();
      }).catch(fail).finally(()=>{initializing=false;});
    };initialize();
    const timer=setInterval(()=>{if(controller)void controller.drain().catch(fail);else initialize();},3000);
    return()=>{alive=false;clearInterval(timer);controller?.dispose();if(nativeCreations.current===controller)nativeCreations.current=undefined;};
  },[]);
  const changeSpeed = async (next: ChatSpeed) => {
    if (job) {
      await call("chat.serviceTier", { id: job.id, serviceTier: next });
      setSnapshot(await window.relay.snapshot());
    } else {
      setDraftSpeed(key, next);
      refreshDraftSpeed();
    }
  };
  const send = async (
    mode: "send" | "queue" | "steer" = "send",
    review = false,
    saveGoalOnly = false,
  ) => {
    if (pasteLocks.current.has(key)) return;
    if(job&&pendingNative)throw Error(t("此任务仍有待确认消息，正在自动核对原请求。"));
    if(!job&&pendingCreation)throw Error(t("此项目仍有待确认创建，正在自动核对原请求。"));
    if (!draft.trim() && !review) return;
    const slash = draft.trim().match(/^\/([a-z]+)(?:\s+(.*))?$/s);
    if (slash && !review) {
      const command = slash[1],
        argument = slash[2] ?? "";
      if (activeProvider === "gemini" && ["fork", "compact", "help", "mcp", "config", "fast"].includes(command))
        throw new Error(t("此 Codex 原生操作不适用于 Antigravity CLI (Gemini)。"));
      if (command === "review") review = true;
      else {
        if (command === "new" || command === "clear") select();
        else if (command === "model") {
          if (argument) setModel(argument);
          else setModelPicker(true);
        } else if (["status", "permissions"].includes(command))
          setInspector(true);
        else if (command === "logout") setManage("accounts");
        else if (["skills", "mcp", "plugins"].includes(command))
          setScreen(command);
        else if (command === "plan") setPlanMode(!planMode);
        else if (command === "fast") {
          const next = parseFastCommand(argument);
          if (!next) throw new Error(t("使用 /fast 开启、/fast off 关闭，或 /fast auto 跟随账户。"));
          await changeSpeed(next);
        }
        else if (command === "subagent") {
          const parsed = parseSubagentCommand(argument);
          if (job) {
            const state = await call("chat.subagents", { id: job.id, argument });
            setMultiAgent(state.enabled); setSubagentPolicy(state.policy || { maxAgents: 10 });
            setSubagentNotice(state.enabled ? `${t("子代理已启用")} · ${state.policy?.maxAgents || 10}` : t("子代理已关闭"));
          } else if (parsed.action !== "status") {
            setMultiAgent(parsed.action === "on");
            if (parsed.action === "on") setSubagentPolicy(parsed.policy);
            setSubagentNotice(parsed.action === "on" ? `${t("子代理已启用")} · ${parsed.policy.maxAgents}` : t("子代理已关闭"));
          } else setSubagentNotice(multiAgent ? `${t("子代理已启用")} · ${subagentPolicy.maxAgents}` : t("子代理已关闭"));
          setWorkspaceTab("agents"); setInspector(true);
        }
        else if (command === "agents") {
          setWorkspaceTab("agents");
          setInspector(true);
        } else if (command === "goal") {
          if (job) {
            setWorkspaceTab("summary");
            setInspector(true);
          } else setGoalMode(true);
          setDrafts((d) => ({ ...d, [key]: argument }));
          return;
        } else if (command === "terminal") setTerminal(true);
        else if (command === "resume" && job)
          await call("job.control", { id: job.id, action: "resume" });
        else if (command === "fork" && activeProvider === "gemini")
          throw new Error(t("Antigravity CLI (Gemini) 不支持 Codex 原生 fork 操作。"));
        else if (command === "fork" && job)
          select(await call("chat.fork", job.id));
        else if (command === "archive" && job)
          await call("chat.update", { id: job.id, archived: true });
        else if (
          ["help", "compact", "skills", "mcp", "config"].includes(command) &&
          job
        ) {
          setOperationMethod(
            (
              {
                help: "model/list",
                compact: "thread/compact/start",
                skills: "skills/list",
                mcp: "mcpServerStatus/list",
                config: "config/read",
              } as Record<string, string>
            )[command],
          );
          setOperations(true);
        } else
          throw new Error(
            t(
              "可用命令：/new /model 模型名 /subagent /status /permissions /review /resume /fork /archive /compact /skills /mcp /config /help。会话操作需先选择已有聊天。",
            ),
          );
        setDrafts((d) => ({ ...d, [key]: "" }));
        return;
      }
    }
    const text = review ? t("审查当前项目中尚未提交的修改") : draft;
    if (activeProvider === "gemini" && geminiReadiness !== "ready")
      throw new Error(geminiReadiness === "account"
        ? t("请先连接并刷新 Google 账户，再核实 Gemini 模型权限。")
        : geminiReadiness === "choose"
          ? t("请先选择一个已核实的 Gemini 模型。")
          : t("Gemini 模型目录尚未核实或已过期，请刷新 Google 账户。"));
    const creatingGoal = !job && goalMode && !review;
    const tokenBudget = goalBudget.trim() ? Number(goalBudget) : null;
    if (creatingGoal) {
      if (text.trim().length > GOAL_OBJECTIVE_MAX_LENGTH)
        throw new Error(t("目标最多支持 4000 个字符"));
      if (
        tokenBudget !== null &&
        (!Number.isSafeInteger(tokenBudget) || tokenBudget <= 0)
      )
        throw new Error(t("请输入正整数预算，留空表示不限制"));
      if (attachments.length)
        throw new Error(t("请先创建持续目标，再在聊天中补充文件或发起审查"));
    }
    if (!job) {
      const navigation=selectionVersion.current;
      if(!creatingGoal&&(!nativeCreations.current||creationFault))throw Error(t("创建恢复尚未就绪，草稿已保留。"));
      let dir = cwd;
      if (!dir) {
        dir = await call("choose.directory");
        if (!dir) return;
        setCwd(dir);
        localStorage.setItem("relay.project", dir);
      }
      await call("project.add", dir);
      refreshDesktop();
      if (environment === "worktree") {
        const created = await call("workspace.worktree", {
          cwd: dir,
          ref: branch,
        });
        dir = created.cwd;
        refreshDesktop();
      }
      const input = {
        title: text.replace(/\s+/g, " ").slice(0, 80),
        prompt: text,
        cwd: dir,
        mode: "cli" as const,
        model,
        effort,
        provider: activeProvider,
        ...(activeProvider === "codex" && (speed === "fast" || speed === "default") ? { serviceTier: speed } : {}),
        bucket: providerBucket(activeProvider, model),
        approvalPolicy: sandbox === "dangerFullAccess" && !planMode ? "never" as const : "on-request" as const,
        sandbox,
        interactive: true as const,
        attachments,
        review,
        planMode,
        multiAgent,
        subagentPolicy,
        deliveryChecks: deliveryDraft,
      };
      if(!creatingGoal){
        const recovery=nativeCreations.current!;
        const result=await recovery.enqueue({installationId:recovery.identity,requestId:crypto.randomUUID(),input},draft,key);
        if(result.state==="accepted"&&selectionVersion.current===navigation&&
            !(draftStateRef.current.drafts[key]||"").length&&!(draftStateRef.current.files[key]||[]).length){
          setSelected(result.jobId);localStorage.setItem("relay.lastChat",result.jobId);
        }
        following.current=true;return;
      }
      const added=await call("chat.goal.create",{...input,tokenBudget,start:!saveGoalOnly}) as Job;
      if (draftSpeed(key) === input.serviceTier) setDraftSpeed(key, "auto");
      setSelected(added.id);
      clearDeliveryDraft(key,deliveryDraft);setDeliveryVersion(value=>value+1);
      localStorage.setItem("relay.lastChat", added.id);
      setGoalMode(false);
    } else {
      if (!running(job) && (sandbox !== job.sandbox || !job.preserveNativePermissions && sandbox === "dangerFullAccess" && !planMode && job.approvalPolicy !== "never"))
        await call("chat.update", { id: job.id, sandbox, approvalPolicy: sandbox === "dangerFullAccess" && !planMode ? "never" : "on-request" });
      const input = {
        id: job.id,
        text,
        attachments,
        action: familyOwner && mode === "send" ? "queue" as const : mode,
        model,
        effort,
        review,
        planMode,
        multiAgent,
        subagentPolicy,
      };
      if(input.action==="steer")await call("chat.send",input);
      else {
        const recovery=nativeFollowups.current;
        if(!recovery||nativeFault)throw Error(t("消息恢复尚未就绪，草稿已保留。"));
        await recovery.enqueue({installationId:recovery.identity,requestId:crypto.randomUUID(),controlRevision:job.controlRevision||0,input:{...input,action:"queue"}},draft);
        following.current=true;return;
      }
    }
    setDrafts((d) => ({ ...d, [key]: remainingDraft(d[key] || "", draft) }));
    setFiles((f) => ({ ...f, [key]: remainingFiles(f[key] || [], attachments) }));
    following.current = true;
  };
  const jobs = useMemo(() => {
    const projectMatches = new Set(
      (desktop.projects ?? [])
        .filter((project) =>
          `${project.name} ${project.cwd}`
            .toLowerCase()
            .includes(search.toLowerCase()),
        )
        .map((project) => project.cwd),
    );
    return (snapshot?.jobs ?? []).filter(
      (j) =>
        !!j.archived === archived &&
        (projectMatches.has(j.projectCwd || j.cwd) ||
          `${j.title} ${j.cwd}`.toLowerCase().includes(search.toLowerCase())),
    );
  }, [snapshot?.jobs, desktop.projects, archived, search]);
  const groups = useMemo(() => {
    const groups = new Map<string, Job[]>();
    for (const project of desktop.projects ?? [])
      if (
        !search ||
        `${project.name} ${project.cwd}`
          .toLowerCase()
          .includes(search.toLowerCase())
      )
        groups.set(project.cwd, []);
    for (const j of [...jobs].sort((a, b) => b.updatedAt - a.updatedAt)) {
      const key = j.projectCwd || j.cwd;
      const group = groups.get(key);
      if (group) group.push(j);
      else groups.set(key, [j]);
    }
    return groups;
  }, [desktop.projects, jobs, search]);
  const visibleGroups = useMemo(() => {
    const entries = [...groups].slice(0, visibleProjects);
    const key = job?.projectCwd || job?.cwd;
    if (key && groups.has(key) && !entries.some(([cwd]) => cwd === key))
      entries.push([key, groups.get(key)!]);
    return entries;
  }, [groups, visibleProjects, job?.cwd, job?.projectCwd]);
  if (manage.startsWith("advanced:"))
    return (
      <div className="legacy-window">
        <div className="desktop-titlebar">
          <span>{t("Supercode · 高级管理")}</span>
        </div>
        <button className="agent-return" onClick={() => setManage("")}>
          {t("← 返回对话")}
        </button>
        {management(manage.slice(9))}
      </div>
    );
  const attentionCount=snapshot?inboxItems(snapshot).filter(i=>i.kind!=="complete"&&!isSnoozed(i,readInbox(localStorage).state,inboxClock)).length:0;
  const ready = providerReady;
  const allItems = [
    ...new Map(
      [...older, ...page.items].map((item) => [item.id, item]),
    ).values(),
  ];
  const nextBefore = older.length ? olderBefore : page.before;
  const account = snapshot?.accounts.find((a) => a.id === job?.accountId);
  const currentCwd = job?.cwd || cwd;
  const accent = desktop.preferences?.accent;
  const windowsAppearance = snapshot?.platform === "win32" ? windowsAppearanceStyle(desktop.preferences, systemDark) : undefined;
  const colorScheme = windowsAppearance?.colorScheme || (desktop.preferences?.theme === "light" ||
    (desktop.preferences?.theme === "system" && !systemDark) ? "light" : "dark");
  const chrome = (
    <div className="desktop-titlebar">
      <div className="relay-wordmark"><RelayMark/>Supercode</div>
      <div className="desktop-history">
        <button
          data-testid="workspace-back"
          title={t(snapshot?.platform === "win32" ? "后退 · Alt+←" : "返回新聊天")}
          aria-label={t(snapshot?.platform === "win32" ? "后退" : "返回新聊天")}
          disabled={snapshot?.platform === "win32" ? !shellNavigation.canBack : previousRoute < 0}
          onClick={() => snapshot?.platform === "win32" ? navigate(-1) : goToLegacyRoute(previousRoute)}
        >
          <ArrowLeft size={17} />
        </button>
        <button
          data-testid="workspace-forward"
          title={t(snapshot?.platform === "win32" ? "前进 · Alt+→" : "回到最近会话")}
          aria-label={t(snapshot?.platform === "win32" ? "前进" : "回到最近会话")}
          disabled={snapshot?.platform === "win32" ? !shellNavigation.canForward : nextRoute < 0}
          onClick={() => {
            if (snapshot?.platform === "win32") { navigate(1); return; }
            goToLegacyRoute(nextRoute);
          }}
        >
          <ArrowRight size={17} />
        </button>
        <button
          title={sidebarHidden || focusMode ? t("展开侧栏") : t("收起侧栏")}
          aria-label={t("切换侧栏")}
          onClick={toggleSidebar}
        >
          {sidebarHidden || focusMode ? (
            <PanelLeftOpen size={17} />
          ) : (
            <PanelLeftClose size={17} />
          )}
        </button>
      </div>
      <div className="desktop-menu">
        <button onClick={() => void call("window.menu", { menu: "file" })}>
          {t("文件")}
        </button>
        <button onClick={() => void call("window.menu", { menu: "edit" })}>
          {t("编辑")}
        </button>
        <button onClick={() => void call("window.menu", { menu: "view" })}>
          {t("视图")}
        </button>
        <button
          onClick={() =>
            void call("link.open", "https://learn.chatgpt.com/docs/app")
          }
        >
          {t("帮助")}
        </button>
      </div>
      <button className="workspace-command-trigger" onClick={() => setPalette(true)} aria-label={t("搜索与快捷操作")}><Search size={14}/><span>{t("搜索与快捷操作")}</span><kbd>{snapshot?.platform === "win32" ? "Ctrl P" : "Ctrl K"}</kbd></button>
      <button className="workspace-focus-toggle" aria-pressed={focusMode} title={t(snapshot?.platform === "win32" ? "专注模式" : "专注模式 · Ctrl+Shift+F")} onClick={() => setFocusMode(v => !v)}><Target size={15}/>{t(focusMode ? "退出专注" : "专注模式")}</button>
    </div>
  );
  return (
    <div
      className={`desktop-shell ${focusMode ? "workspace-focus" : ""} ${sidebarHidden ? "sidebar-hidden" : ""} ${snapshot?.platform === "win32" && screen === "workspace" && !manage ? "mission-workspace" : ""} ${desktop.preferences?.reduceMotion ? "reduce-motion" : ""}`}
      data-theme={desktop.preferences?.theme || "dark"}
      data-color-scheme={colorScheme}
      style={
        {
          ...windowsAppearance?.variables,
          "--chat-size": `${desktop.preferences?.textSize || 15}px`,
          "--code-size": `${desktop.preferences?.codeSize || 12}px`,
          "--desktop-accent": accent || undefined,
          "--on-action": accent ? (colorContrast(accent, "#ffffff") > 4.5 ? "#ffffff" : "#000000") : undefined,
          fontFamily: desktop.preferences?.uiFont || undefined,
          "--code-font":
            desktop.preferences?.codeFont ||
            '"Cascadia Code", Consolas, monospace',
        } as React.CSSProperties
      }
    >
      {snapshot?.platform === "win32" && <button type="button" className="desktop-skip-link" data-testid="windows-skip-link" onClick={() => { const main = document.querySelector<HTMLElement>(".windows-mission-control, .agent-main, .windows-workspace, .task-center, .feature-page"); if (main) { main.tabIndex = -1; main.focus({ preventScroll: true }); } }}>{t("跳到主要内容")}</button>}
      {chrome}
      {snapshot?.platform === "win32" && navigationIssue && <aside className="wm-navigation-note" data-testid="windows-navigation-issue" role="alert"><span>{navigationIssue}</span><button type="button" onClick={() => setCommandOpen(true)}>{t("检查统一导航")}</button><button type="button" aria-label={t("关闭提示")} onClick={() => setNavigationIssue("")}><X size={15}/></button></aside>}
      <CliSetupNotice call={call} />
      <div className="agent-shell">
        <nav className="agent-rail" aria-label={t("主导航")}>
          {snapshot?.platform === "win32" && <button data-testid="windows-home-button" className={screen === "workspace" && !manage ? "active" : ""} title={t("Windows 工作台")} aria-label={t("Windows 工作台")} onClick={() => void shellNavigation.navigateRecorded({ kind: "screen", screen: "work" }).catch(navigationError)}><LayoutDashboard size={20}/><span>{t("工作台")}</span></button>}
          <button
            className={`agent-logo ${!manage && screen === "chat" ? "active" : ""}`}
            title={t("对话")} aria-label={t("对话")}
            onClick={() => select()}
          >
            <MessagesSquare size={20}/><span>{t("对话")}</span>
          </button>
          <button className="inbox-trigger" data-testid="inbox-trigger" aria-label={t("待处理收件箱")} title={t("待处理收件箱")} onClick={()=>setInboxOpen(true)}><Bell size={20}/><span>{t("收件箱")}</span>{attentionCount>0&&<small>{attentionCount}</small>}</button>
          <button
            className={`task-queue-button ${!manage && screen === "tasks" ? "active" : ""}`}
            title={
              activeTaskCount
                ? t("{count} 个任务正在运行", { count: activeTaskCount })
                : t("任务队列")
            }
            aria-label={t("任务队列")}
            onClick={() => openTaskCenter()}
          >
            <ListTodo size={20}/><span>{t("任务")}</span>
            {activeTaskCount > 0 && (
              <span className="task-count" aria-hidden="true">
                {activeTaskCount}
              </span>
            )}
          </button>
          <div className="rail-rule"/>
          <button
            aria-label={t("定时任务")}
            title={t("定时任务")}
            className={!manage && screen === "schedules" ? "active" : ""}
            onClick={() => {
              setManage("");
              setScreen("schedules");
              refreshDesktop();
            }}
          >
            <CalendarClock size={20}/><span>{t("定时")}</span>
          </button>
          <button
            aria-label={t("插件与 Skills")}
            title={t("插件与 Skills")}
            className={!manage && ["plugins", "skills", "mcp"].includes(screen) ? "active" : ""}
            onClick={() => {
              setManage("");
              setScreen("plugins");
            }}
          >
            <Blocks size={20}/><span>{t("插件")}</span>
          </button>
          <div className="agent-rail-spacer" />
          {supportsCodexNativeOperations(activeProvider) && <button
            title={t("导入历史对话")}
            aria-label={t("导入历史对话")}
            onClick={() => setHistory(true)}
          >
            <Download size={20}/><span>{t("导入")}</span>
          </button>}
          <button
            className={manage === "accounts" ? "active" : ""}
            title={t("账户轮换")}
            aria-label={t("账户轮换")}
            onClick={() => setManage("accounts")}
          >
            <Network size={20}/><span>{t("账户")}</span>
          </button>
          <button
            className={manage && manage !== "accounts" ? "active" : ""}
            title={t("设置")}
            aria-label={t("设置")}
            onClick={() => setManage("settings")}
          >
            <Settings size={20}/><span>{t("设置")}</span>
          </button>
          <span
            className={`agent-dot ${ready ? "online" : ""}`}
            title={t("{p0} 个可用账户", { p0: ready })}
          />
        </nav>
        <aside className="agent-sidebar">
          <div className="agent-brand">
            <button
              className="desktop-product"
              title={t("会话操作")} aria-label={t("会话操作")}
              onClick={() => setThreadMenu(!threadMenu)}
            >
              {t("对话")} <ChevronDown size={14}/>
            </button>
            <div>
              <button
                title={t("运行与通知")}
                aria-label={t("运行与通知")}
                onClick={() => setManage("notifications")}
              >
                <Bell size={17} />
              </button>
              <button
                title={t(snapshot?.platform === "win32" ? "搜索会话 · Ctrl+P" : "搜索会话 · Ctrl+K")}
                aria-label={t("搜索全部会话")}
                onClick={() => setPalette(true)}
              >
                <Search size={18} />
              </button>
            </div>
          </div>
          <button className="agent-new" onClick={() => select()}>
            <SquarePen size={17} /> {t("新聊天")}
            <Plus size={14} className="new-chat-plus" />
          </button>
          <label className="relay-search"><Search size={15}/><input
            className="agent-search"
            aria-label={t("搜索会话")}
            placeholder={t("搜索会话或项目…")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          /></label>
          <div className="agent-section-label">
            <span>{archived ? t("归档") : t("项目")}</span>
            <button
              title={t("新建项目会话")}
              onClick={() => {
                action(newProject);
              }}
            >
              <Plus size={17} />
            </button>
          </div>
          <div className="agent-projects">
            {jobs.some((j) => j.pinned) && (
              <section className="pinned-chats">
                <div className="agent-section-label">{t("置顶")}</div>
                {jobs
                  .filter((j) => j.pinned)
                  .map((j) => (
                    <button
                      className={`agent-thread ${j.id === selected ? "selected" : ""}`}
                      key={j.id}
                      onClick={() => select(j)}
                    >
                      <Pin size={13} />
                      <span>{j.title}</span>
                    </button>
                  ))}
              </section>
            )}
            {visibleGroups.map(([dir, all]) => {
              const background = all.filter((j) =>
                ["subagent", "review"].includes(j.historySource?.source || ""),
              );
              const group = all.filter((j) => !background.includes(j));
              return (
                <details
                  key={dir}
                  open
                  className={`agent-project ${dir === (job?.projectCwd || job?.cwd || cwd) ? "current-project" : ""}`}
                >
                  <summary title={dir}>
                    <ChevronRight size={12} className="project-chevron" />
                    <Folder size={16} />
                    <span className="project-name">
                      {desktop.projects?.find((p) => p.cwd === dir)?.name ||
                        basename(dir) ||
                        t("未关联项目")}
                    </span>
                    <small className="project-count">
                      {group.length || ""}
                    </small>
                    <button
                      className="project-new-chat"
                      title={t("在此项目新建聊天")}
                      onClick={(e) => {
                        e.preventDefault();
                        setCwd(dir);
                        select();
                      }}
                    >
                      <Plus size={14} />
                    </button>
                  </summary>
                  {group
                    .slice(0, visibleThreads[dir] || 20)
                    .concat(
                      group.find((j) => j.id === selected) &&
                        !group
                          .slice(0, visibleThreads[dir] || 20)
                          .some((j) => j.id === selected)
                        ? [group.find((j) => j.id === selected)!]
                        : [],
                    )
                    .map((j) => (
                      <button
                        key={j.id}
                        className={`agent-thread ${j.id === selected ? "selected" : ""}`}
                        onClick={() => select(j)}
                        title={j.title}
                      >
                        <span className={running(j) ? "agent-pulse" : ""}>
                          {running(j) ? (
                            <span className="thread-running-dot" />
                          ) : j.pinned ? (
                            <Pin size={12} />
                          ) : null}
                        </span>
                        <span>{j.title}</span>
                        {j.state === "needs_attention" && !j.autoRecovery && (
                          <b>!</b>
                        )}
                      </button>
                    ))}
                  {group.length > (visibleThreads[dir] || 20) && (
                    <button
                      className="sidebar-show-more"
                      onClick={() =>
                        setVisibleThreads((previous) => ({
                          ...previous,
                          [dir]: (previous[dir] || 20) + 20,
                        }))
                      }
                    >
                      {t("显示更多对话（{count}）", {
                        count: group.length - (visibleThreads[dir] || 20),
                      })}
                    </button>
                  )}
                  {!!background.length && (
                    <details
                      className="sidebar-background"
                      open={
                        background.some((j) => j.id === selected) ||
                        !!search ||
                        undefined
                      }
                    >
                      <summary>
                        {t("子代理与后台记录（{count}）", {
                          count: background.length,
                        })}
                      </summary>
                      {background
                        .slice(0, visibleThreads[`${dir}:background`] || 20)
                        .map((j) => (
                          <button
                            key={j.id}
                            className={`agent-thread ${j.id === selected ? "selected" : ""}`}
                            onClick={() => select(j)}
                            title={j.title}
                          >
                            <span />
                            <span>
                              {j.historySource?.source === "review"
                                ? t("后台审核")
                                : j.title}
                            </span>
                          </button>
                        ))}
                      {background.length >
                        (visibleThreads[`${dir}:background`] || 20) && (
                        <button
                          className="sidebar-show-more"
                          onClick={() =>
                            setVisibleThreads((v) => ({
                              ...v,
                              [`${dir}:background`]:
                                (v[`${dir}:background`] || 20) + 20,
                            }))
                          }
                        >
                          {t("显示更多对话（{count}）", {
                            count:
                              background.length -
                              (visibleThreads[`${dir}:background`] || 20),
                          })}
                        </button>
                      )}
                    </details>
                  )}
                </details>
              );
            })}
            {groups.size > visibleProjects && (
              <button
                className="sidebar-show-more"
                onClick={() => setVisibleProjects((count) => count + 30)}
              >
                {t("显示更多项目（{count}）", {
                  count: groups.size - visibleProjects,
                })}
              </button>
            )}
            {!groups.size && (
              <p className="agent-sidebar-empty">
                {search
                  ? t("没有匹配的会话")
                  : t("创建一个聊天，或导入 CLI / Desktop 的历史。")}
              </p>
            )}
          </div>
          {supportsCodexNativeOperations(activeProvider) && <ImportAllControl
            compact
            call={call}
            changed={refreshDesktop}
            browse={() => setHistory(true)}
          />}
          <button
            className="agent-sidebar-link"
            onClick={() => setArchived(!archived)}
          >
            <Archive size={15} />{" "}
            {archived ? t("返回进行中的会话") : t("已归档会话")}
          </button>
          <button
            className="agent-account"
            onClick={() => setManage("accounts")}
          >
            <span className="agent-avatar">
              <Network size={17} />
            </span>
            <span className="account-caption">
              {t("账户与额度")}
              <small>
                <span
                  className={`account-status-dot ${ready ? "online" : ""}`}
                />
                {ready} {t("个账户可用")}
              </small>
            </span>
            <ChevronRight size={14} className="account-chevron" />
          </button>
        </aside>
        {manage && snapshot ? (
          <SettingsPage
            initial={manage}
            onNavigate={setManageValue}
            colorScheme={colorScheme}
            snapshot={snapshot}
            desktop={desktop}
            call={call}
            refresh={refreshDesktop}
            close={() => setManage("")}
            advanced={(tab) => setManage(`advanced:${tab}`)}
          />
        ) : screen === "workspace" && snapshot?.platform === "win32" ? (
          <WindowsMissionWorkspace navigationRequest={shellNavigation.request} onNavigationHandled={shellNavigation.handled} registerNavigationGuard={shellNavigation.registerGuard} onOpenJob={id => shellNavigation.navigateRecorded({ kind: "job", jobId: id })} snapshot={snapshot} desktop={desktop} call={call} open={select} tasks={openTaskCenter} settings={setManage} commands={() => setCommandOpen(true)} addProject={() => action(newProject)} newChat={project => { if (project) setCwd(project); select(); }} approval={approval}/>
        ) : screen === "tasks" && snapshot ? (
          <TaskCenter key={taskFocus.visit} initialFilter={taskFocus.filter} initialProject={taskFocus.project} snapshot={snapshot} call={call} open={select} close={() => setScreen("chat")} approval={approval} manage={setManage}/>
        ) : screen === "plugins" || screen === "skills" || screen === "mcp" ? (
          <ExtensionsPage
            initial={screen}
            cwd={currentCwd}
            call={call}
            close={() => setScreen("chat")}
          />
        ) : screen === "schedules" ? (
          <SchedulesPage
            desktop={desktop}
            cwd={currentCwd}
            call={call}
            refresh={refreshDesktop}
            poll={()=>desktopReads.current?.refresh()}
            close={() => setScreen("chat")}
            select={(id) => {
              const j = snapshot?.jobs.find((j) => j.id === id);
              if (j) select(j);
              else {
                setSelected(id);
                setScreen("chat");
              }
            }}
          />
        ) : (
          <main className="agent-main">
            <header className="agent-header">
              <div className="conversation-heading">
                <div className="conversation-titles">
                  <span className="conversation-project" title={currentCwd}>
                    <Folder size={13} />
                    {desktop.projects?.find(
                      (p) => p.cwd === (job?.projectCwd || currentCwd),
                    )?.name ||
                      basename(currentCwd) ||
                      t("未关联项目")}
                  </span>
                  {job ? (
                    <button
                      className="conversation-name"
                      title={job.title}
                      aria-label={t("重命名会话")}
                      onClick={() => {
                        setTitle(job.title);
                        setRename(true);
                      }}
                    >
                      <strong>{job.title}</strong>
                      <Pencil size={12} />
                    </button>
                  ) : (
                    <strong>{t("新聊天")}</strong>
                  )}
                </div>
                {job && (
                  <small
                    className={`conversation-state ${running(job) ? "working" : ""}`}
                  >
                    {running(job) ? (
                      <LoaderCircle size={11} className="spin" />
                    ) : job.state === "completed" ? (
                      <Check size={11} />
                    ) : null}
                    {t(jobLabel(job))}
                  </small>
                )}
              </div>
              <div>
                {job && (
                  <>
                    {snapshot?.platform === "win32" && <button title={t("标签与个人备注")} aria-label={t("标签与个人备注")} onClick={() => setNotebookOpen(true)}><NotebookPen size={17}/></button>}
                    <select className="task-priority" aria-label={t("任务优先级")} title={t("优先级影响下一次调度，不打断正在运行的任务。")}
                      disabled={pending} value={job.priority || "normal"} onChange={(e) => action(() => call("chat.priority", { id: job.id, priority: e.target.value }))}>
                      <option value="high">{t("优先执行")}</option><option value="normal">{t("普通优先级")}</option><option value="low">{t("空闲时执行")}</option>
                    </select>
                    <button
                      aria-label={t("会话菜单")}
                      title={t("更多操作")}
                      onClick={() => setThreadMenu(!threadMenu)}
                    >
                      <Ellipsis size={19} />
                    </button>
                  </>
                )}
                <button
                  title={t("会话信息")}
                  aria-label={t("会话信息")}
                  aria-pressed={inspector}
                  className={inspector ? "selected" : ""}
                  onClick={() => setInspector(!inspector)}
                >
                  <PanelRight size={18} />
                </button>
                <button
                  title={t("项目文件")}
                  aria-label={t("项目文件")}
                  className={
                    inspector && workspaceTab === "files" ? "selected" : ""
                  }
                  onClick={() => {
                    setWorkspaceTab("files");
                    setPreviewFile("");
                    setInspector(true);
                  }}
                >
                  <FolderOpen size={18} />
                </button>
                <button
                  title={t("Git 更改")}
                  aria-label={t("Git 更改")}
                  className={
                    inspector && workspaceTab === "changes" ? "selected" : ""
                  }
                  onClick={() => {
                    setWorkspaceTab("changes");
                    setPreviewFile("");
                    setInspector(true);
                  }}
                >
                  <GitCompareArrows size={18} />
                </button>
                <button
                  title={t("集成终端 · Ctrl+J")}
                  aria-label={t("集成终端")}
                  className={terminal ? "selected" : ""}
                  onClick={() => setTerminal(!terminal)}
                >
                  <SquareTerminal size={18} />
                </button>
              </div>
            </header>
            {error && (
              <div className="agent-error" role="alert">
                <span>{error}</span>
                <button
                  aria-label={t("关闭错误提示")}
                  onClick={() => setError("")}
                >
                  ×
                </button>
              </div>
            )}
            <div className="agent-body">
              <div className="agent-conversation">
                <div
                  className="agent-scroll"
                  ref={scroll}
                  tabIndex={0}
                  aria-label={t("聊天记录")}
                >
                  <div className="agent-transcript" ref={transcript}>
                    {!job && (
                      <WorkspaceHome snapshot={snapshot} cwd={cwd} projects={desktop.projects || []} open={select}
                        project={value => {setCwd(value);localStorage.setItem("relay.project",value);messageInput.current?.focus();}}
                        choose={() => action(chooseProject)} tasks={() => setScreen("tasks")} attention={() => setInboxOpen(true)}
                        prompt={value => {setDrafts(d => ({...d,[key]: d[key]?.trim() ? `${d[key]}\n\n${value}` : value}));messageInput.current?.focus();}}/>
                    )}
                    {job?.historySource && (
                      <div className="agent-history-note">
                        {t("已从")}{" "}
                        {job.historySource.source === "cli"
                          ? "CLI"
                          : job.historySource.source}{" "}
                        {t("导入独立副本")}
                        {job.historySource.issue && (
                          <p>{job.historySource.issue}</p>
                        )}
                      </div>
                    )}
                    {nextBefore !== undefined && (
                      <button
                        className="agent-load-more"
                        disabled={pending}
                        onClick={() =>
                          action(async () => {
                            const id = selected;
                            const p = (await call("chat.read", {
                              id,
                              before: nextBefore,
                            })) as ChatPage;
                            if (selectedRef.current !== id) return;
                            setOlder((v) => [...p.items, ...v]);
                            setOlderBefore(p.before);
                            following.current = false;
                          })
                        }
                      >
                        {t("加载更早的消息")}
                      </button>
                    )}
                    <ActivityTimeline
                      scope={job?.id || "new"}
                      items={allItems}
                      onSource={() => {
                        void call("chat.source.open", {
                          id: selectedRef.current,
                        }).catch(() => {});
                      }}
                      onOpen={openFile}
                      onAgents={() => {
                        setWorkspaceTab("agents");
                        setInspector(true);
                        setPreviewFile("");
                      }}
                      onChanges={() => {
                        setWorkspaceTab("changes");
                        setInspector(true);
                        setPreviewFile("");
                      }}
                    />
                    {job?.agentOrigin && (
                      <div className="agent-origin-note">
                        <button
                          onClick={() => {
                            const parent = snapshot?.jobs.find(
                              (parent) => parent.id === job.agentOrigin!.jobId,
                            );
                            if (parent) {
                              select(parent);
                              setWorkspaceTab("agents");
                              setInspector(true);
                            }
                          }}
                        >
                          <ArrowLeft size={14} />
                          {t("返回主会话")}
                        </button>
                        <span>{t("保留原会话历史 · 账户与额度")}</span>
                      </div>
                    )}
                    {familyOwner && (
                      <div className="agent-history-note">
                        {t(
                          "同组会话正在运行，这里的消息将在它结束后执行。实时控制可在主会话的代理面板进行。",
                        )}
                      </div>
                    )}
                    {job && !allItems.length && !running(job) && (
                      <p className="agent-muted">
                        {t("暂无消息，发送一条消息开始。")}
                      </p>
                    )}
                    {snapshot?.approvals
                      .filter((a) => a.jobId === selected && a.kind !== "input")
                      .map((a) => (
                        <React.Fragment key={`${a.id}:${a.reviewId||""}`}>
                          {approval(a, (value) =>
                            action(() =>
                              call("approval.respond", {
                                id: a.id,
                                jobId: a.jobId,
                                reviewId:a.reviewId,
                                value,
                              }),
                            ),
                          )}
                        </React.Fragment>
                      ))}
                    {!!chatQuestions.length && (
                      <button
                        className="question-callout"
                        onClick={() => {
                          setWorkspaceTab("questions");
                          setInspector(true);
                          setPreviewFile("");
                        }}
                      >
                        <MessageCircleQuestion size={19} />
                        <span>
                          <strong>{t("Codex 有问题需要你回答")}</strong>
                          <small>
                            {t(
                              "在问题面板选择选项或填写回答，提交后继续执行。",
                            )}
                          </small>
                        </span>
                        <ChevronRight size={17} />
                      </button>
                    )}
                    {job&&<DeliverySummary job={job} open={()=>setDeliveryOpen(true)}/>}
                    {job?.autoRecovery && (
                      <RecoveryNotice
                        job={job}
                        pending={pending}
                        onPause={() =>
                          action(() =>
                            call("job.control", {
                              id: job.id,
                              action: "pause",
                            }),
                          )
                        }
                      />
                    )}
                    {job && <RecoveryHistory job={job} />}
                    {job?.lastError && !job.autoRecovery && (
                      <div className="agent-history-note">{job.lastError}</div>
                    )}
                    <DraftHistory key={`draft-history:${key}`} scope={key} text={draft} files={attachments} disabled={pending || !!pendingCreation || !!pendingNative || !!pasting[key]} restore={(text,files)=>{setDrafts(d=>({...d,[key]:text}));setFiles(d=>({...d,[key]:files}));requestAnimationFrame(()=>messageInput.current?.focus());}}/>
                    {job && <MessageQueue key={job.id} job={job} pending={pending} onChange={(args) => call("chat.queue", args)} />}
                  </div>
                </div>
                <div className="agent-composer-wrap">
                  {job && running(job) && (
                    <WorkProgress key={job.id} job={job} items={allItems}
                      approvals={snapshot?.approvals || []} fallback={t(jobLabel(job))} />
                  )}
                  {!job&&creationFault&&<p role="alert" className="agent-history-note">{t("创建恢复尚未就绪，草稿已保留。")} {creationFault}</p>}
                  {pendingCreation&&<div role="status" className="agent-history-note native-creation-pending">
                    <p>{t("正在自动确认新聊天，重载后仍会继续，请勿重复创建。")}</p>
                    {nativeCreations.current?.errors.get(pendingCreation.request.requestId)&&<p>{errorText(nativeCreations.current.errors.get(pendingCreation.request.requestId))}</p>}
                    <button disabled={pending} onClick={()=>void nativeCreations.current?.cancel(pendingCreation).catch(error=>setCreationFault(errorText(error)))}>{t("停止确认并保留草稿")}</button>
                  </div>}
                  {!job&&!pendingCreation&&creationMessage&&<div role="status" className="agent-history-note native-creation-result">
                    <p>{t(creationMessage.text)}</p>
                    {creationMessage.jobId&&<button onClick={()=>{setSelected(creationMessage.jobId);localStorage.setItem("relay.lastChat",creationMessage.jobId!);}}>{t("打开已创建聊天")}</button>}
                  </div>}
                  {creationEntries.length>0&&!pendingCreation&&<details className="agent-history-note native-creation-pending">
                    <summary>{t("后台待确认创建")} · {creationEntries.length}</summary>
                    <div className="native-followup-list">{creationEntries.map(record=><div key={record.request.requestId}>
                      <p>{record.request.input.title}</p>
                      {nativeCreations.current?.errors.get(record.request.requestId)&&<p>{errorText(nativeCreations.current.errors.get(record.request.requestId))}</p>}
                      <button onClick={()=>void nativeCreations.current?.cancel(record).catch(error=>setCreationFault(errorText(error)))}>{t("停止确认并保留草稿")}</button>
                    </div>)}</div>
                  </details>}
                  {nativeFault&&<p role="alert" className="agent-history-note">{t("消息恢复尚未就绪，草稿已保留。")} {nativeFault}</p>}
                  {pendingNative&&<div role="status" className="agent-history-note native-followup-pending">
                    <p>{t("正在自动核对原消息，切换任务或重载后仍会继续。")}</p>
                    {nativeFollowups.current?.errors.get(pendingNative.request.requestId)&&<p>{errorText(nativeFollowups.current.errors.get(pendingNative.request.requestId))}</p>}
                    <button disabled={pending} onClick={()=>void nativeFollowups.current?.cancel(pendingNative).catch(error=>setNativeMessages(values=>({...values,[pendingNative.request.input.id]:errorText(error)})))}>{t("停止确认并保留草稿")}</button>
                  </div>}
                  {!pendingNative&&job&&nativeMessages[job.id]&&<p role="status" className="agent-history-note">{t(nativeMessages[job.id])}</p>}
                  {nativeEntries.length>0&&!pendingNative&&<details className="agent-history-note native-followup-pending">
                    <summary>{t("后台待确认消息")} · {nativeEntries.length}</summary>
                    <div className="native-followup-list">{nativeEntries.map(record=><div key={record.request.requestId}>
                      <p>{snapshot?.jobs.find(job=>job.id===record.request.input.id)?.title||record.request.input.id.slice(0,8)}</p>
                      {nativeFollowups.current?.errors.get(record.request.requestId)&&<p>{errorText(nativeFollowups.current.errors.get(record.request.requestId))}</p>}
                      <button onClick={()=>void nativeFollowups.current?.cancel(record).catch(error=>setNativeMessages(values=>({...values,[record.request.input.id]:errorText(error)})))}>{t("停止确认并保留草稿")}</button>
                    </div>)}</div>
                  </details>}
                  {draftSaveFailed && <p role="alert" className="agent-history-note">{t("草稿暂未保存，请复制重要内容后再关闭窗口。")}</p>}
                  {job?.state === "waiting" && job.waitingFor === "model" && (
                    <div className="model-wait-note" role="status">
                      <span>
                        {t(
                          "暂时没有匹配的模型账户。会自动复查，切换模型可继续原任务。",
                        )}
                      </span>
                      <button
                        disabled={pending}
                        onClick={() =>
                          action(async () => {
                            await call("chat.model", {
                              id: job.id,
                              model: job.model,
                              effort: job.effort,
                            });
                          })
                        }
                      >
                        {t("检查模型目录")}
                      </button>
                    </div>
                  )}
                  <button
                    className="chat-follow-latest"
                    aria-label={t("回到最新消息")}
                    title={t("回到最新消息")}
                    data-visible={awayFromLatest}
                    inert={!awayFromLatest}
                    aria-hidden={!awayFromLatest}
                    onClick={() => scrollControl.current?.latest()}
                  >
                    <ArrowDown size={17} />
                  </button>
                  <div
                    className={`composer-controls ${pasting[key] ? "is-pasting" : ""}`}
                    onDragOver={(event) => {
                      if (
                        Array.from(event.dataTransfer.types).includes(
                          "Files",
                        ) &&
                        !job?.archived &&
                        !job?.historySource?.issue
                      ) {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "copy";
                      }
                    }}
                    onDrop={(event) => {
                      if (!event.dataTransfer.files.length) return;
                      event.preventDefault();
                      if (job?.archived || job?.historySource?.issue) return;
                      const dropped = Array.from(event.dataTransfer.files);
                      addPastedFiles(key, () => importPastedFiles(dropped));
                      messageInput.current?.focus();
                    }}
                  >
                    {draft.startsWith("/") && !draft.includes(" ") && (
                      <div
                        className="slash-commands"
                        role="listbox"
                        aria-label={t("斜杠命令")}
                      >
                        {[
                          ["/new", t("新建聊天")],
                          ["/model", t("选择模型和思考强度")],
                          ["/fast", t("使用 /fast 开启、/fast off 关闭，或 /fast auto 跟随账户。")],
                          ["/plan", t("切换规划模式")],
                          ["/goal", t("持续目标")],
                          ["/agents", t("查看子代理")],
                          ["/subagent", t("启用子代理")],
                          ["/review", t("审查代码")],
                          ["/skills", t("浏览技能")],
                          ["/plugins", t("浏览插件")],
                          ["/mcp", t("MCP 服务器")],
                          ["/terminal", t("打开终端")],
                          ["/compact", t("压缩上下文")],
                          ["/fork", t("创建会话分支")],
                        ]
                          .filter(([command]) => supportsCodexNativeOperations(activeProvider) || !["/fork", "/compact", "/fast"].includes(command))
                          .filter(([command]) => command.startsWith(draft))
                          .map(([command, description]) => (
                            <button
                              key={command}
                              role="option"
                              aria-selected={false}
                              onClick={() => {
                                setDrafts((d) => ({ ...d, [key]: command }));
                              }}
                            >
                              <Command size={14} />
                              <strong>{command}</strong>
                              <span>{description}</span>
                            </button>
                          ))}
                      </div>
                    )}
                    {!!attachments.length && (
                      <div className="agent-attachments">
                        {attachments.map((a, i) => (
                          <div
                            className="draft-attachment"
                            key={a.path}
                            title={a.path}
                          >
                            {a.type === "localImage" ? (
                              <ImageThumbnail
                                compact
                                image={{
                                  id: a.path,
                                  path: a.path,
                                  name: a.name,
                                  origin: "input",
                                }}
                                context={{ id: job?.id, cwd: currentCwd }}
                              />
                            ) : (
                              <FileCode2 size={18} />
                            )}
                            <span>{a.name}</span>
                            <button
                              className="draft-attachment-remove"
                              title={a.path}
                              aria-label={t("移除附件 {p0}", { p0: a.name })}
                              onClick={() =>
                                setFiles((f) => ({
                                  ...f,
                                  [key]: attachments.filter((_, n) => n !== i),
                                }))
                              }
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {!!pasting[key] && (
                      <div className="attachment-progress" role="status">
                        <LoaderCircle size={14} className="spin" />
                        {t("正在添加附件…")}
                      </div>
                    )}
                    <MotionRegion open={!job && goalMode} axis="vertical">
                      <div className="composer-goal-mode">
                        <div>
                          <Target size={15} />
                          <strong>{t("持续目标")}</strong>
                          <span>{t("完成目标前持续推进")}</span>
                          <button
                            aria-label={t("退出持续目标模式")}
                            disabled={pending}
                            onClick={() => setGoalMode(false)}
                          >
                            <X size={14} />
                          </button>
                        </div>
                        <label>
                          {t("目标 Token 预算")}
                          <input
                            aria-label={t("目标 Token 预算")}
                            inputMode="numeric"
                            placeholder={t("不限制")}
                            value={goalBudget}
                            disabled={pending}
                            onChange={(e) => setGoalBudget(e.target.value)}
                          />
                        </label>
                        <p>
                          {t("预算在轮次结束时核算，当前轮次可能超过设定值。")}
                        </p>
                      </div>
                    </MotionRegion>
                    {subagentNotice && <p role="status" className="composer-subagent-status">{subagentNotice}</p>}
                    <div className="agent-composer">
                      <button className="template-trigger" title={t("任务模板")} aria-label={t("任务模板")} onClick={() => setTemplatesOpen(true)}><BookOpen size={18} /></button>
                      <div className="composer-attach-control">
                        <button
                          title={t("添加附件")}
                          aria-label={t("添加附件")}
                          onClick={() => setComposerMenu(!composerMenu)}
                        >
                          <Plus size={21} />
                        </button>
                        {composerMenu && (
                          <>
                            <button
                              className="popover-scrim"
                              aria-label={t("关闭添加菜单")}
                              onClick={() => setComposerMenu(false)}
                            />
                            <div
                              className="composer-add-menu"
                              role="menu"
                              aria-label={t("添加到聊天")}
                            >
                              <button
                                role="menuitem"
                                onClick={() => {
                                  setComposerMenu(false);
                                  action(async () => {
                                    const added =
                                      await call("chat.attachments");
                                    setFiles((f) => ({
                                      ...f,
                                      [key]: [...attachments, ...added].slice(
                                        0,
                                        20,
                                      ),
                                    }));
                                  });
                                }}
                              >
                                <Paperclip size={17} />
                                <span>{t("文件和图片")}</span>
                              </button>
                              <button
                                role="menuitem"
                                onClick={() => {
                                  setPlanMode(!planMode);
                                  setComposerMenu(false);
                                }}
                              >
                                <ListTodo size={17} />
                                <span>{t("规划模式")}</span>
                                {planMode && <Check size={15} />}
                              </button>
                              <button
                                role="menuitem"
                                onClick={() => {
                                  setComposerMenu(false);
                                  action(async () => {
                                    if (!job) { setMultiAgent(!multiAgent); return; }
                                    const argument = multiAgent ? "off" : `on --max ${subagentPolicy.maxAgents}${subagentPolicy.model ? ` --model ${subagentPolicy.model}` : ""}${subagentPolicy.effort ? ` --effort ${subagentPolicy.effort}` : ""}`;
                                    const state = await call("chat.subagents", { id: job.id, argument });
                                    setMultiAgent(state.enabled);
                                    setSubagentPolicy(state.policy || { maxAgents: 10 });
                                  });
                                }}
                              >
                                <Network size={17} />
                                <span>{t("启用子代理")}</span>
                                {multiAgent && <Check size={15} />}
                              </button>
                              <button role="menuitem" onClick={()=>{setDeliveryOpen(true);setComposerMenu(false);}}><ListTodo size={17}/><span>{t("交付验收")}</span>{(job?.delivery?.checks.length||deliveryDraft.length)>0&&<Check size={15}/>}</button>
                              {!job && (
                                <button
                                  role="menuitem"
                                  onClick={() => {
                                    setGoalMode(!goalMode);
                                    setComposerMenu(false);
                                    messageInput.current?.focus();
                                  }}
                                >
                                  <Target size={17} />
                                  <span>{t("持续目标")}</span>
                                  {goalMode && <Check size={15} />}
                                </button>
                              )}
                              <hr />
                              <button
                                role="menuitem"
                                onClick={() => {
                                  setScreen("skills");
                                  setComposerMenu(false);
                                }}
                              >
                                <Sparkles size={17} />
                                <span>Skills</span>
                                <ChevronRight size={14} />
                              </button>
                              <button
                                role="menuitem"
                                onClick={() => {
                                  setScreen("plugins");
                                  setComposerMenu(false);
                                }}
                              >
                                <Blocks size={17} />
                                <span>{t("插件")}</span>
                                <ChevronRight size={14} />
                              </button>
                              <button
                                role="menuitem"
                                onClick={() => {
                                  setScreen("mcp");
                                  setComposerMenu(false);
                                }}
                              >
                                <Network size={17} />
                                <span>{t("MCP 服务器")}</span>
                                <ChevronRight size={14} />
                              </button>
                              {job && (
                                <>
                                  <hr />
                                  <button
                                    role="menuitem"
                                    disabled={running(job)}
                                    onClick={() => {
                                      setComposerMenu(false);
                                      action(() => send("send", true));
                                    }}
                                  >
                                    <GitCompareArrows size={17} />
                                    <span>{t("审查代码")}</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                      <textarea
                        ref={messageInput}
                        rows={1}
                        aria-label={t("消息")}
                        placeholder={
                          job?.archived
                            ? t("取消归档后继续对话")
                            : job
                              ? t("继续提问，或补充任务要求…")
                              : goalMode
                                ? t("描述期望的最终结果和验收标准…")
                                : t("描述你想完成的任务…")
                        }
                        value={draft}
                        disabled={
                          !!job?.archived || !!job?.historySource?.issue
                        }
                        onChange={(e) =>
                          setDrafts((d) => ({ ...d, [key]: e.target.value }))
                        }
                        onPaste={(event) => {
                          const pasted = Array.from(event.clipboardData.files);
                          if (pasted.length) {
                            event.preventDefault();
                            addPastedFiles(key, () =>
                              importPastedFiles(pasted),
                            );
                          } else if (
                            !event.clipboardData.getData("text/plain")
                          ) {
                            // Explorer file lists can omit browser File objects.
                            addPastedFiles(key, () =>
                              call("chat.attachments.clipboard"),
                            );
                          }
                        }}
                        onKeyDown={(e) => {
                          if (
                            e.key === "Enter" &&
                            !e.shiftKey &&
                            (desktop.preferences?.enterSends !== false ||
                              e.ctrlKey ||
                              e.metaKey) &&
                            !e.nativeEvent.isComposing
                            && !e.repeat && e.keyCode !== 229
                          ) {
                            e.preventDefault();
                            action(() =>
                              send(
                                running(job)
                                  ? desktop.preferences?.followUp === "steer" &&
                                    job?.state === "running"
                                    ? "steer"
                                    : "queue"
                                  : "send",
                              ),
                            );
                          }
                        }}
                      />
                      <div className="composer-send-controls">
                        {running(job) && (
                          <button
                            className="agent-stop"
                            title={t("停止本轮")}
                            aria-label={t("停止本轮")}
                            disabled={pending}
                            onClick={() =>
                              action(() =>
                                call("job.control", {
                                  id: job!.id,
                                  action: "pause",
                                }),
                              )
                            }
                          >
                            <Square size={13} fill="currentColor" />
                          </button>
                        )}
                        <button
                          className="agent-send"
                          title={
                            familyOwner
                              ? t("排队发送")
                              : running(job)
                                ? desktop.preferences?.followUp === "steer" &&
                                  job?.state === "running"
                                  ? t("立即补充到当前轮次 ↗")
                                  : t("排队发送")
                                : !job && goalMode
                                  ? t("保存并开始")
                                  : t("发送")
                          }
                          aria-label={
                            familyOwner
                              ? t("排队发送")
                              : running(job)
                                ? desktop.preferences?.followUp === "steer" &&
                                  job?.state === "running"
                                  ? t("立即补充到当前轮次 ↗")
                                  : t("排队发送")
                                : !job && goalMode
                                  ? t("保存并开始")
                                  : t("发送")
                          }
                          disabled={
                            pending ||
                            providerModelBlocked ||
                            !!pendingNative || !!pendingCreation || (!!job&&(!nativeReady||!!nativeFault)) ||
                            (!job&&!goalMode&&(!creationReady||!!creationFault)) ||
                            !!pasting[key] ||
                            !draft.trim() ||
                            !!job?.archived ||
                            !!job?.historySource?.issue
                          }
                          onClick={() =>
                            action(() =>
                              send(
                                running(job)
                                  ? desktop.preferences?.followUp === "steer" &&
                                    job?.state === "running"
                                    ? "steer"
                                    : "queue"
                                  : "send",
                              ),
                            )
                          }
                        >
                          {pending ? (
                            <LoaderCircle size={17} className="spin" />
                          ) : (
                            <ArrowUp size={20} />
                          )}
                        </button>
                      </div>
                    </div>
                    {activeProvider === "gemini" && providerModelBlocked && <div className="gemini-send-guidance" role="status">
                      <p>{geminiReadiness === "account" ? t("请先连接并刷新 Google 账户，再核实 Gemini 模型权限。") : geminiReadiness === "choose" ? t("尚未选择 Gemini 模型；请选择模型，或刷新 Google 账户核实目录。") : t("Gemini 模型目录未核实，请刷新 Google 账户。")}</p>
                      {providerAccount ? <button type="button" disabled={pending} onClick={() => action(async () => { await call("account.refresh", providerAccount.id); setSnapshot(await window.relay.snapshot()); })}>{t("刷新 Google 账户")}</button> : <button type="button" onClick={() => setManage("accounts")}>{t("管理 Google 账户")}</button>}
                    </div>}
                    <div className="agent-composer-toolbar">
                      <div>
                        <div className="composer-environment">
                          <Folder size={13} />
                          <select
                            aria-label={t("工作环境")}
                            value={job ? "local" : environment}
                            disabled={!!job}
                            onChange={(e) => {
                              setEnvironment(e.target.value);
                              if (currentCwd)
                                void call("workspace.branches", {
                                  cwd: currentCwd,
                                })
                                  .then(setBranchList)
                                  .catch(() => {});
                            }}
                          >
                            <option value="local">{t("本地")}</option>
                            <option value="worktree">Worktree</option>
                          </select>
                          <span className="caption-divider" />
                          <GitBranch size={13} />
                          {!job && environment === "worktree" ? (
                            <select
                              aria-label={t("Worktree 起始分支")}
                              value={branch}
                              onChange={(e) => setBranch(e.target.value)}
                            >
                              <option value="HEAD">{t("当前分支")}</option>
                              {branchList.map((value) => (
                                <option value={value} key={value}>
                                  {value}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <button
                              title={currentCwd}
                              onClick={() => action(chooseProject)}
                            >
                              {currentCwd
                                ? basename(currentCwd)
                                : t("选择项目")}
                              <ChevronDown size={11} />
                            </button>
                          )}
                        </div>
                        <PermissionPicker
                          value={
                            job?.preserveNativePermissions &&
                            sandbox === job.sandbox
                              ? "native"
                              : sandbox
                          }
                          native={!!job?.preserveNativePermissions}
                          disabled={running(job) || !!familyOwner}
                          onChange={(value) => {
                            setSandbox(value);
                            if (job?.preserveNativePermissions)
                              action(() =>
                                call("chat.update", {
                                  id: job.id,
                                  sandbox: value,
                                }),
                              );
                          }}
                        />
                        {planMode && (
                          <button
                            className="composer-mode-badge"
                            title={t("退出规划模式")}
                            onClick={() => setPlanMode(false)}
                          >
                            <ListTodo size={13} />
                            {t("规划")}
                            <X size={11} />
                          </button>
                        )}
                        {!job && goalMode && (
                          <button
                            className="composer-goal-save"
                            disabled={
                              pending || !!pasting[key] || !draft.trim()
                            }
                            onClick={() =>
                              action(() => send("send", false, true))
                            }
                          >
                            {t("仅保存目标")}
                          </button>
                        )}
                      </div>
                      <div>
                        {activeProvider === "codex" && (!job || job.mode === "cli") && (
                          <label className="chat-speed" data-speed={speed}
                            title={t("使用 /fast 开启、/fast off 关闭，或 /fast auto 跟随账户。")}>
                            <Zap size={13} aria-hidden="true" />
                            <span>{speed === "auto" ? t("跟随账户") : speed === "fast" ? "Fast" : customSpeed ? speed : t("普通速度")}</span>
                            <ChevronDown size={11} aria-hidden="true" />
                            <select aria-label={t("本对话速度")} value={speed}
                              disabled={pending || !!pendingCreation || !!pendingNative}
                              onChange={event => {
                                const next = event.target.value as ChatSpeed;
                                action(() => changeSpeed(next));
                              }}>
                              {customSpeed && <option value={speed} disabled>{speed}</option>}
                              <option value="auto">{t("跟随账户")}</option>
                              <option value="fast">Fast</option>
                              <option value="default">{t("普通速度")}</option>
                            </select>
                          </label>
                        )}
                        <ModelPicker
                          model={model}
                          effort={effort}
                          provider={activeProvider}
                          existingConversation={!!job}
                          onProviderChange={!job ? changeComposerProvider : undefined}
                          onSwitchProvider={job ? switchConversationProvider : undefined}
                          providerAccountIds={providerAccountIds}
                          accountId={providerAccountIds[activeProvider]}
                          open={modelPicker}
                          setOpen={setModelPicker}
                          onChange={(m, e) => {
                            if (
                              job?.state === "waiting" &&
                              job.waitingFor === "model" &&
                              pending
                            )
                              return;
                            modelDirty.current = true;
                            setModel(m);
                            setEffort(e);
                            if (
                              job?.state === "waiting" &&
                              job.waitingFor === "model"
                            )
                              action(async () => {
                                await call("chat.model", {
                                  id: job.id,
                                  model: m,
                                  effort: e,
                                });
                              });
                          }}
                        />
                        <div className="agent-composer-caption">
                          {running(job) && draft.trim() ? (
                            <button
                              disabled={pending || job?.state !== "running"}
                              onClick={() => action(() => send("steer"))}
                            >
                              {t("立即补充到当前轮次 ↗")}
                            </button>
                          ) : (
                            <span className="composer-keyboard-hint">
                              {desktop.preferences?.enterSends === false
                                ? t("Ctrl + Enter 发送")
                                : t("Enter 发送 · Shift + Enter 换行")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <MotionRegion
                open={inspector}
                axis="horizontal"
                preview={!!previewFile}
              >
                {workspaceTab === "agents" && job?.agents?.some((agent) => agent.status !== "shutdown") ? <div className="gemini-subagent-providers" aria-label={t("子代理供应商")}>
                  {job.agents.filter((agent) => agent.status !== "shutdown").map((agent) => <span key={agent.threadId}><strong>{agent.name}</strong><small>{providerLabel(agent.provider || providerOf(job))}</small></span>)}
                </div> : null}
                <Workbench
                  tab={workspaceTab}
                  setTab={setWorkspaceTab}
                  cwd={currentCwd}
                  job={job}
                  items={allItems}
                  call={call}
                  close={() => setInspector(false)}
                  file={previewFile}
                  setFile={setPreviewFile}
                  setDraft={(text) => {
                    setDrafts((d) => ({
                      ...d,
                      [key]: d[key]?.trim() ? `${d[key]}\n\n${text}` : text,
                    }));
                    messageInput.current?.focus();
                  }}
                  draftAttachments={attachments}
                  questions={chatQuestions}
                  onOpenConversation={(child) => {
                    select(child);
                    setInspector(false);
                  }}
                  addSources={() => {
                    const target = key;
                    addPastedFiles(target, () => call("chat.attachments"));
                    messageInput.current?.focus();
                  }}
                />
              </MotionRegion>
            </div>
            <MotionRegion open={terminal} axis="vertical">
              <TerminalPane
                cwd={currentCwd}
                call={call}
                close={() => setTerminal(false)}
              />
            </MotionRegion>
          </main>
        )}
        {threadMenu && (
          <>
            <button
              className="popover-scrim"
              aria-label={t("关闭会话菜单")}
              onClick={() => setThreadMenu(false)}
            />
            <div className="thread-menu" role="menu" aria-label={t("会话操作")}>
              {job ? (
                <>
                  <div className="thread-menu-info">
                    <strong>{job.title}</strong>
                    <small>
                      {t(jobLabel(job))} · {account?.label || t("账户与额度")}
                    </small>
                  </div>
                  <button
                    role="menuitem"
                    disabled={running(job)}
                    onClick={() => {
                      action(() =>
                        call("chat.update", {
                          id: job.id,
                          pinned: !job.pinned,
                        }),
                      );
                      setThreadMenu(false);
                    }}
                  >
                    <Pin size={15} />
                    {job.pinned ? t("取消置顶") : t("置顶会话")}
                  </button>
                  {supportsCodexNativeOperations(activeProvider) && <button
                    role="menuitem"
                    disabled={pending || running(job)}
                    onClick={() => {
                      action(async () =>
                        select(await call("chat.fork", job.id)),
                      );
                      setThreadMenu(false);
                    }}
                  >
                    <GitBranch size={15} />
                    {t("创建会话分支")}
                  </button>}
                  {supportsCodexNativeOperations(activeProvider) && <button
                    role="menuitem"
                    disabled={
                      pending ||
                      running(job) ||
                      !job.threadId ||
                      !!job.historySource?.issue
                    }
                    onClick={() => {
                      setTurnHistory(true);
                      setThreadMenu(false);
                    }}
                  >
                    <Pencil size={15} />
                    {t("会话历史与编辑")}
                  </button>}
                  <button role="menuitem" className="task-report-trigger" onClick={() => { setReportOpen(true); setThreadMenu(false); }}><CircleHelp size={15} />{t("会话诊断报告")}</button>
                  <button role="menuitem" className="delivery-trigger" onClick={()=>{setDeliveryOpen(true);setThreadMenu(false);}}><ListTodo size={15}/>{t("交付验收")}</button>
                  <button role="menuitem" onClick={() => { setContentSearch(true); setThreadMenu(false); }}><Search size={15} />{t("搜索会话内容")}</button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      action(() => call("chat.export", job.id));
                      setThreadMenu(false);
                    }}
                  >
                    <Download size={15} />
                    {t("导出 Markdown")}
                  </button>
                  <button
                    role="menuitem"
                    disabled={running(job)}
                    onClick={() => {
                      action(() =>
                        call("chat.update", {
                          id: job.id,
                          archived: !job.archived,
                        }),
                      );
                      setThreadMenu(false);
                    }}
                  >
                    <Archive size={15} />
                    {job.archived ? t("取消归档") : t("归档会话")}
                  </button>
                  {!job.autoRecovery &&
                    ["paused", "needs_attention"].includes(job.state) && (
                      <button
                        role="menuitem"
                        onClick={() => {
                          action(() =>
                            call("job.control", {
                              id: job.id,
                              action: "resume",
                            }),
                          );
                          setThreadMenu(false);
                        }}
                      >
                        <Undo2 size={15} />
                        {t("继续未完成任务")}
                      </button>
                    )}
                  <hr />
                  <button
                    role="menuitem"
                    onClick={() => {
                      action(() => call("job.directory", job.id));
                      setThreadMenu(false);
                    }}
                  >
                    <FolderOpen size={15} />
                    {t("打开项目目录")}
                  </button>
                  {supportsCodexNativeOperations(activeProvider) && <button
                    role="menuitem"
                    disabled={running(job)}
                    onClick={() => {
                      setOperations(true);
                      setThreadMenu(false);
                    }}
                  >
                    <SlidersHorizontal size={15} />
                    {t("高级 CLI 操作")}
                  </button>}
                  <small className="thread-menu-id">
                    {job.threadId || t("等待创建会话")}
                  </small>
                </>
              ) : (
                <>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setScreen("plugins");
                      setThreadMenu(false);
                    }}
                  >
                    <Blocks size={15} />
                    {t("插件与 Skills")}
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setScreen("schedules");
                      setThreadMenu(false);
                    }}
                  >
                    <CalendarClock size={15} />
                    {t("定时任务")}
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setManage("settings");
                      setThreadMenu(false);
                    }}
                  >
                    <Settings size={15} />
                    {t("设置")}
                  </button>
                </>
              )}
            </div>
          </>
        )}
        {inboxOpen && snapshot && <AttentionInbox snapshot={snapshot} close={()=>setInboxOpen(false)} open={(target,questions)=>{select(target);setArchived(!!target.archived);if(questions){setFocusMode(false);setWorkspaceTab("questions");setInspector(true);}setInboxOpen(false);}}/>}
                {notebookOpen && job && snapshot?.platform === "win32" && <WindowsTaskNotebook key={job.id} job={job} close={() => setNotebookOpen(false)}/>}
        {snapshot?.platform === "win32" && <WindowsWorkNavigator snapshot={snapshot} call={call} open={commandOpen} onClose={() => { setCommandOpen(false); void shellNavigation.history.load(); }} onNavigate={shellNavigation.navigate} onHistoryIssue={setNavigationIssue}/>}
        {palette && snapshot?.platform === "win32" ? <WindowsCommandPalette chatsOnly jobs={snapshot.jobs} projects={[]} actions={[]} close={() => setPalette(false)} newChat={() => { select(); setPalette(false); }} choose={entry => { const target = snapshot.jobs.find(item => item.id === entry.target); if (target) { select(target); setArchived(!!target.archived); } setPalette(false); }}/> : palette && (
          
          <CommandPalette jobs={snapshot?.jobs || []} close={() => setPalette(false)}
            choose={j => {select(j);setManage("");setArchived(!!j.archived);}}
            commands={[
              {id:"new",label:t("新聊天"),hint:"Ctrl Shift O",run:()=>{select();setManage("");}},
              {id:"inbox",label:t("待处理收件箱"),run:()=>setInboxOpen(true)},
              {id:"tasks",label:t("打开任务工作台"),run:()=>{setManage("");setScreen("tasks");}},
              {id:"project",label:t("选择项目目录"),run:()=>action(chooseProject)},
              {id:"focus",label:t(focusMode ? "退出专注" : "专注模式"),hint:"Ctrl Shift F",run:()=>setFocusMode(v=>!v)},
              {id:"settings",label:t("设置"),hint:"Ctrl ,",run:()=>setManage("settings")},
              {id:"schedules",label:t("定时任务"),run:()=>{setManage("");setScreen("schedules");refreshDesktop();}},
              {id:"extensions",label:t("插件与 Skills"),run:()=>{setManage("");setScreen("plugins");}},
              {id:"terminal",label:t("集成终端"),hint:"Ctrl J",run:()=>{setManage("");setScreen("chat");setTerminal(v=>!v);}},
            ]}/>

        )}
        <ModalPresence>
          {history && supportsCodexNativeOperations(activeProvider) && (
            <HistoryDialog
              call={call}
              close={() => setHistory(false)}
              imported={(id) => {
                setSelected(id);
                setArchived(false);
              }}
            />
          )}
        </ModalPresence>
        <ModalPresence
          onExitComplete={() => {
            if (focusAfterHistory.current) {
              focusAfterHistory.current = false;
              messageInput.current?.focus({ preventScroll: true });
            }
          }}
        >
          {turnHistory && job && supportsCodexNativeOperations(providerOf(job)) && (
            <TurnHistory
              job={job}
              call={call}
              close={() => setTurnHistory(false)}
              created={async (created, text) => {
                setSnapshot(await window.relay.snapshot());
                select(created);
                if (text !== undefined)
                  setDrafts((values) => ({ ...values, [created.id]: text }));
                focusAfterHistory.current = true;
              }}
            />
          )}
        </ModalPresence>
        <ModalPresence>
          {operations && job && supportsCodexNativeOperations(providerOf(job)) && (
            <Operations
              job={job}
              initialMethod={operationMethod}
              call={call}
              close={() => setOperations(false)}
            />
          )}
        </ModalPresence>
        <ModalPresence>{reportOpen && job && <TaskReport id={job.id} call={call} close={() => setReportOpen(false)} />}</ModalPresence>
        <ModalPresence>{deliveryOpen&&<DeliveryDialog key={key} job={job} initial={deliveryDraft} call={call} close={()=>setDeliveryOpen(false)} saveDraft={checks=>{writeDeliveryDraft(key,checks);setDeliveryVersion(value=>value+1);}} repair={text=>{setDrafts(old=>({...old,[key]:[old[key],text].filter(Boolean).join("\n\n")}));setTimeout(()=>messageInput.current?.focus(),250);}}/>}</ModalPresence>
        <ModalPresence>{templatesOpen && <TaskTemplates cwd={currentCwd} draft={draft} preferences={{ model, effort, planMode, multiAgent, deliveryChecks:job?.delivery?.checks||deliveryDraft }} call={call} close={() => setTemplatesOpen(false)} apply={(template) => {
          if(!job){writeDeliveryDraft(key,template.deliveryChecks||[]);setDeliveryVersion(value=>value+1);}
          setDrafts((d) => ({ ...d, [key]: [d[key], template.prompt].filter(Boolean).join("\n\n") }));
          setModel(template.model); setEffort(template.effort); setPlanMode(template.planMode); setMultiAgent(template.multiAgent);
        }} />}</ModalPresence>
        <ModalPresence>{contentSearch && job && <ChatSearch key={job.id} id={job.id} call={call} close={() => setContentSearch(false)} />}</ModalPresence>
        <ModalPresence>
          {rename && job && (
            <Dialog title={t("重命名会话")} onClose={() => setRename(false)}>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  action(async () => {
                    await call("chat.update", { id: job.id, title });
                    setRename(false);
                  });
                }}
              >
                <label>
                  {t("会话名称")}
                  <input
                    autoFocus
                    value={title}
                    maxLength={120}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <button className="primary" disabled={pending || !title.trim()}>
                  {t("保存")}
                </button>
              </form>
            </Dialog>
          )}
        </ModalPresence>
      </div>
    </div>
  );
}

function Message({ item }: { item: ChatItem }) {
  useI18n();

  if (item.role === "tool")
    return (
      <details className="agent-tool">
        <summary>
          <span>
            {item.kind === "diff" || item.kind === "fileChange" ? "✎" : "⌘"}
          </span>
          <span>{item.text.slice(0, 150)}</span>
          <small>{item.status === "running" ? t("执行中") : ""}</small>
        </summary>
        <pre>{item.detail || item.text}</pre>
      </details>
    );
  return (
    <article className={`agent-message ${item.role}`}>
      <small>
        {item.role === "user"
          ? t("你")
          : item.role === "assistant"
            ? "Codex"
            : t("系统")}
      </small>
      <MessageText text={item.text} />
      {item.detail && (
        <pre className="agent-message-attachments">{item.detail}</pre>
      )}
      {item.role === "assistant" && (
        <CopyButton text={item.text} label={t("复制回答")} />
      )}
    </article>
  );
}
// Text-only Markdown: never execute raw HTML or renderer-supplied URLs.
function MessageText({ text }: { text: string }) {
  useI18n();

  return (
    <div className="agent-markdown">
      {text.split(/(```[\s\S]*?(?:```|$))/g).map((block, i) =>
        block.startsWith("```") ? (
          <pre key={i}>
            <code>
              {block.replace(/^```[^\n]*\n?/, "").replace(/```$/, "")}
            </code>
          </pre>
        ) : (
          <div key={i}>
            {block.split("\n").map((line, n) => {
              const inline = line
                .replace(/^#{1,6} /, "")
                .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
                .map((v, k) =>
                  v.startsWith("**") ? (
                    <strong key={k}>{v.slice(2, -2)}</strong>
                  ) : v.startsWith("`") ? (
                    <code key={k}>{v.slice(1, -1)}</code>
                  ) : (
                    v
                  ),
                );
              return /^#{1,6} /.test(line) ? (
                <h3 key={n}>{inline}</h3>
              ) : (
                <div
                  className={
                    /^[-*] /.test(line) ? "agent-list-line" : "agent-text-line"
                  }
                  key={n}
                >
                  {inline.length ? inline : <br />}
                </div>
              );
            })}
          </div>
        ),
      )}
    </div>
  );
}
function HistoryDialog({
  call,
  close,
  imported,
}: {
  call: (n: string, a?: unknown) => Promise<any>;
  close: () => void;
  imported: (id: string) => void;
}) {
  useI18n();

  const [entries, setEntries] = useState<HistoryEntry[]>([]),
    [warnings, setWarnings] = useState<string[]>([]),
    [roots, setRoots] = useState<string[]>([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [filter, setFilter] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [report, setReport] = useState("");
  const scan = async (homes?: string[]) => {
    setBusy(true);
    setError("");
    try {
      const r = await call("history.scan", homes ? { homes } : {});
      setEntries(r.entries);
      setRoots(r.roots);
      setWarnings(r.warnings);
      setChecked(new Set());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void scan();
  }, []);
  const runImport = async (all: boolean) => {
    setBusy(true);
    setError("");
    try {
      const r = await call("history.import", all ? {} : { ids: [...checked] });
      setReport(
        t("已导入 {p0} 个，已存在 {p1} 个，失败 {p2} 个。", {
          p0: r.imported.length,
          p1: r.skipped.length,
          p2: r.errors.length,
        }),
      );
      setWarnings(r.errors);
      if (r.imported[0]) imported(r.imported[0]);
      setEntries((e) =>
        e.map((x) => ({
          ...x,
          imported:
            all || checked.has(x.id)
              ? !r.errors.some((s: string) => s.startsWith(x.title + "："))
              : x.imported,
        })),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const filtered = entries.filter((e) =>
    `${e.title} ${e.cwd} ${e.source}`
      .toLowerCase()
      .includes(filter.toLowerCase()),
  );
  return (
    <Dialog
      title={t("导入 CLI / Desktop 对话")}
      onClose={busy ? () => {} : close}
    >
      <div className="agent-import">
        <p>
          {t(
            "扫描本机 Codex 目录中的全部会话与归档。历史保存为独立副本；原客户端会话保持原样。",
          )}
        </p>
        <small className="agent-path">
          {roots.join(" · ") || t("默认：CODEX_HOME 和用户 .codex 目录")}
        </small>
        <div className="agent-import-toolbar">
          <button disabled={busy} onClick={() => void scan()}>
            {t("扫描默认目录")}
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void call("choose.directory").then(
                (p) => p && scan([...roots, p]),
              )
            }
          >
            {t("添加 Codex 目录")}
          </button>
          <input
            aria-label={t("搜索导入历史")}
            placeholder={t("搜索标题、项目、来源…")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <div className="agent-history-list">
          {filtered.map((e) => (
            <label key={e.id}>
              <input
                type="checkbox"
                checked={checked.has(e.id)}
                disabled={busy || e.imported}
                onChange={(ev) =>
                  setChecked((old) => {
                    const next = new Set(old);
                    ev.target.checked ? next.add(e.id) : next.delete(e.id);
                    return next;
                  })
                }
              />
              <span>
                <strong>{e.title}</strong>
                <small>
                  {basename(e.cwd)} · {e.source} {e.archived ? t("· 归档") : ""}{" "}
                  {e.imported ? t("· 已导入") : ""}
                </small>
                {e.issue && (
                  <small className="agent-import-warning">{e.issue}</small>
                )}
              </span>
            </label>
          ))}
          {!entries.length && (
            <p>
              {busy
                ? t("正在扫描本地历史…")
                : t(
                    "未发现会话。可添加其他 CLI / Desktop 使用的 Codex 数据目录。",
                  )}
            </p>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        {report && <p role="status">{report}</p>}
        {warnings.length > 0 && (
          <details>
            <summary>
              {warnings.length} {t("条导入提示")}
            </summary>
            <pre>{warnings.join("\n")}</pre>
          </details>
        )}
        <div className="agent-import-footer">
          <span>
            {t("找到")}
            {entries.length} {t("个会话")}
          </span>
          <button
            disabled={busy || !checked.size}
            onClick={() => void runImport(false)}
          >
            {t("导入选中 (")}
            {checked.size})
          </button>
          <button
            className="primary"
            disabled={busy || !entries.length}
            onClick={() => void runImport(true)}
          >
            {busy ? t("处理中…") : t("导入全部")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
function Operations({
  job,
  initialMethod,
  call,
  close,
}: {
  job: Job;
  initialMethod: string;
  call: (n: string, a?: unknown) => Promise<any>;
  close: () => void;
}) {
  useI18n();

  const [method, setMethod] = useState<string>(initialMethod),
    [params, setParams] = useState(
      JSON.stringify(
        capabilities.find((c) => c.method === initialMethod)?.params ?? {},
        null,
        2,
      ),
    ),
    [result, setResult] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <Dialog title={t("CLI 能力与配置")} onClose={busy ? () => {} : close}>
      <div className="agent-operations">
        <p>
          {t(
            "直接调用当前 CLI 的 app-server 协议。配置保存在此会话的隔离目录。不同 CLI 版本可用的操作和参数会有差异。",
          )}
        </p>
        <label>
          {t("操作")}
          <select
            value={method}
            onChange={(e) => {
              setMethod(e.target.value);
              setParams(
                JSON.stringify(
                  capabilities.find((c) => c.method === e.target.value)?.params,
                  null,
                  2,
                ),
              );
            }}
          >
            {capabilities.map((c) => (
              <option key={c.method} value={c.method}>
                {t(c.label)} · {c.method}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("参数（JSON）")}
          <textarea
            spellCheck={false}
            value={params}
            rows={8}
            onChange={(e) => setParams(e.target.value)}
          />
        </label>
        <button
          className="primary"
          disabled={busy || running(job)}
          onClick={() => {
            setBusy(true);
            setResult("");
            void Promise.resolve()
              .then(() =>
                call("agent.operation", {
                  id: job.id,
                  method,
                  params: JSON.parse(params),
                }),
              )
              .then((r) => setResult(JSON.stringify(r, null, 2)))
              .catch((e) => setResult(String(e)))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? t("执行中…") : t("执行操作")}
        </button>
        {result && <pre aria-label={t("CLI 操作结果")}>{result}</pre>}
      </div>
    </Dialog>
  );
}
