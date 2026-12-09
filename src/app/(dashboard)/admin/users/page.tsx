"use client";

import { KeyRoundIcon, MoreHorizontalIcon, UserPlusIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ErrorState, PageHeader, TableSkeleton } from "@/components/page";
import { useSessionUser } from "@/components/session-user";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { User } from "@/hooks/types";
import { useInviteUser, useUpdateUser, useUserPassword, useUsers } from "@/hooks/use-admin";
import { errorMessage, fieldError } from "@/lib/api-client";
import { fmtDateTime } from "@/lib/format";

function InviteDialog() {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<User["role"]>("OPERATOR");
  const [password, setPassword] = useState("");
  const invite = useInviteUser();

  function submit(e: FormEvent) {
    e.preventDefault();
    invite.mutate(
      {
        email,
        role,
        ...(name.trim() ? { name } : {}),
        ...(password ? { password } : {}),
      },
      {
        onSuccess: () => {
          toast.success(`${email} invited`);
          setOpen(false);
          setEmail("");
          setName("");
          setPassword("");
        },
        onError: (err) => {
          if (!fieldError(err, "password")) toast.error(errorMessage(err));
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <UserPlusIcon />
          Invite user
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Invite a user</DialogTitle>
            <DialogDescription>
              They sign in with their company Google account. Only invited people can sign in.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="inv-email">Email</Label>
            <Input
              id="inv-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="inv-name">Name (optional)</Label>
            <Input
              id="inv-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="inv-role">Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as User["role"])}>
              <SelectTrigger id="inv-role" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="OPERATOR">Operator: lists, templates, campaigns</SelectItem>
                <SelectItem value="ADMIN">Admin: everything, incl. pairs and settings</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="inv-password">Password (optional, break-glass login)</Label>
            <Input
              id="inv-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <p
              className={
                fieldError(invite.error, "password")
                  ? "text-destructive text-xs"
                  : "text-muted-foreground text-xs"
              }
            >
              {fieldError(invite.error, "password") ??
                "Only used when password login is enabled. At least 12 characters."}
            </p>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={invite.isPending || !email.trim()}>
              {invite.isPending ? "Inviting…" : "Invite"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PasswordDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const pw = useUserPassword();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            pw.mutate(
              { id: user.id, password },
              {
                onSuccess: () => {
                  toast.success("Password set");
                  onClose();
                },
                onError: (err) => toast.error(fieldError(err, "password") ?? errorMessage(err)),
              },
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>Set password for {user.email}</DialogTitle>
            <DialogDescription>
              Break-glass login, used only while password login is enabled. Share it over a secure
              channel.
            </DialogDescription>
          </DialogHeader>
          <Input
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={12}
            maxLength={128}
            required
            aria-label="New password"
          />
          <DialogFooter>
            <Button type="submit" disabled={pw.isPending || password.length < 12}>
              Set password
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function UsersPage() {
  const me = useSessionUser();
  const users = useUsers();
  const update = useUpdateUser();
  const pw = useUserPassword();
  const [pwUser, setPwUser] = useState<User | null>(null);

  const patch = (u: User, p: { role?: User["role"]; isActive?: boolean }, msg: string) =>
    update.mutate(
      { id: u.id, ...p },
      { onSuccess: () => toast.success(msg), onError: (e) => toast.error(errorMessage(e)) },
    );

  return (
    <>
      <PageHeader
        title="Users"
        description="Roles are managed here, not in Google. Disabling a user signs them out on their next click."
        actions={<InviteDialog />}
      />
      {users.isPending ? (
        <TableSkeleton />
      ) : users.isError ? (
        <ErrorState error={users.error} onRetry={() => void users.refetch()} />
      ) : (
        <div className="rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="hidden sm:table-cell">Status</TableHead>
                <TableHead className="hidden md:table-cell">Last sign-in</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.data.map((u) => (
                <TableRow key={u.id}>
                  <TableCell className="max-w-64">
                    <p className="truncate font-medium">{u.name ?? u.email}</p>
                    {u.name ? (
                      <p className="text-muted-foreground truncate text-xs">{u.email}</p>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Badge variant={u.role === "ADMIN" ? "default" : "secondary"}>
                      {u.role === "ADMIN" ? "Admin" : "Operator"}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <span className="flex items-center gap-2">
                      {u.isActive ? (
                        "Active"
                      ) : (
                        <span className="text-muted-foreground">Disabled</span>
                      )}
                      {u.hasPassword ? (
                        <KeyRoundIcon
                          className="text-muted-foreground size-3.5"
                          aria-label="Has a password"
                        />
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className="text-muted-foreground hidden md:table-cell">
                    {u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "Never"}
                  </TableCell>
                  <TableCell>
                    {u.id === me.id ? (
                      <span className="text-muted-foreground text-xs">You</span>
                    ) : (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Actions for ${u.email}`}
                          >
                            <MoreHorizontalIcon />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() =>
                              patch(
                                u,
                                { role: u.role === "ADMIN" ? "OPERATOR" : "ADMIN" },
                                "Role changed",
                              )
                            }
                          >
                            Make {u.role === "ADMIN" ? "operator" : "admin"}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() =>
                              patch(
                                u,
                                { isActive: !u.isActive },
                                u.isActive ? "User disabled" : "User enabled",
                              )
                            }
                          >
                            {u.isActive ? "Disable" : "Enable"}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onSelect={() => setPwUser(u)}>
                            {u.hasPassword ? "Reset password" : "Set password"}
                          </DropdownMenuItem>
                          {u.hasPassword ? (
                            <DropdownMenuItem
                              onSelect={() =>
                                pw.mutate(
                                  { id: u.id, password: null },
                                  {
                                    onSuccess: () => toast.success("Password removed"),
                                    onError: (e) => toast.error(errorMessage(e)),
                                  },
                                )
                              }
                            >
                              Remove password
                            </DropdownMenuItem>
                          ) : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {pwUser ? <PasswordDialog user={pwUser} onClose={() => setPwUser(null)} /> : null}
    </>
  );
}
