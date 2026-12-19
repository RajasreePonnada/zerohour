// Creates the demo accounts for the public test network. Run with: npm run testnet:accounts
//
// It makes one new random phrase and saves it in app/.env.testnet.local, a file
// git ignores. The six demo accounts (board, two setters, two centres, public)
// are derived from that phrase. The phrase is never printed.
//
// It then writes the accounts' ADDRESSES, which are public, into the project's
// .env file so the deploy script can approve and fund them.
//
// Running it again keeps the existing phrase and just shows the addresses.

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { english, generateMnemonic } from "viem/accounts";
import { DEMO_ROLES, configureDemoAccounts, demoAccount, passerbyAccount } from "../src/lib/demo.ts";
import type { DemoRole } from "../src/lib/demo.ts";
import { fail, runScript } from "../src/lib/preflight.ts";
import { DEMO_ENV_FILE, DEMO_PHRASE_KEY, appPath, readEnvFile } from "./network.ts";

const ROOT_ENV_FILE = process.env.ROOT_ENV_FILE ?? appPath("../.env");
const ROOT_ENV_EXAMPLE = appPath("../.env.example");

/// Sets KEY=value in dotenv text: replaces the line if the key is there (even
/// commented out), otherwise adds it at the end.
function setEnvKey(text: string, key: string, value: string): string {
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^#?\\s*${key}=.*$`, "m");
  if (pattern.test(text)) return text.replace(pattern, line);
  return `${text.replace(/\n*$/, "\n")}${line}\n`;
}

function isIgnoredByGit(path: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", path], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  let phrase = readEnvFile(DEMO_ENV_FILE)[DEMO_PHRASE_KEY];
  const created = !phrase;
  if (!phrase) {
    phrase = generateMnemonic(english);
    const existing = existsSync(DEMO_ENV_FILE) ? readFileSync(DEMO_ENV_FILE, "utf8").replace(/\n*$/, "\n") : "";
    const header = existing === "" ? "# Demo accounts for the public test network. Never commit or share this file.\n" : "";
    writeFileSync(DEMO_ENV_FILE, `${existing}${header}${DEMO_PHRASE_KEY}="${phrase}"\n`, { mode: 0o600 });
    chmodSync(DEMO_ENV_FILE, 0o600);
  }
  if (!process.env.DEMO_ENV_FILE && !isIgnoredByGit(DEMO_ENV_FILE)) {
    fail(`${DEMO_ENV_FILE} is NOT ignored by git.\nDo not commit until that is fixed: add ".env.*.local" to app/.gitignore.`);
  }

  configureDemoAccounts(false, phrase);
  const roles = Object.keys(DEMO_ROLES) as DemoRole[];
  const accounts = [
    ...roles.map((role) => ({ label: DEMO_ROLES[role].label as string, address: demoAccount(role).address })),
    { label: "Public", address: passerbyAccount().address },
  ];

  let env = existsSync(ROOT_ENV_FILE)
    ? readFileSync(ROOT_ENV_FILE, "utf8")
    : existsSync(ROOT_ENV_EXAMPLE)
      ? readFileSync(ROOT_ENV_EXAMPLE, "utf8")
      : "";
  env = setEnvKey(env, "BOARD", demoAccount("board").address);
  env = setEnvKey(env, "DEMO_SETTERS", [demoAccount("setterA").address, demoAccount("setterB").address].join(","));
  env = setEnvKey(env, "DEMO_ACCOUNTS", accounts.map((account) => account.address).join(","));
  writeFileSync(ROOT_ENV_FILE, env);

  console.log(created ? "Created six new demo accounts for the test network.\n" : "The demo accounts already exist. Nothing was changed.\n");
  for (const account of accounts) console.log(`  ${account.label.padEnd(11)} ${account.address}`);
  console.log(
    "\nTheir phrase is saved in app/.env.testnet.local, which git ignores. Don't share that file." +
      "\nTheir addresses were written to .env in the zerohour folder for the deploy script." +
      "\nThese accounts are for the test network only. Never send them anything of real value.",
  );
}

await runScript(main);
