/**
 * Deploy gate: `pnpm check:deploy [--allow-password-login]` with the production environment
 * loaded. Exits 1 on any error. Values are never printed, only key names.
 */
import { cliArgs } from "@/lib/cli-args";
import { parseArgs } from "node:util";
import { parseServerEnv } from "@/lib/env";
import { deployCheck } from "@/server/security/deploy-check";

const { values } = parseArgs({
  args: cliArgs(),
  options: { "allow-password-login": { type: "boolean", default: false } },
});
const { errors, warnings } = deployCheck(parseServerEnv(process.env), process.env, {
  allowPasswordLogin: values["allow-password-login"] ?? false,
});
for (const w of warnings) console.warn(`WARN  ${w}`);
for (const e of errors) console.error(`ERROR ${e}`);
if (errors.length) {
  console.error(`\nDeploy check failed: ${errors.length} error(s).`);
  process.exitCode = 1;
} else {
  console.info("Deploy check passed.");
}
