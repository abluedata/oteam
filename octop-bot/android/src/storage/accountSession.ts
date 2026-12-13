export interface AccountUser {
  id: number;
  username: string;
  display_name?: string;
  role?: string;
}

export interface AccountSession {
  serverUrl: string;
  token: string;
  user: AccountUser;
  activeSpaceId?: string;
}

const ACCOUNT_SESSION_KEY = "oteam.android.accountSession";

export function readAccountSession(): AccountSession | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccountSession>;
    if (
      parsed &&
      typeof parsed.serverUrl === "string" &&
      typeof parsed.token === "string" &&
      parsed.user &&
      typeof parsed.user.id === "number"
    ) {
      return parsed as AccountSession;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveAccountSession(session: AccountSession | null): void {
  try {
    if (session) {
      localStorage.setItem(ACCOUNT_SESSION_KEY, JSON.stringify(session));
    } else {
      localStorage.removeItem(ACCOUNT_SESSION_KEY);
    }
  } catch {
    // ignore storage errors
  }
}
