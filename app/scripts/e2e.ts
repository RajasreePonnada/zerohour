// End-to-end run on the LOCAL chain: seal, draw, deliver locked keys, open the
// paper at a centre, reveal and verify. Run after `npm run seed` with: npm run e2e
//
// It moves the local chain's clock forward to the release and end times, which
// only a local test chain allows.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPublicClient, createTestClient, createWalletClient, http } from "viem";
import type { Address, Hex } from "viem";
import { foundry } from "viem/chains";
import { mockRandomnessAbi, zeroHourAbi } from "../src/abi/contracts.ts";
import {
  decryptQuestion,
  encryptQuestion,
  fingerprint,
  fromHex,
  lockKey,
  questionKeyFor,
  toHex,
  unlockKey,
} from "../src/lib/crypto.ts";
import { DEMO_ROLES, centreKeysFor, demoAccount, setterSeedFor } from "../src/lib/demo.ts";
import type { DemoRole } from "../src/lib/demo.ts";
import { fail, requireLocalContract, runScript } from "../src/lib/preflight.ts";

const deployment = JSON.parse(
  readFileSync(fileURLToPath(new URL("../src/deployments/local.json", import.meta.url)), "utf8"),
) as { rpcUrl: string; zeroHour: Address; randomness: Address };
const sample = JSON.parse(
  readFileSync(fileURLToPath(new URL("../data/questions.json", import.meta.url)), "utf8"),
) as { boxes: { chapter: string; text: string }[][] };

const transport = http(deployment.rpcUrl);
const publicClient = createPublicClient({ chain: foundry, transport });
const testClient = createTestClient({ chain: foundry, mode: "anvil", transport });
const zh = { address: deployment.zeroHour, abi: zeroHourAbi } as const;


async function send(role: DemoRole, request: Record<string, unknown>): Promise<void> {
  const wallet = createWalletClient({ account: demoAccount(role), chain: foundry, transport });
  const hash = await wallet.writeContract({ ...request } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, "success", `transaction ${hash} failed`);
}

async function jumpTo(timestamp: bigint): Promise<void> {
  const now = (await publicClient.getBlock()).timestamp;
  if (now >= timestamp) return;
  await testClient.setNextBlockTimestamp({ timestamp });
  await testClient.mine({ blocks: 1 });
}

function roleOf(address: Address): DemoRole {
  for (const role of Object.keys(DEMO_ROLES) as DemoRole[]) {
    if (demoAccount(role).address.toLowerCase() === address.toLowerCase()) return role;
  }
  throw new Error(`no demo account for ${address}`);
}

async function main(): Promise<void> {
  await requireLocalContract(publicClient, deployment.zeroHour, deployment.rpcUrl);
  if ((await publicClient.readContract({ ...zh, functionName: "phase" })) !== 0) {
    fail("This run needs a fresh, unsealed bank.\nRestart anvil, deploy again and run npm run seed first.");
  }

  // 1. Submit the question held back for the live demo, if it is still missing.
  const easy = sample.boxes[0];
  if (Number(await publicClient.readContract({ ...zh, functionName: "boxSize", args: [0] })) === easy.length - 1) {
    const held = easy[easy.length - 1];
    const encrypted = await encryptQuestion(await setterSeedFor(demoAccount("setterA")), held.text);
    await send("setterA", {
      ...zh,
      functionName: "submitQuestion",
      args: [0, encrypted.keyHash, held.chapter, toHex(encrypted.ciphertext)],
    });
    console.log("1. held-back question submitted by Setter A");
  }

  // 2. Seal.
  await send("board", { ...zh, functionName: "sealBank" });
  console.log(`2. bank sealed with ${await publicClient.readContract({ ...zh, functionName: "questionCount" })} questions`);

  // 3. Draw at release time.
  const releaseTime = await publicClient.readContract({ ...zh, functionName: "releaseTime" });
  const endTime = await publicClient.readContract({ ...zh, functionName: "endTime" });
  await jumpTo(releaseTime);
  await send("centre1", { ...zh, functionName: "requestDraw" });
  const requestId = await publicClient.readContract({ ...zh, functionName: "drawRequestId" });
  const seed = BigInt(toHex(crypto.getRandomValues(new Uint8Array(32))));
  await send("centre2", {
    address: deployment.randomness,
    abi: mockRandomnessAbi,
    functionName: "fulfill",
    args: [requestId, seed],
  });
  await send("centre2", { ...zh, functionName: "drawPaper" });
  const paper = await publicClient.readContract({ ...zh, functionName: "getPaper" });
  console.log(`3. paper drawn: questions ${paper.join(", ")}`);
  assert.equal(paper.length, 6);

  // 4. Setters post locked keys for their picked questions.
  const submissions = await publicClient.getContractEvents({ ...zh, eventName: "QuestionSubmitted", fromBlock: 0n });
  const ciphertextOf = new Map<number, Uint8Array>();
  for (const log of submissions) ciphertextOf.set(Number(log.args.id), fromHex(log.args.ciphertext as Hex));

  const centres = await publicClient.readContract({ ...zh, functionName: "getCentres" });
  const centrePublicKeys: Uint8Array[] = [];
  for (const centre of centres) {
    centrePublicKeys.push(fromHex(await publicClient.readContract({ ...zh, functionName: "centrePublicKey", args: [centre] })));
  }

  for (const id of paper) {
    const question = await publicClient.readContract({ ...zh, functionName: "getQuestion", args: [id] });
    const setter = roleOf(question.setter);
    const key = questionKeyFor(await setterSeedFor(demoAccount(setter)), ciphertextOf.get(id)!);
    assert.equal(fingerprint(key), question.keyHash, "re-derived key does not match the onchain fingerprint");
    const locked: Hex[] = [];
    for (const publicKey of centrePublicKeys) locked.push(toHex(await lockKey(key, publicKey)));
    await send(setter, { ...zh, functionName: "postLockedKeys", args: [id, locked] });
  }
  console.log("4. locked keys posted for all six questions");

  // 5. Centre 1 opens the paper.
  const centre1 = demoAccount("centre1");
  const centre1Keys = await centreKeysFor(centre1);
  const lockedLogs = await publicClient.getContractEvents({
    ...zh,
    eventName: "LockedKeyPosted",
    args: { centre: centre1.address },
    fromBlock: 0n,
  });
  assert.equal(lockedLogs.length, 6);
  const openedKeys = new Map<number, Uint8Array>();
  console.log("5. Centre 1 opens the paper:");
  for (const log of lockedLogs) {
    const id = Number(log.args.id);
    const key = await unlockKey(fromHex(log.args.lockedKey as Hex), centre1Keys);
    const question = await publicClient.readContract({ ...zh, functionName: "getQuestion", args: [id] });
    assert.equal(fingerprint(key), question.keyHash, "opened key does not match the onchain fingerprint");
    openedKeys.set(id, key);
    const box = await publicClient.readContract({ ...zh, functionName: "getBox", args: [question.box] });
    const level = ["", "easy", "medium", "hard"][box.difficulty];
    console.log(`   Q${id} (${level}): ${await decryptQuestion(ciphertextOf.get(id)!, key)}`);
  }

  // 6. A bare key is refused during the exam.
  let refused = false;
  try {
    await send("centre1", { ...zh, functionName: "revealKey", args: [paper[0], toHex(openedKeys.get(paper[0])!)] });
  } catch {
    refused = true;
  }
  assert.ok(refused, "a bare key was accepted before the exam ended");
  console.log("6. bare key refused before the end time");

  // 7. Reveal after the end and verify.
  await jumpTo(endTime);
  for (const id of paper) {
    await send("centre1", { ...zh, functionName: "revealKey", args: [id, toHex(openedKeys.get(id)!)] });
  }
  assert.equal(await publicClient.readContract({ ...zh, functionName: "isFullyRevealed" }), true);
  assert.equal(await publicClient.readContract({ ...zh, functionName: "verifyDraw" }), true);
  for (const id of paper) {
    const ok = await publicClient.readContract({
      ...zh,
      functionName: "verifyQuestion",
      args: [id, toHex(ciphertextOf.get(id)!), toHex(openedKeys.get(id)!)],
    });
    assert.equal(ok, true);
  }
  console.log("7. all keys revealed; draw and every question verified onchain");
  console.log("\nEND TO END OK");
}

await runScript(main);
