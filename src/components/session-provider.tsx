"use client";

import * as React from "react";
import { api, setCsrfToken } from "@/lib/client/api";
import { purgeExpiredDrafts } from "@/lib/client/drafts";

export interface ClientSession {
  loading: boolean;
  authenticated: boolean;
  studentFeatures: boolean;
  gpaBand: string | null;
  verificationMode: "pattern" | "domain_only" | null;
  refresh: () => Promise<void>;
}

const Ctx = React.createContext<ClientSession>({
  loading: true,
  authenticated: false,
  studentFeatures: false,
  gpaBand: null,
  verificationMode: null,
  refresh: async () => {},
});

interface SessionResponse {
  authenticated: boolean;
  studentFeatures?: boolean;
  gpaBand?: string | null;
  csrfToken?: string;
  verificationMode: "pattern" | "domain_only";
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<Omit<ClientSession, "refresh">>({
    loading: true,
    authenticated: false,
    studentFeatures: false,
    gpaBand: null,
    verificationMode: null,
  });
  const refresh = React.useCallback(async () => {
    try {
      const s = await api<SessionResponse>("/api/session");
      setCsrfToken(s.csrfToken ?? null);
      setState({
        loading: false,
        authenticated: s.authenticated,
        studentFeatures: !!s.studentFeatures,
        gpaBand: s.gpaBand ?? null,
        verificationMode: s.verificationMode,
      });
    } catch {
      setState((p) => ({ ...p, loading: false }));
    }
  }, []);
  React.useEffect(() => {
    purgeExpiredDrafts();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（ネットワーク・localStorage・セッション）との同期
    void refresh();
  }, [refresh]);
  const value = React.useMemo(() => ({ ...state, refresh }), [state, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  return React.useContext(Ctx);
}
