// Checks a fresh deployment on the public test network and writes the file the
// app reads. Run after deploying, with: npm run testnet:check
//
// It reads the deploy record forge left behind, then looks at the chain:
// the exam's settings and roles, the Chainlink subscription, the demo accounts'
// balances, and what the network endpoint supports. It changes nothing onchain.
//
// Options (environment variables):
//   RPC_URL         use this endpoint for the checks instead of the public one
//   DEPLOY_RECORD   read this deploy record instead of the default

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, formatEther, getAddress, http, parseAbi } from "viem";
import type { Address } from "viem";
import { arbitrumSepolia } from "viem/chains";
import { zeroHourAbi } from "../src/abi/contracts.ts";
import type { Deployment } from "../src/lib/chain.ts";
import { DEMO_ROLES, demoAccount, passerbyAccount } from "../src/lib/demo.ts";
import type { DemoRole } from "../src/lib/demo.ts";
import { fail, runScript } from "../src/lib/preflight.ts";
import { TESTNET, appPath, deploymentFile, selectNetworkAccounts } from "./network.ts";

const RPC_URL = process.env.RPC_URL ?? TESTNET.publicRpcUrl;
const DEPLOY_RECORD = process.env.DEPLOY_RECORD ?? appPath(`../broadcast/Deploy.s.sol/${TESTNET.chainId}/run-latest.json`);
const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";
const SETTER_ROLE = "0x61c92169ef077349011ff0b1383c894d86c5f0b41d986366b58a6cf31e93beda"; // keccak256("SETTER_ROLE")
const ADMIN_ROLE = `0x${"00".repeat(32)}` as const;

const adapterAbi = parseAbi([
  "function subscriptionId() view returns (uint256)",
  "function s_vrfCoordinator() view returns (address)",
  "function consumer() view returns (address)",
  "function nativePayment() view returns (bool)",
]);
const coordinatorAbi = parseAbi([
  "function getSubscription(uint256 subId) view returns (uint96 balance, uint96 nativeBalance, uint64 reqCount, address subOwner, address[] consumers)",
]);

interface DeployRecord {
  transactions: { contractName: string | null; contractAddress: string | null }[];
  receipts: { contractAddress: string | null; blockNumber: string }[];
}

const problems: string[] = [];
const ok = (text: string): void => console.log(`  ok       ${text}`);
const note = (text: string): void => console.log(`  note     ${text}`);
const problem = (text: string): void => {
  problems.push(text);
  console.log(`  PROBLEM  ${text}`);
};

async function main(): Promise<void> {
  selectNetworkAccounts("testnet");
  if (!existsSync(DEPLOY_RECORD)) {
    fail(`No deploy record found at\n  ${DEPLOY_RECORD}\nDeploy first with script/Deploy.s.sol.`);
  }
  const record = JSON.parse(readFileSync(DEPLOY_RECORD, "utf8")) as DeployRecord;
  const created = (name: string): Address | null => {
    const tx = record.transactions.find((t) => t.contractName === name && t.contractAddress);
    return tx?.contractAddress ? getAddress(tx.contractAddress) : null;
  };
  const zeroHour = created("ZeroHour");
  const adapter = created("ChainlinkRandomness");
  if (!zeroHour || !adapter) fail("The deploy record doesn't contain both contracts. Deploy again.");
  const receipt = record.receipts.find((r) => r.contractAddress?.toLowerCase() === zeroHour.toLowerCase());
  const fromBlock = receipt ? Number(BigInt(receipt.blockNumber)) : 0;

  const client = createPublicClient({ chain: arbitrumSepolia, transport: http(RPC_URL, { retryCount: 6, retryDelay: 400 }) });
  const zh = { address: zeroHour, abi: zeroHourAbi } as const;

  console.log(`\nNetwork (${RPC_URL})`);
  let chainId: number;
  try {
    chainId = await client.getChainId();
  } catch {
    fail(`Could not reach the test network at ${RPC_URL}. Check the internet connection and try again.`);
  }
  if (chainId !== TESTNET.chainId) fail(`Expected ${TESTNET.label} (chain ${TESTNET.chainId}) but the endpoint is chain ${chainId}.`);
  const latest = await client.getBlock();
  ok(`${TESTNET.label}, latest block ${latest.number}`);

  for (const [name, address] of [["ZeroHour", zeroHour], ["Randomness adapter", adapter]] as const) {
    const code = await client.getCode({ address });
    if (code && code !== "0x") ok(`${name} at ${address}`);
    else problem(`No contract found at ${address} (${name}). The deployment may not have gone through.`);
  }
  if (problems.length > 0) fail("Fix the above and run this again.");

  try {
    const logs = await client.getContractEvents({ ...zh, fromBlock: BigInt(fromBlock) });
    ok(`event log readable from block ${fromBlock} (${logs.length} events so far)`);
  } catch (error) {
    problem(
      `The endpoint refused to return the contract's event log: ${(error as { shortMessage?: string }).shortMessage ?? error}` +
        "\n           The app needs that log. Use another endpoint by setting VITE_RPC_URL in app/.env.testnet.local.",
    );
  }
  const multicallCode = await client.getCode({ address: MULTICALL3 });
  const multicall = Boolean(multicallCode && multicallCode !== "0x");
  note(multicall ? "reads will be bundled (Multicall3 is available)" : "reads will be sent one by one (no Multicall3 here)");

  console.log("\nExam");
  const [phase, releaseTime, endTime, boxCount, paperSize, consumerOfAdapter] = await Promise.all([
    client.readContract({ ...zh, functionName: "phase" }),
    client.readContract({ ...zh, functionName: "releaseTime" }),
    client.readContract({ ...zh, functionName: "endTime" }),
    client.readContract({ ...zh, functionName: "boxCount" }),
    client.readContract({ ...zh, functionName: "paperSize" }),
    client.readContract({ address: adapter, abi: adapterAbi, functionName: "consumer" }),
  ]);
  const now = Number(latest.timestamp);
  const minutesToStart = Math.floor((Number(releaseTime) - now) / 60);
  const clockTime = (timestamp: bigint): string => new Date(Number(timestamp) * 1000).toLocaleTimeString();
  if (phase === 0 && minutesToStart < 1) problem("The start time has already passed with the bank unsealed. Deploy a new exam.");
  else if (phase === 0 && minutesToStart < 6) problem(`Only ${minutesToStart} minutes until the start. That is too little to fill and seal the bank; deploy again with a larger RELEASE_IN_SECONDS.`);
  else ok(`starts ${clockTime(releaseTime)} (in ${minutesToStart} min), ends ${clockTime(endTime)}`);
  if (Number(boxCount) > 0) ok(`blueprint published: ${boxCount} boxes, ${paperSize} questions`);
  else problem("No blueprint is published. Deploy with DEMO_SETTERS set (npm run testnet:accounts writes it).");
  if (consumerOfAdapter.toLowerCase() === zeroHour.toLowerCase()) ok("the adapter delivers randomness to this exam");
  else problem("The adapter is not linked to this exam.");

  const hasRole = (role: `0x${string}`, who: Address): Promise<boolean> =>
    client.readContract({ ...zh, functionName: "hasRole", args: [role, who] });
  const board = demoAccount("board");
  if (await hasRole(ADMIN_ROLE, board.address)) ok("the demo board account holds the board role");
  else problem("The demo board account does not hold the board role. Check BOARD in .env and deploy again.");
  for (const role of ["setterA", "setterB"] as DemoRole[]) {
    if (await hasRole(SETTER_ROLE, demoAccount(role).address)) ok(`${DEMO_ROLES[role].label} is an approved setter`);
    else problem(`${DEMO_ROLES[role].label} is not an approved setter. Check DEMO_SETTERS in .env and deploy again.`);
  }

  console.log("\nRandomness (Chainlink VRF)");
  const [subscriptionId, coordinator, nativePayment] = await Promise.all([
    client.readContract({ address: adapter, abi: adapterAbi, functionName: "subscriptionId" }),
    client.readContract({ address: adapter, abi: adapterAbi, functionName: "s_vrfCoordinator" }),
    client.readContract({ address: adapter, abi: adapterAbi, functionName: "nativePayment" }),
  ]);
  try {
    const [balance, nativeBalance, , owner, consumers] = await client.readContract({
      address: coordinator,
      abi: coordinatorAbi,
      functionName: "getSubscription",
      args: [subscriptionId],
    });
    ok(`subscription found, owned by ${owner}`);
    const paysWith = nativePayment ? "test ETH" : "LINK";
    const funds = nativePayment ? nativeBalance : balance;
    if (funds > 0n) ok(`subscription holds ${formatEther(funds)} ${paysWith}`);
    else problem(`The subscription holds no ${paysWith}. Fund it at vrf.chain.link.`);
    if (consumers.some((consumer) => consumer.toLowerCase() === adapter.toLowerCase())) ok("the adapter is a consumer of the subscription");
    else problem(`The adapter is not a consumer of the subscription yet.\n           At vrf.chain.link, open the subscription, choose "Add consumer" and paste:\n           ${adapter}`);
  } catch {
    problem(`Subscription ${subscriptionId} was not found on the coordinator. Check VRF_SUBSCRIPTION_ID in .env and deploy again.`);
  }

  console.log("\nDemo accounts (test ETH for gas)");
  const people = [
    ...(Object.keys(DEMO_ROLES) as DemoRole[]).map((role) => ({ label: DEMO_ROLES[role].label as string, address: demoAccount(role).address })),
    { label: "Public", address: passerbyAccount().address },
  ];
  for (const person of people) {
    const balance = await client.getBalance({ address: person.address });
    if (balance > 0n) ok(`${person.label.padEnd(11)} ${formatEther(balance)}`);
    else problem(`${person.label} (${person.address}) has no test ETH. Check DEMO_ACCOUNTS in .env, or send it a little.`);
  }

  const deployment: Deployment = { chainId: TESTNET.chainId, rpcUrl: TESTNET.publicRpcUrl, zeroHour, randomness: null, adapter, fromBlock, multicall };
  writeFileSync(deploymentFile("testnet"), JSON.stringify(deployment, null, 2) + "\n");
  console.log("\nWrote src/deployments/testnet.json for the app.");

  if (problems.length > 0) fail(`${problems.length} thing${problems.length === 1 ? "" : "s"} to fix, listed above. Run this again afterwards.`);
  console.log("\nReady. Next: npm run seed:testnet\n");
}

await runScript(main);
