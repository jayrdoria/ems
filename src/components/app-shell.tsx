"use client";

import {
  BanIcon,
  CheckSquareIcon,
  FileCode2Icon,
  HistoryIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MailIcon,
  MenuIcon,
  SendIcon,
  ServerIcon,
  SettingsIcon,
  ShieldIcon,
  UploadIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { useState, type ReactNode } from "react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { Me } from "@/hooks/types";
import { KillSwitchBanner } from "@/components/kill-switch-banner";
import { ThemeToggle } from "@/components/theme-toggle";
import { useUiStore } from "@/stores/ui";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown to admins only. Server routes enforce roles regardless of the menu. */
  adminOnly?: boolean;
}

interface NavSection {
  title: string;
  items: NavItem[];
}

const NAV: NavSection[] = [
  {
    title: "Sending",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboardIcon },
      { href: "/campaigns", label: "Campaigns", icon: SendIcon },
    ],
  },
  {
    title: "Audience",
    items: [
      { href: "/lists", label: "Lists & contacts", icon: UsersIcon },
      { href: "/imports", label: "Imports", icon: UploadIcon },
      { href: "/suppressions", label: "Suppressions", icon: BanIcon },
    ],
  },
  {
    title: "Content",
    items: [{ href: "/templates", label: "Templates", icon: FileCode2Icon }],
  },
  {
    title: "Admin",
    items: [
      { href: "/admin/approvals", label: "Approvals", icon: CheckSquareIcon, adminOnly: true },
      { href: "/admin/pairs", label: "Pairs & warmup", icon: ServerIcon, adminOnly: true },
      { href: "/admin/users", label: "Users", icon: ShieldIcon, adminOnly: true },
      { href: "/admin/settings", label: "Settings", icon: SettingsIcon, adminOnly: true },
      { href: "/admin/audit", label: "Audit log", icon: HistoryIcon, adminOnly: true },
    ],
  },
];

function navFor(role: Me["role"]): NavSection[] {
  return NAV.map((s) => ({
    ...s,
    items: s.items.filter((i) => !i.adminOnly || role === "ADMIN"),
  })).filter((s) => s.items.length > 0);
}

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function Nav({ user, onNavigate }: { user: Me; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-6" aria-label="Main">
      {navFor(user.role).map((section) => (
        <div key={section.title} className="flex flex-col gap-1">
          <p className="text-muted-foreground px-2 text-xs font-medium tracking-wide uppercase">
            {section.title}
          </p>
          {section.items.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                  active
                    ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                    : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                )}
              >
                <item.icon className="size-4" />
                {item.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function UserBlock({ user }: { user: Me }) {
  const [signingOut, setSigningOut] = useState(false);
  return (
    <div className="flex flex-col gap-2 border-t pt-4">
      <div className="min-w-0 px-2">
        <p className="truncate text-sm font-medium" title={user.email}>
          {user.name ?? user.email}
        </p>
        <div className="flex items-center gap-2">
          {user.name ? (
            <p className="text-muted-foreground truncate text-xs">{user.email}</p>
          ) : null}
          <Badge variant="secondary" className="shrink-0">
            {user.role === "ADMIN" ? "Admin" : "Operator"}
          </Badge>
        </div>
      </div>
      <ThemeToggle className="mx-2 self-start" />
      {/* Auth.js sign-out endpoint, not a server action: an action id can go stale after a
          deploy while the page is open ("Server Action … was not found"). */}
      <Button
        variant="ghost"
        size="sm"
        className="w-full justify-start"
        disabled={signingOut}
        onClick={() => {
          setSigningOut(true);
          void signOut({ redirectTo: "/login" });
        }}
      >
        <LogOutIcon />
        {signingOut ? "Signing out…" : "Sign out"}
      </Button>
    </div>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2 px-2 font-semibold tracking-tight">
      <MailIcon className="size-5" />
      EMS
    </Link>
  );
}

/** Sidebar on desktop, top bar + slide-over menu on mobile. */
export function AppShell({ user, children }: { user: Me; children: ReactNode }) {
  const open = useUiStore((s) => s.mobileNavOpen);
  const setOpen = useUiStore((s) => s.setMobileNavOpen);

  return (
    <div className="flex min-h-dvh">
      <aside className="bg-sidebar text-sidebar-foreground sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-6 border-r p-4 md:flex">
        <Brand />
        <div className="flex-1 overflow-y-auto">
          <Nav user={user} />
        </div>
        <UserBlock user={user} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="bg-background/95 sticky top-0 z-30 flex h-14 items-center gap-2 border-b px-4 backdrop-blur md:hidden">
          <Button variant="ghost" size="icon" aria-label="Open menu" onClick={() => setOpen(true)}>
            <MenuIcon />
          </Button>
          <Brand />
        </header>

        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="left" className="bg-sidebar flex w-72 flex-col gap-6 p-4">
            <SheetHeader className="p-0">
              <SheetTitle className="sr-only">Menu</SheetTitle>
              <Brand />
            </SheetHeader>
            <div className="flex-1 overflow-y-auto">
              <Nav user={user} onNavigate={() => setOpen(false)} />
            </div>
            <UserBlock user={user} />
          </SheetContent>
        </Sheet>

        <main className="mx-auto w-full max-w-6xl flex-1 p-4 md:p-8">
          <KillSwitchBanner />
          {children}
        </main>
      </div>
    </div>
  );
}
