import { useCallback, useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { useAuth } from "@/_core/hooks/useAuth";
import { useTheme } from "@/contexts/ThemeContext";
import { useWorkspaceSession } from "@/contexts/SessionContext";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  FileStack,
  LayoutDashboard,
  Loader2,
  Menu,
  MessageSquarePlus,
  Moon,
  RotateCcw,
  Settings,
  Sun,
  Trash2,
  X,
} from "lucide-react";

const navItems = [
  { href: "/", label: "Workspace", caption: "Ask your corpus", icon: LayoutDashboard },
  { href: "/documents", label: "Documents", caption: "Indexed sources", icon: FileStack },
  { href: "/evaluations", label: "RAG evaluation", caption: "Quality signals", icon: BarChart3 },
  { href: "/admin", label: "Admin dashboard", caption: "Live telemetry", icon: BookOpen },
  { href: "/settings", label: "Settings", caption: "Workspace controls", icon: Settings },
];

const pageTitles: Record<string, string> = {
  "/": "Workspace",
  "/documents": "Documents",
  "/evaluations": "RAG Evaluation",
  "/admin": "Admin Dashboard",
  "/settings": "Settings",
};

export const FOCUS_ASK_EVENT = "contextcore:focus-ask";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  if (target.closest("[contenteditable='true'], [contenteditable='']")) return true;
  return false;
}

function getInitials(name?: string | null): string {
  if (!name) return "U";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [confirmHardReset, setConfirmHardReset] = useState(false);
  const { theme, toggleTheme } = useTheme();
  const { user } = useAuth();
  const {
    activeSessionId,
    resetDialogOpen,
    setResetDialogOpen,
    startSoftReset,
    clearSessionScope,
    markHardResetComplete,
  } = useWorkspaceSession();

  const utils = trpc.useUtils();
  const statusQuery = trpc.workspace.status.useQuery(undefined, {
    staleTime: 30_000,
  });

  const resetMutation = trpc.workspace.resetWorkspace.useMutation({
    onSuccess: async result => {
      markHardResetComplete();
      setConfirmHardReset(false);
      setResetDialogOpen(false);
      await Promise.all([
        utils.workspace.overview.invalidate(),
        utils.workspace.documents.invalidate(),
        utils.workspace.admin.invalidate(),
      ]);
      toast.success("Workspace cleared", {
        description: `Deleted ${result.deletedDocuments} documents, ${result.deletedChunks} chunks, and ${result.deletedQueries} queries.`,
      });
      if (location !== "/") {
        setLocation("/");
      }
    },
    onError: error => {
      toast.error("Failed to reset workspace", { description: error.message });
    },
  });

  const title = pageTitles[location] ?? "Not Found";
  const displayName = user?.name || user?.email || "Local Dev User";
  const displayRole = user?.role ? `${user.role} account` : "Admin account";
  const authModeLabel = statusQuery.data?.authDisabled
    ? "Local dev bypass (DISABLE_AUTH=true)"
    : user
      ? "Authenticated"
      : "Sign in required";
  const initials = getInitials(displayName);

  const focusAskBox = useCallback(() => {
    const attemptFocus = () => {
      const el = document.getElementById("ask-corpus-textarea") as HTMLTextAreaElement | null;
      if (!el) return false;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.focus({ preventScroll: true });
      window.dispatchEvent(new CustomEvent(FOCUS_ASK_EVENT));
      return true;
    };

    if (location !== "/") {
      setLocation("/");
      window.setTimeout(attemptFocus, 80);
      return;
    }

    if (!attemptFocus()) {
      window.dispatchEvent(new CustomEvent(FOCUS_ASK_EVENT));
    }
  }, [location, setLocation]);

  useEffect(() => {
    document.title = `${title} · ContextCore`;
    setMobileOpen(false);
  }, [title]);

  useEffect(() => {
    if (!resetDialogOpen) {
      setConfirmHardReset(false);
    }
  }, [resetDialogOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) {
        return;
      }
      const isSlash = event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey;
      const isCmdK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
      if (isSlash || isCmdK) {
        event.preventDefault();
        focusAskBox();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusAskBox]);

  const handleSoftReset = () => {
    startSoftReset();
    setConfirmHardReset(false);
    setResetDialogOpen(false);
    toast.success("Started a new chat session", {
      description: "Previous files remain in Documents, but queries now only use sources added in this session.",
    });
    if (location !== "/") {
      setLocation("/");
    }
  };

  return (
    <div className="min-h-screen bg-[var(--canvas)] text-[var(--ink)]">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] border-r border-[var(--line)] bg-[var(--rail)] px-4 py-5 lg:flex lg:flex-col">
        <Brand />
        <div className="mt-10 flex items-center gap-2 px-3 text-[10px] font-semibold uppercase tracking-[0.22em] text-[var(--muted)]">
          <span className="status-dot bg-[var(--cyan)]" /> Live workspace
        </div>
        <nav className="mt-4 space-y-1" aria-label="Primary navigation">
          {navItems.map(item => (
            <NavItem key={item.href} item={item} location={location} />
          ))}
        </nav>
        <div className="mt-auto space-y-4">
          <div className="rail-note">
            <p className="text-xs leading-5 text-[var(--rail-muted)]">
              Every answer is retrieved from your embedded chunks and cites its source.
            </p>
          </div>
          <div className="flex items-center justify-between border-t border-white/10 pt-4">
            <div className="flex items-center gap-2">
              <div className="avatar">{initials}</div>
              <div>
                <p className="text-xs font-medium text-white">{displayName}</p>
                <p className="text-[10px] capitalize text-[var(--rail-muted)]">{displayRole}</p>
              </div>
            </div>
          </div>
        </div>
      </aside>

      <div className="lg:pl-[248px]">
        <header className="sticky top-0 z-20 border-b border-[var(--line)] bg-[var(--canvas)]/95 backdrop-blur">
          <div className="flex h-[72px] items-center justify-between gap-3 px-5 sm:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <button
                className="icon-button lg:hidden"
                onClick={() => setMobileOpen(true)}
                aria-label="Open navigation"
              >
                <Menu size={20} />
              </button>
              <div className="min-w-0">
                <p className="eyebrow">ContextCore / {title}</p>
                <h1 className="mt-1 truncate text-lg font-semibold tracking-[-0.02em] text-[var(--ink)] sm:text-xl">
                  {title}
                </h1>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setResetDialogOpen(true)}
                className="gap-1.5"
                title="Start a new chat or clear indexed context"
              >
                <MessageSquarePlus size={15} />
                <span className="hidden sm:inline">New Chat</span>
              </Button>

              <button
                className="icon-button"
                onClick={toggleTheme}
                aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
                title="Toggle theme"
              >
                {theme === "light" ? <Moon size={18} /> : <Sun size={18} />}
              </button>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="avatar cursor-pointer transition-transform hover:scale-105 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cyan)]"
                    aria-label="Open user menu"
                    title="Account & workspace actions"
                  >
                    {initials}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  sideOffset={8}
                  className="z-[100] w-72 rounded-xl border border-zinc-200 bg-white p-1.5 text-zinc-900 shadow-2xl dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50"
                >
                  <DropdownMenuLabel className="px-2.5 py-2.5 font-normal">
                    <div className="flex flex-col gap-1.5">
                      <div className="text-sm font-semibold leading-5 text-zinc-900 dark:text-zinc-50">
                        {displayName}
                      </div>
                      <div className="text-xs capitalize leading-4 text-zinc-500 dark:text-zinc-400">
                        {displayRole}
                      </div>
                      <div className="mt-0.5 rounded-md bg-zinc-100 px-2 py-1 font-mono text-[11px] leading-4 text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        {authModeLabel}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium",
                            statusQuery.data?.geminiConfigured
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                              : "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                          )}
                        >
                          <span
                            className={cn(
                              "h-1.5 w-1.5 rounded-full",
                              statusQuery.data?.geminiConfigured ? "bg-emerald-500" : "bg-amber-500"
                            )}
                          />
                          {statusQuery.data?.geminiConfigured ? "Gemini ready" : "Key missing"}
                        </span>
                        {activeSessionId && (
                          <span className="inline-flex items-center rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-medium text-cyan-700 dark:text-cyan-400">
                            Scoped session
                          </span>
                        )}
                      </div>
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator className="bg-zinc-200 dark:bg-zinc-800" />
                  <DropdownMenuItem asChild className="focus:bg-zinc-100 dark:focus:bg-zinc-900">
                    <Link href="/documents" className="cursor-pointer">
                      <FileStack size={15} />
                      Documents
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild className="focus:bg-zinc-100 dark:focus:bg-zinc-900">
                    <Link href="/settings" className="cursor-pointer">
                      <Settings size={15} />
                      Settings
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator className="bg-zinc-200 dark:bg-zinc-800" />
                  {activeSessionId && (
                    <DropdownMenuItem
                      onSelect={() => {
                        clearSessionScope();
                        toast.info("Showing all workspace sources", {
                          description: "RAG queries now search across every indexed document.",
                        });
                      }}
                      className="cursor-pointer focus:bg-zinc-100 dark:focus:bg-zinc-900"
                    >
                      <RotateCcw size={15} />
                      Show all workspace sources
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onSelect={() => setResetDialogOpen(true)}
                    className="cursor-pointer focus:bg-zinc-100 dark:focus:bg-zinc-900"
                  >
                    <MessageSquarePlus size={15} />
                    New chat / Clear context
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </header>
        <main id="main-content" className="mx-auto max-w-[1560px] px-5 py-7 sm:px-8 sm:py-9">
          {children}
        </main>
      </div>

      <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>
              {confirmHardReset ? "Confirm permanent deletion" : "Start a new chat or clear context"}
            </DialogTitle>
            <DialogDescription>
              {confirmHardReset
                ? "This will permanently delete all indexed documents, embedded chunks, cached answers, activity logs, and query history in this workspace from Supabase. This cannot be undone."
                : "Choose whether to isolate a fresh chat session or wipe all indexed sources from Supabase."}
            </DialogDescription>
          </DialogHeader>

          {!confirmHardReset ? (
            <div className="space-y-3 py-2">
              <button
                type="button"
                onClick={handleSoftReset}
                className="flex w-full cursor-pointer items-start gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 text-left transition-colors hover:border-[var(--cyan)]/60"
              >
                <div className="mt-0.5 rounded-lg bg-cyan-500/10 p-2 text-[var(--cyan-ink)]">
                  <MessageSquarePlus size={17} />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--ink)]">
                    Clear current view only (Soft Reset)
                  </p>
                  <p className="mt-1 text-xs leading-5 text-[var(--muted)]">
                    Starts a new active chat session so future questions only retrieve sources uploaded in this session. Old files stay visible in Documents.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setConfirmHardReset(true)}
                className="flex w-full cursor-pointer items-start gap-3 rounded-xl border border-red-500/25 bg-red-500/5 p-4 text-left transition-colors hover:border-red-500/60"
              >
                <div className="mt-0.5 rounded-lg bg-red-500/10 p-2 text-red-600 dark:text-red-400">
                  <Trash2 size={17} />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-red-600 dark:text-red-400">
                    Clear &amp; Delete indexed sources (Hard Reset)
                  </p>
                  <p className="mt-1 text-xs leading-5 text-[var(--muted)]">
                    Deletes all indexed documents, chunks/embeddings, and query history from Supabase and resets the workspace to empty.
                  </p>
                </div>
              </button>
            </div>
          ) : (
            <div className="flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-600 dark:text-red-400">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <p className="leading-5">
                All rows in <code>documents</code>, <code>document_chunks</code>,{" "}
                <code>queries</code>, <code>query_citations</code>, <code>answer_cache</code>, and{" "}
                <code>activity_events</code> for this workspace will be removed.
              </p>
            </div>
          )}

          <DialogFooter>
            {confirmHardReset ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setConfirmHardReset(false)}
                  disabled={resetMutation.isPending}
                >
                  Back
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => resetMutation.mutate()}
                  disabled={resetMutation.isPending}
                >
                  {resetMutation.isPending ? (
                    <>
                      <Loader2 className="animate-spin" size={15} /> Deleting…
                    </>
                  ) : (
                    <>
                      <Trash2 size={15} /> Yes, delete everything
                    </>
                  )}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="outline"
                onClick={() => setResetDialogOpen(false)}
              >
                Cancel
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 w-[280px] bg-[var(--rail)] px-4 py-5 shadow-2xl transition-transform lg:hidden",
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        )}
        aria-label="Mobile navigation"
      >
        <div className="flex items-center justify-between">
          <Brand />
          <button
            className="icon-button dark-icon"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
          >
            <X size={19} />
          </button>
        </div>
        <nav className="mt-10 space-y-1">
          {navItems.map(item => (
            <NavItem key={item.href} item={item} location={location} />
          ))}
        </nav>
        <div className="mt-10 rail-note">
          <p className="text-xs leading-5 text-[var(--rail-muted)]">
            Upload audio, video, documents, or URLs, then ask questions grounded in your index.
          </p>
        </div>
      </aside>
    </div>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-3" aria-label="ContextCore workspace home">
      <div className="brand-mark">
        <span>•</span>
      </div>
      <div>
        <div className="text-[15px] font-semibold tracking-[-0.03em] text-white">
          Context<span className="text-[var(--cyan)]">Core</span>
        </div>
        <div className="text-[9px] font-semibold uppercase tracking-[0.25em] text-[var(--rail-muted)]">
          Grounded intelligence
        </div>
      </div>
    </Link>
  );
}

function NavItem({
  item,
  location,
}: {
  item: (typeof navItems)[number];
  location: string;
}) {
  const active = item.href === "/" ? location === "/" : location.startsWith(item.href);
  const Icon = item.icon;
  return (
    <Link href={item.href} className={cn("nav-item", active && "nav-item-active")}>
      <Icon size={18} strokeWidth={active ? 2.2 : 1.8} />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{item.label}</span>
        <span className="mt-0.5 block truncate text-[10px] text-current opacity-55">
          {item.caption}
        </span>
      </span>
    </Link>
  );
}

export function SectionHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h2 className="mt-1 text-2xl font-semibold tracking-[-0.04em] text-[var(--ink)] sm:text-[28px]">
          {title}
        </h2>
        {description && (
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--muted)]">{description}</p>
        )}
      </div>
      {action}
    </div>
  );
}

export function StatusPill({
  label,
  tone = "good",
}: {
  label: string;
  tone?: "good" | "info" | "warn" | "bad";
}) {
  return (
    <span className={cn("status-pill", `status-${tone}`)}>
      <span className="status-dot" />
      {label}
    </span>
  );
}
