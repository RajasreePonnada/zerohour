// Chain plumbing shared by the app and the scripts.

import { createPublicClient, createTestClient, createWalletClient, http } from "viem";
import type { Account, Address, Chain, PublicClient, WalletClient } from "viem";
import { arbitrumSepolia, foundry } from "viem/chains";

export interface Deployment {
  chainId: number;
  rpcUrl: string;
  zeroHour: Address;
  randomness: Address | null; // the stand-in randomness source; only set on the local chain
}

export function chainFor(deployment: Deployment): Chain {
  if (deployment.chainId === foundry.id) return foundry;
  if (deployment.chainId === arbitrumSepolia.id) return arbitrumSepolia;
  throw new Error(`Unsupported chain ${deployment.chainId}`);
}

export function isLocal(deployment: Deployment): boolean {
  return deployment.chainId === foundry.id;
}

export function publicClientFor(deployment: Deployment): PublicClient {
  return createPublicClient({ chain: chainFor(deployment), transport: http(deployment.rpcUrl) }) as PublicClient;
}

export function walletClientFor(deployment: Deployment, account: Account): WalletClient {
  return createWalletClient({ account, chain: chainFor(deployment), transport: http(deployment.rpcUrl) });
}

/// The chain's own clock: the time of the latest block, in seconds.
export async function chainTime(client: PublicClient): Promise<number> {
  return Number((await client.getBlock()).timestamp);
}

/// The chain's clock right now: the time the next block would carry. Between
/// blocks this keeps moving, which the latest block's own time does not.
export async function chainNow(client: PublicClient): Promise<number> {
  try {
    return Number((await client.getBlock({ blockTag: "pending" })).timestamp);
  } catch {
    return chainTime(client);
  }
}

/// LOCAL chain only: moves the chain's clock forward to the given time.
export async function jumpTo(deployment: Deployment, timestamp: number): Promise<void> {
  if (!isLocal(deployment)) throw new Error("The clock can only be moved on the local chain");
  const client = publicClientFor(deployment);
  if ((await chainTime(client)) >= timestamp) return;
  const test = createTestClient({ chain: foundry, mode: "anvil", transport: http(deployment.rpcUrl) });
  await test.setNextBlockTimestamp({ timestamp: BigInt(timestamp) });
  await test.mine({ blocks: 1 });
}
