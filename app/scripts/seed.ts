// Fills the demo bank on the LOCAL chain. Run with: npm run seed
//
// 1. Registers the two demo centres, with public keys derived from their accounts.
// 2. Submits the sample questions, encrypted, alternating between the two setters.
//    One easy question is left out so it can be submitted by hand in the demo.
// 3. Writes the contract addresses to src/deployments/local.json for the app.
//
// Options (environment variables):
//   SEED_ALL=1          submit all 60 questions instead of leaving one out
//   ZEROHOUR_ADDRESS    use this address instead of reading the deploy record
//   RPC_URL             defaults to http://127.0.0.1:8545

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, getAddress, http } from "viem";
import type { Address } from "viem";
import { foundry } from "viem/chains";
import { zeroHourAbi } from "../src/abi/contracts.ts";
import { encryptQuestion, toHex } from "../src/lib/crypto.ts";
import { CENTRE_ROLES, SETTER_ROLES, centreKeysFor, demoAccount, setterSeedFor } from "../src/lib/demo.ts";
import type { DemoRole } from "../src/lib/demo.ts";
import { fail, requireLocalContract, runScript } from "../src/lib/preflight.ts";

interface SampleQuestion {
  chapter: string;
  text: string;
}

const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const DEPLOY_RECORD = fileURLToPath(new URL("../../broadcast/DeployLocal.s.sol/31337/run-latest.json", import.meta.url));
const QUESTIONS_FILE = fileURLToPath(new URL("../data/questions.json", import.meta.url));
const DEPLOYMENT_FILE = fileURLToPath(new URL("../src/deployments/local.json", import.meta.url));

const transport = http(RPC_URL);
const publicClient = createPublicClient({ chain: foundry, transport });

function findAddresses(): { zeroHour: Address; randomness: Address | null } {
  if (process.env.ZEROHOUR_ADDRESS) {
    const randomness = process.env.RANDOMNESS_ADDRESS;
    return {
      zeroHour: getAddress(process.env.ZEROHOUR_ADDRESS),
      randomness: randomness ? getAddress(randomness) : null,
    };
  }
  if (!existsSync(DEPLOY_RECORD)) {
    fail("No local deployment found. Run script/DeployLocal.s.sol first, or set ZEROHOUR_ADDRESS.");
  }
  const record = JSON.parse(readFileSync(DEPLOY_RECORD, "utf8")) as {
    transactions: { contractName: string | null; contractAddress: string | null }[];
  };
  const find = (name: string): Address | null => {
    const tx = record.transactions.find((t) => t.contractName === name && t.contractAddress);
    return tx?.contractAddress ? getAddress(tx.contractAddress) : null;
  };
  const zeroHour = find("ZeroHour");
  if (!zeroHour) fail("The deploy record has no ZeroHour contract.");
  return { zeroHour, randomness: find("MockRandomness") };
}

async function main(): Promise<void> {
  const { zeroHour, randomness } = findAddresses();
  await requireLocalContract(publicClient, zeroHour, RPC_URL);
  const contract = { address: zeroHour, abi: zeroHourAbi } as const;

  const send = async (role: DemoRole, request: Record<string, unknown>): Promise<void> => {
    const wallet = createWalletClient({ account: demoAccount(role), chain: foundry, transport });
    const hash = await wallet.writeContract({ ...contract, ...request } as never);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction ${hash} failed.`);
  };

  const phase = await publicClient.readContract({ ...contract, functionName: "phase" });
  if (phase !== 0) {
    fail("The bank is already sealed, so nothing more can be added.\nRestart anvil and deploy again for a fresh bank.");
  }

  // 1. Centres
  for (const role of CENTRE_ROLES) {
    const account = demoAccount(role);
    const registered = await publicClient.readContract({
      ...contract,
      functionName: "isCentre",
      args: [account.address],
    });
    if (registered) {
      console.log(`centre already registered: ${account.address}`);
      continue;
    }
    const keys = await centreKeysFor(account);
    await send("board", { functionName: "registerCentre", args: [account.address, toHex(keys.publicKey)] });
    console.log(`centre registered: ${account.address}`);
  }

  // 2. Questions
  const sample = JSON.parse(readFileSync(QUESTIONS_FILE, "utf8")) as { boxes: SampleQuestion[][] };
  const seeds = await Promise.all(SETTER_ROLES.map((role) => setterSeedFor(demoAccount(role))));
  const leaveOneOut = process.env.SEED_ALL !== "1";

  let submitted = 0;
  for (let box = 0; box < sample.boxes.length; box++) {
    const already = Number(await publicClient.readContract({ ...contract, functionName: "boxSize", args: [box] }));
    // Box 0 keeps its last question back for the live demo.
    const target = sample.boxes[box].length - (leaveOneOut && box === 0 ? 1 : 0);
    for (let i = already; i < target; i++) {
      const question = sample.boxes[box][i];
      const setter = i % SETTER_ROLES.length;
      const encrypted = await encryptQuestion(seeds[setter], question.text);
      await send(SETTER_ROLES[setter], {
        functionName: "submitQuestion",
        args: [box, encrypted.keyHash, question.chapter, toHex(encrypted.ciphertext)],
      });
      submitted++;
    }
    const size = await publicClient.readContract({ ...contract, functionName: "boxSize", args: [box] });
    console.log(`box ${box}: ${size} questions in the bank`);
  }

  // 3. Deployment file for the app
  const deployment = { chainId: foundry.id, rpcUrl: RPC_URL, zeroHour, randomness };
  writeFileSync(DEPLOYMENT_FILE, JSON.stringify(deployment, null, 2) + "\n");

  const total = await publicClient.readContract({ ...contract, functionName: "questionCount" });
  console.log(`\nsubmitted ${submitted} questions this run; the bank now holds ${total}.`);
  if (leaveOneOut) {
    const held = sample.boxes[0][sample.boxes[0].length - 1];
    console.log(`held back for the live demo (easy, ${held.chapter}): ${held.text}`);
  }
  console.log("addresses written to src/deployments/local.json");
}

await runScript(main);
