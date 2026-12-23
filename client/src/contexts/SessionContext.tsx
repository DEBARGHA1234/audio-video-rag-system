import React, { createContext, useCallback, useContext, useState } from "react";

const SESSION_STORAGE_KEY = "contextcore-active-session-id";

function readInitialSessionId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function persistSessionId(sessionId: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (sessionId) {
      window.localStorage.setItem(SESSION_STORAGE_KEY, sessionId);
    } else {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

interface SessionContextValue {
  activeSessionId: string | null;
  resetNonce: number;
  resetDialogOpen: boolean;
  setResetDialogOpen: (open: boolean) => void;
  startSoftReset: () => string;
  clearSessionScope: () => void;
  markHardResetComplete: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [activeSessionId, setActiveSessionId] = useState<string | null>(readInitialSessionId);
  const [resetNonce, setResetNonce] = useState(0);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);

  const startSoftReset = useCallback(() => {
    const nextId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setActiveSessionId(nextId);
    persistSessionId(nextId);
    setResetNonce(n => n + 1);
    return nextId;
  }, []);

  const clearSessionScope = useCallback(() => {
    setActiveSessionId(null);
    persistSessionId(null);
  }, []);

  const markHardResetComplete = useCallback(() => {
    setActiveSessionId(null);
    persistSessionId(null);
    setResetNonce(n => n + 1);
  }, []);

  return (
    <SessionContext.Provider
      value={{
        activeSessionId,
        resetNonce,
        resetDialogOpen,
        setResetDialogOpen,
        startSoftReset,
        clearSessionScope,
        markHardResetComplete,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useWorkspaceSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error("useWorkspaceSession must be used within a SessionProvider");
  }
  return ctx;
}
