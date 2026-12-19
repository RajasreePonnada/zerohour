// Fills the demo bank.
//
//   npm run seed           on the local chain
//   npm run seed:testnet   on the public test network
//
// 1. Registers the two demo centres, with public keys derived from their accounts.
// 2. Submits the sample questions, encrypted, alternating between the two setters.
//    One easy question is left out so it can be submitted by hand in the demo.
// 3. On the local chain, writes the contract addresses to src/deployments/local.json.
//
// It can be run again after a stop: it only adds what is missing.
//
// Options (environment variables):
//   SEED_ALL=1          submit all 60 questions instead of leaving one out
//   ZEROHOUR_ADDRESS    local chain: use this address instead of reading the deploy record
//   RPC_URL             use this endpoint instead of the default

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { formatEther, getAddress } from "viem";
import type { Address } from "viem";
import { zeroHourAbi } from "../src/abi/contracts.ts";
import { chainName, chainNow, publicClientFor } from "../src/lib/chain.ts";
import type { Deployment } from "../src/lib/chain.ts";
import { encryptQuestion, toHex } from "../src/lib/crypto.ts";
import { CENTRE_ROLES, DEMO_ROLES, SETTER_ROLES, centreKeysFor, demoAccount, setterSeedFor } from "../src/lib/demo.ts";
import { fail, requireContract, runScript } from "../src/lib/preflight.ts";
import { PHASE, loadExam, registerCentre, submitQuestion } from "../src/lib/zerohour.ts";
import { appPath, deploymentFile, networkName, readDeployment, selectNetworkAccounts } from "./network.ts";

interface SampleQuestion {
  chapter: string;
  text: string;
}

const LOCAL_RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const LOCAL_DEPLOY_RECORD = appPath("../broadcast/DeployLocal.s.sol/31337/run-latest.json");
const QUESTIONS_FILE = appPath("data/questions.json");

function localDeployment(): Deployment {
  const base = { chainId: 31337, rpcUrl: LOCAL_RPC_URL };
  if (process.env.ZEROHOUR_ADDRESS) {
    const randomness = process.env.RANDOMNESS_ADDRESS;
    return { ...base, zeroHour: getAddress(process.env.ZEROHOUR_ADDRESS), randomness: randomness ? getAddress(randomness) : null };
  }
  if (!existsSync(LOCAL_DEPLOY_RECORD)) {
    fail("No local deployment found. Run script/DeployLocal.s.sol first, or set ZEROHOUR_ADDRESS.");
  }
  const record = JSON.parse(readFileSync(LOCAL_DEPLOY_RECORD, "utf8")) as {
    transactions: { contractName: string | null; contractAddress: string | null }[];
  };
  const find = (name: string): Address | null => {
    const tx = record.transactions.find((t) => t.contractName === name && t.contractAddress);
    return tx?.contractAddress ? getAddress(tx.contractAddress) : null;
  };
  const zeroHour = find("ZeroHour");
  if (!zeroHour) fail("The deploy record has no ZeroHour contract.");
  return { ...base, zeroHour, randomness: find("MockRandomness") };
}

async function main(): Promise<void> {
  const local = networkName === "local";
  selectNetworkAccounts(networkName);
  const deployment = local ? localDeployment() : readDeployment("testnet");
  const client = publicClientFor(deployment);
  const ctx = { deployment, client };
  await requireContract(client, deployment.zeroHour, deployment.rpcUrl, deployment.chainId);

  let state = await loadExam(ctx);
  if (state.phase !== PHASE.Setup) {
    fail(
      "The bank is already sealed, so nothing more can be added." +
        (local ? "\nRestart anvil and deploy again for a fresh bank." : "\nDeploy a new exam for a fresh bank."),
    );
  }
  const minutesLeft = Math.floor((state.releaseTime - (await chainNow(client))) / 60);
  if (minutesLeft < 1) fail("This exam's start time has passed, so its bank can no longer be sealed. Deploy a new exam.");
  if (!local) console.log(`Filling the bank on ${chainName(deployment)}. The exam starts in about ${minutesLeft} minutes.\n`);

  // 1. Centres
  const board = demoAccount("board");
  for (const role of CENTRE_ROLES) {
    const account = demoAccount(role);
    if (state.centres.some((centre) => centre.address.toLowerCase() === account.address.toLowerCase())) {
      console.log(`centre already registered: ${account.address}`);
      continue;
    }
    const keys = await centreKeysFor(account);
    await registerCentre(ctx, board, account.address, keys.publicKey);
    console.log(`centre registered: ${account.address}`);
  }

  // 2. Questions
  const sample = JSON.parse(readFileSync(QUESTIONS_FILE, "utf8")) as { boxes: SampleQuestion[][] };
  const setters = SETTER_ROLES.map((role) => demoAccount(role));
  const seeds = await Promise.all(setters.map((account) => setterSeedFor(account)));
  const leaveOneOut = process.env.SEED_ALL !== "1";

  // Before sending anything, make sure each setter can pay for their share.
  // The cost of one submission is measured on this chain, not assumed.
  const pending = setters.map(() => 0);
  let firstPending: { box: number; question: SampleQuestion; setter: number } | null = null;
  for (let box = 0; box < sample.boxes.length; box++) {
    const target = sample.boxes[box].length - (leaveOneOut && box === 0 ? 1 : 0);
    for (let i = state.boxes[box]?.size ?? 0; i < target; i++) {
      pending[i % setters.length] += 1;
      firstPending ??= { box, question: sample.boxes[box][i], setter: i % setters.length };
    }
  }
  if (firstPending) {
    const trial = await encryptQuestion(seeds[firstPending.setter], firstPending.question.text);
    const [gas, fees] = await Promise.all([
      client.estimateContractGas({
        address: deployment.zeroHour,
        abi: zeroHourAbi,
        functionName: "submitQuestion",
        args: [firstPending.box, trial.keyHash, firstPending.question.chapter, toHex(trial.ciphertext)],
        account: setters[firstPending.setter].address,
      }),
      client.estimateFeesPerGas(),
    ]);
    const each = (gas * fees.maxFeePerGas * 13n) / 10n; // with headroom for longer questions and fee swings
    const short: string[] = [];
    for (let i = 0; i < setters.length; i++) {
      const need = each * BigInt(pending[i]);
      const have = await client.getBalance({ address: setters[i].address });
      if (have < need) {
        short.push(
          `${DEMO_ROLES[SETTER_ROLES[i]].label} (${setters[i].address}) has ${formatEther(have)} ETH and needs about ${formatEther(need)}.`,
        );
      }
    }
    if (short.length > 0) {
      fail(
        `Not enough gas money to fill the bank:\n  ${short.join("\n  ")}\n\n` +
          (local
            ? "Restart anvil for fresh balances."
            : "Raise DEMO_FUNDING_WEI in .env in the zerohour folder, then top the accounts up from there:\n" +
              '  forge script script/Deploy.s.sol --sig "fund()" --rpc-url arbitrum_sepolia --account deployer --sender <deploy wallet address> --broadcast\n' +
              "Then run this command again."),
      );
    }
  }

  let submitted = 0;
  for (let box = 0; box < sample.boxes.length; box++) {
    const already = state.boxes[box]?.size ?? 0;
    // Box 0 keeps its last question back for the live demo.
    const target = sample.boxes[box].length - (leaveOneOut && box === 0 ? 1 : 0);
    for (let i = already; i < target; i++) {
      const question = sample.boxes[box][i];
      const setter = i % setters.length;
      await submitQuestion(ctx, setters[setter], seeds[setter], { box, chapter: question.chapter, text: question.text });
      submitted++;
      if (!local && submitted % 10 === 0) console.log(`  ${submitted} questions submitted…`);
    }
    console.log(`box ${box}: ${Math.max(already, target)} questions in the bank`);
  }

  // 3. Deployment file for the app (the testnet's is written by npm run testnet:check)
  if (local) writeFileSync(deploymentFile("local"), JSON.stringify(deployment, null, 2) + "\n");

  state = await loadExam(ctx);
  console.log(`\nsubmitted ${submitted} questions this run; the bank now holds ${state.questions.length}.`);
  if (leaveOneOut) {
    const held = sample.boxes[0][sample.boxes[0].length - 1];
    console.log(`held back for the live demo (easy, ${held.chapter}): ${held.text}`);
  }
  console.log(local ? "addresses written to src/deployments/local.json" : "Next: npm run dev:testnet");
}

await runScript(main);
