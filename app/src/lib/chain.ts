// Chain plumbing shared by the app and the scripts.

import { createPublicClient, createTestClient, createWalletClient, http } from "viem";
import type { Account, Address, Chain, PublicClient, WalletClient } from "viem";
import { arbitrumSepolia, foundry } from "viem/chains";

export interface Deployment {
  chainId: number;
  rpcUrl: string;
  zeroHour: Address;
  randomness: Address | null; // the stand-in randomness source; only set on the local chain
  adapter?: Address; // the Chainlink adapter, on a public network
  fromBlock?: number; // the block the contract was deployed in, where its event log starts
  multicall?: boolean; // whether reads can be bundled through the chain's Multicall3 contract
}

// On Arbitrum the fee actually paid is the network's base fee; what a transaction
// states is only a ceiling. The base fee can double within minutes, and a ceiling
// that has fallen below it gets the transaction refused, so leave generous room.
const TESTNET_CHAIN: Chain = { ...arbitrumSepolia, fees: { baseFeeMultiplier: 3 } };

export function chainFor(deployment: Deployment): Chain {
  if (deployment.chainId === foundry.id) return foundry;
  if (deployment.chainId === arbitrumSepolia.id) return TESTNET_CHAIN;
  throw new Error(`Unsupported chain ${deployment.chainId}`);
}

export function isLocal(deployment: Deployment): boolean {
  return deployment.chainId === foundry.id;
}

// A public endpoint may be slow or briefly refuse; retry a few times before giving up.
function transportFor(deployment: Deployment) {
  return isLocal(deployment) ? http(deployment.rpcUrl) : http(deployment.rpcUrl, { retryCount: 6, retryDelay: 400 });
}

export function publicClientFor(deployment: Deployment): PublicClient {
  return createPublicClient({
    chain: chainFor(deployment),
    transport: transportFor(deployment),
    batch: deployment.multicall ? { multicall: true } : undefined,
  }) as PublicClient;
}

export function walletClientFor(deployment: Deployment, account: Account): WalletClient {
  return createWalletClient({ account, chain: chainFor(deployment), transport: transportFor(deployment) });
}

/// A page on the chain's public explorer for an address, if the chain has one.
export function explorerUrl(deployment: Deployment, address: Address): string | null {
  const explorer = chainFor(deployment).blockExplorers?.default.url;
  return explorer ? `${explorer}/address/${address}` : null;
}

/// The chain's name for people.
export function chainName(deployment: Deployment): string {
  return isLocal(deployment) ? "the local test chain" : chainFor(deployment).name;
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
