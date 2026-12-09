import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { getSessionUser } from "@/server/auth/session";

/** Admin screens: hidden from operators (the API enforces the role on every call as well). */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser();
  if (user?.role !== "ADMIN") notFound();
  return children;
}
