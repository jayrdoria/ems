"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { Me } from "@/hooks/types";

const SessionUserContext = createContext<Me | null>(null);

/** The signed-in user, resolved on the server by the (dashboard) layout. */
export function SessionUserProvider({ user, children }: { user: Me; children: ReactNode }) {
  return <SessionUserContext.Provider value={user}>{children}</SessionUserContext.Provider>;
}

export function useSessionUser(): Me {
  const user = useContext(SessionUserContext);
  if (!user) throw new Error("useSessionUser must be used inside the dashboard layout");
  return user;
}

export const useIsAdmin = () => useSessionUser().role === "ADMIN";
