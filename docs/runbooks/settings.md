# Changing production settings (`/opt/ems/.env`)

The production settings live on the app server in `/opt/ems/.env`. Your PC keeps a copy in
`deploy\.env` (ignored by git and by Docker builds, so it never reaches GitHub or an image).
Secrets are never part of the automatic deploy.

## Change a setting (one command)

1. Open `deploy\.env` in VS Code and change the value (e.g. add a second address to `ALERT_EMAIL_TO`).
2. In PowerShell, in the repo folder:

   ```powershell
   .\deploy\env-sync.ps1 push
   ```

3. It checks the file with the local stack (if running), uploads it, and the server shows **which
   settings changed** (names only), checks them with `pnpm check:deploy`, and asks
   `Apply these changes? [y/N]`. Type `y`.
4. The server keeps the previous version in `/opt/ems/backups/env-<time>` (last 10), installs the
   new file (`600 root`) and restarts the containers that read it.

You type your key passphrase (if asked) and the emsadmin password (for `sudo`).

## Other commands

| Command                             | What                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------- |
| `.\deploy\env-sync.ps1 diff`        | Only show which settings differ between your copy and the server          |
| `.\deploy\env-sync.ps1 pull`        | Download the server's file into `deploy\.env` (old copy kept as `.bak-…`) |
| `sudo ems env-diff <file>` (server) | Same comparison, on the server                                            |

## Rules

- **`POSTGRES_PASSWORD` is refused** once the database exists: the password is also stored inside
  the database. Changing it needs a database step first: ask before doing it.
- Never paste or screenshot the file. To check a value is set, on the server:
  `sudo grep -c '^KEY=.' /opt/ems/.env` (prints 1 or 0).
- Restore a previous version: `sudo ls -lt /opt/ems/backups/env-*`, then
  `sudo ems env-apply <that file>` (it is copied, checked and installed the same way).
