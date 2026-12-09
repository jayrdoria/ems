/**
 * CLI arguments without a leading "--": pnpm 10 forwards it to the script
 * (`pnpm user:password -- --email x`), and node:util parseArgs would treat everything after
 * it as positionals. Both `pnpm x --email a` and `pnpm x -- --email a` then work.
 */
export function cliArgs(argv: readonly string[] = process.argv.slice(2)): string[] {
  return argv[0] === "--" ? argv.slice(1) : [...argv];
}
