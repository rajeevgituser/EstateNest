import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AuthApiError, logoutWithToken, restoreSession } from "./authApi";

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: "user" | "advertiser" | "admin";
  emailVerified?: boolean;
};

export type AuthSession = {
  user: AuthUser;
  accessToken: string;
};

type AuthContextValue = {
  session: AuthSession | null;
  ready: boolean;
  acceptSession: (session: AuthSession) => void;
  updateUser: (user: AuthUser) => void;
  clearSession: () => void;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    void restoreSession()
      .then((restored) => { if (mounted) setSession(restored ? { user: restored.user, accessToken: restored.accessToken } : null); })
      .catch(() => { if (mounted) setSession(null); })
      .finally(() => { if (mounted) setReady(true); });
    return () => { mounted = false; };
  }, []);
  const updateUser = useCallback((user: AuthUser) => {
    setSession((current) => current ? { ...current, user } : current);
  }, []);
  const clearSession = useCallback(() => setSession(null), []);
  const signOut = useCallback(async () => {
    if (!session) return;
    try {
      await logoutWithToken(session.accessToken);
      setSession(null);
    } catch (error) {
      if (error instanceof AuthApiError && error.status === 401)
        setSession(null);
      throw error;
    }
  }, [session]);
  const value = useMemo(
    () => ({
      session,
      ready,
      acceptSession: setSession,
      updateUser,
      clearSession,
      signOut,
    }),
    [session, ready, updateUser, clearSession, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider.");
  return context;
}
