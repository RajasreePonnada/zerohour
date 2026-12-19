// Shared by the command-line scripts: which network they talk to, where its
// files live, and which demo accounts they use.
//
//   NETWORK=testnet   the public test network (Arbitrum Sepolia)
//   anything else     the local chain
//
// Paths can be overridden with environment variables, which the tests use.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Deployment } from "../src/lib/chain.ts";
import { configureDemoAccounts } from "../src/lib/demo.ts";
import { fail } from "../src/lib/preflight.ts";

export const TESTNET = {
  chainId: 421614,
  label: "Arbitrum Sepolia",
  publicRpcUrl: "https://sepolia-rollup.arbitrum.io/rpc",
} as const;

export type NetworkName = "local" | "testnet";
export const networkName: NetworkName = process.env.NETWORK === "testnet" ? "testnet" : "local";

/// A path inside the app folder.
export const appPath = (relative: string): string => fileURLToPath(new URL(`../${relative}`, import.meta.url));

/// The private phrase behind the testnet demo accounts lives here. Never committed.
export const DEMO_ENV_FILE = process.env.DEMO_ENV_FILE ?? appPath(".env.testnet.local");
export const DEMO_PHRASE_KEY = "VITE_DEMO_MNEMONIC";

export function deploymentFile(name: NetworkName): string {
  return process.env.DEPLOYMENT_FILE ?? appPath(`src/deployments/${name}.json`);
}

/// KEY=value lines of a dotenv-style file. Quotes around a value are dropped.
export function readEnvFile(path: string): Record<string, string> {
  const values: Record<string, string> = {};
  if (!existsSync(path)) return values;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) values[match[1]] = match[2].replace(/^"(.*)"$/, "$1");
  }
  return values;
}

/// Switches the demo accounts to the ones for this network.
export function selectNetworkAccounts(name: NetworkName): void {
  if (name === "local") {
    configureDemoAccounts(true);
    return;
  }
  const phrase = readEnvFile(DEMO_ENV_FILE)[DEMO_PHRASE_KEY];
  if (!phrase) fail("No demo accounts are set up for the test network yet.\nCreate them with:  npm run testnet:accounts");
  configureDemoAccounts(false, phrase);
}

export function readDeployment(name: NetworkName): Deployment {
  const file = deploymentFile(name);
  if (!existsSync(file)) {
    fail(
      name === "local"
        ? "No local deployment file found. Run npm run seed after deploying."
        : "No testnet deployment file found. After deploying, run:  npm run testnet:check",
    );
  }
  const deployment = JSON.parse(readFileSync(file, "utf8")) as Deployment;
  return process.env.RPC_URL ? { ...deployment, rpcUrl: process.env.RPC_URL } : deployment;
}
