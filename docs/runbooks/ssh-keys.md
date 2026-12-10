# SSH keys (Windows) — do this before setting up any server

You will log in to every server with a key instead of a password. A key has two halves:

- **private** (`id_ed25519`): stays on your PC, protected by a passphrase. Never share it.
- **public** (`id_ed25519.pub`): safe to copy anywhere; it goes onto each server.

You also make a second key, **only for GitHub Actions** to deploy. It can do nothing on the server
except start a deploy.

Everything below runs in **PowerShell** on your PC (Windows already includes `ssh`).

## 1. Your personal key

```powershell
ssh-keygen -t ed25519 -C "ems-admin"
```

- Press Enter to accept the file location (`C:\Users\<you>\.ssh\id_ed25519`).
- Type a passphrase (store it in your password manager). You type it when you log in.

Show the public half (you paste this into the setup prompts):

```powershell
Get-Content $HOME\.ssh\id_ed25519.pub
```

It is one line starting with `ssh-ed25519`.

## 2. The GitHub deploy key

No passphrase (GitHub cannot type one); it is locked to one command on the server instead.

```powershell
ssh-keygen -t ed25519 -C "github-deploy-ems" -f $HOME\.ssh\ems_deploy -N '""'
Get-Content $HOME\.ssh\ems_deploy.pub     # public half → app server setup prompt
```

The private half (`$HOME\.ssh\ems_deploy`) goes into GitHub later ([deploy.md](deploy.md)), then
you can delete it from your PC.

## 3. Short names for the servers

Create or edit `C:\Users\<you>\.ssh\config` (no file extension), replacing `emsadmin` with the admin
user name you choose in the setup prompts:

```
Host ems-app
  HostName 82.192.91.39
  User emsadmin
  IdentityFile ~/.ssh/id_ed25519

Host ems-30
  HostName 82.192.91.30
  User emsadmin
  IdentityFile ~/.ssh/id_ed25519
# … repeat for ems-31 … ems-38 with their IPs
```

Then `ssh ems-app` or `ssh ems-30` logs you in.

## 4. How the key gets onto a server

The setup scripts install it (`--admin-key "<your public key>"`). Until the script's `--lockdown`
step runs, root + password login still works, so you cannot lock yourself out by mistake.

**Rule before every lockdown:** keep your current session open, open a **new** PowerShell window,
run `ssh ems-app` (or `ssh ems-30`…), and only continue when it logs you in.

## If you lose your key

Log in through the **Leaseweb customer portal → the server → Console** with the root password from
your password manager, and add a new public key to `/home/emsadmin/.ssh/authorized_keys`.
