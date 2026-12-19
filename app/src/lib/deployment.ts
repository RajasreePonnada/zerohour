// Which deployment the app talks to.
//
//   npm run dev           the local test chain   (src/deployments/local.json)
//   npm run dev:testnet   the public test network (src/deployments/testnet.json)
//
// The files are written by `npm run seed` and `npm run testnet:check`.

import type { Deployment } from "./chain.ts";

const files = import.meta.glob<{ default: Deployment }>("../deployments/*.json", { eager: true });

export const network: "local" | "testnet" = import.meta.env.VITE_NETWORK === "testnet" ? "testnet" : "local";

const found = files[`../deployments/${network}.json`]?.default ?? null;
const ownRpc = import.meta.env.VITE_RPC_URL as string | undefined;

/// Null until the deployment file for this network exists.
export const deployment: Deployment | null = found && ownRpc ? { ...found, rpcUrl: ownRpc } : found;

/// The private phrase behind the demo accounts on a public network, from app/.env.testnet.local.
export const demoPhrase = import.meta.env.VITE_DEMO_MNEMONIC as string | undefined;
