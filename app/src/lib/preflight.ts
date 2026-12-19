// Friendly start-up checks for the command-line scripts.

import type { Address, PublicClient } from "viem";

/// Stops with a short, readable message instead of a long stack trace.
export function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

/// Checks that the chain is reachable, is the expected one, and has a contract at the address.
export async function requireContract(
  client: PublicClient,
  address: Address,
  rpcUrl: string,
  expectedChainId = 31337,
): Promise<void> {
  const local = expectedChainId === 31337;
  let chainId: number;
  try {
    chainId = await client.getChainId();
  } catch {
    fail(
      local
        ? `Could not reach a chain at ${rpcUrl}.\nStart one in another Terminal tab with:  anvil`
        : `Could not reach the test network at ${rpcUrl}.\nCheck the internet connection and try again.`,
    );
  }
  if (chainId !== expectedChainId) {
    fail(`Expected chain ${expectedChainId}, but ${rpcUrl} is chain ${chainId}.`);
  }
  const code = await client.getCode({ address });
  if (!code || code === "0x") {
    fail(
      local
        ? `No ZeroHour contract found at ${address} on the local chain.\n` +
            `The chain is running but nothing is deployed on it yet (anvil starts empty every time).\n` +
            `Deploy first, from the zerohour folder:\n\n` +
            `  forge script script/DeployLocal.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266`
        : `No ZeroHour contract found at ${address} on chain ${chainId}.\nDeploy first, then run:  npm run testnet:check`,
    );
  }
}

/// The same check, for scripts that only ever run on the local chain.
export function requireLocalContract(client: PublicClient, address: Address, rpcUrl: string): Promise<void> {
  return requireContract(client, address, rpcUrl, 31337);
}

/// Runs a script's main function and prints only the short reason if it fails.
export async function runScript(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (error) {
    const short = (error as { shortMessage?: string }).shortMessage;
    fail(short ?? (error instanceof Error ? error.message : String(error)));
  }
}
