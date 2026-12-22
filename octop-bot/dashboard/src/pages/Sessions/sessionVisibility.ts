import { createContext, useContext } from "react";

export const SessionVisibility = createContext(true);
export const useSessionVisible = () => useContext(SessionVisibility);

export function isSessionsPath(path: string) {
  return path === "/sessions" || path.startsWith("/sessions/");
}
