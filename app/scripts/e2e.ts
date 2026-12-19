// End-to-end run on the LOCAL chain, using the same functions as the app:
// seal, draw, deliver locked keys, open the paper at a centre, reveal, verify.
// Run after `npm run seed` with: npm run e2e
//
// It moves the local chain's clock forward to the release and end times, which
// only a local test chain allows, and it seals the bank, so it works once per
// deployment.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chainNow, chainTime, jumpTo, publicClientFor } from "../src/lib/chain.ts";
import type { Deployment } from "../src/lib/chain.ts";
import { centreKeysFor, demoAccount, setterSeedFor } from "../src/lib/demo.ts";
import type { DemoRole } from "../src/lib/demo.ts";
import { fail, requireLocalContract, runScript } from "../src/lib/preflight.ts";
import { audit, gatherEvidence } from "../src/lib/verify.ts";
import {
  DIFFICULTY_NAMES,
  PHASE,
  completeDraw,
  explain,
  hasSetterRole,
  keysOwed,
  loadExam,
  myQuestions,
  openPaper,
  postLockedKeys,
  readyToSeal,
  requestDraw,
  revealKey,
  revealOwnKey,
  revealsOwed,
  sealBank,
  stageOf,
  submitQuestion,
  verifyPaper,
} from "../src/lib/zerohour.ts";

const deployment = JSON.parse(
  readFileSync(fileURLToPath(new URL("../src/deployments/local.json", import.meta.url)), "utf8"),
) as Deployment;
const sample = JSON.parse(
  readFileSync(fileURLToPath(new URL("../data/questions.json", import.meta.url)), "utf8"),
) as { boxes: { chapter: string; text: string }[][] };

const ctx = { deployment, client: publicClientFor(deployment) };

async function main(): Promise<void> {
  await requireLocalContract(ctx.client, deployment.zeroHour, deployment.rpcUrl);
  let state = await loadExam(ctx);
  if (state.phase !== PHASE.Setup) {
    fail("This run needs a fresh, unsealed bank.\nRestart anvil, deploy again and run npm run seed first.");
  }

  const board = demoAccount("board");
  const setterA = demoAccount("setterA");
  const centre1 = demoAccount("centre1");
  const centre2 = demoAccount("centre2");
  assert.equal(await hasSetterRole(ctx, setterA.address), true);
  assert.equal(await hasSetterRole(ctx, centre1.address), false);

  // 1. Submit the question held back for the live demo, if it is still missing.
  const easy = sample.boxes[0];
  if (state.boxes[0].size === easy.length - 1) {
    assert.equal(readyToSeal(state), false, "the bank should not be sealable while a box is short");
    const held = easy[easy.length - 1];
    const result = await submitQuestion(ctx, setterA, await setterSeedFor(setterA), { box: 0, ...held });
    console.log(`1. held-back question submitted by Setter A (${result.ciphertextBytes} encrypted bytes)`);
    state = await loadExam(ctx);
  }
  assert.equal(readyToSeal(state), true);
  const before = await audit(state, await gatherEvidence(ctx, state));
  assert.equal(before.bank.verdict, "pending", "an open bank should be consistent but not yet final");
  assert.equal(before.allPassed, false);
  assert.equal(stageOf(state, await chainNow(ctx.client)), "open");
  assert.ok((await chainNow(ctx.client)) >= (await chainTime(ctx.client)), "the chain's clock ran backwards");
  const mine = await myQuestions(state, setterA.address, await setterSeedFor(setterA));
  assert.ok(mine.length > 0 && mine.every((m) => m.text.length > 0), "Setter A could not read their own questions");

  // 2. Seal.
  await sealBank(ctx, board);
  state = await loadExam(ctx);
  assert.equal(state.phase, PHASE.Sealed);
  assert.equal(stageOf(state, await chainNow(ctx.client)), "sealed");
  console.log(`2. bank sealed with ${state.questions.length} questions (${mine.length} of them Setter A's)`);

  // 3. Draw at release time.
  let refusedEarly = "";
  try {
    await requestDraw(ctx, centre1);
  } catch (error) {
    refusedEarly = explain(error);
  }
  assert.ok(refusedEarly.includes("too early"), `an early draw should be refused, got: ${refusedEarly}`);
  await jumpTo(deployment, state.releaseTime);
  assert.equal(stageOf(state, await chainNow(ctx.client)), "zero-hour");
  const steps: string[] = [];
  await completeDraw(ctx, centre2, (step) => steps.push(step));
  assert.deepEqual(steps, ["requesting", "waiting", "drawing"]);
  await completeDraw(ctx, centre2, (step) => steps.push(step)); // nothing left to do
  assert.equal(steps.length, 3);
  state = await loadExam(ctx);
  assert.equal(state.phase, PHASE.Drawn);
  assert.equal(stageOf(state, await chainNow(ctx.client)), "exam");
  assert.equal(state.paper.length, 6);
  assert.equal(state.drawVerified, true);
  console.log(`3. early draw refused, then paper drawn at release time: questions ${state.paper.map((s) => s.id).join(", ")}`);

  // 4. Setters post locked keys for their picked questions.
  for (const role of ["setterA", "setterB"] as DemoRole[]) {
    const account = demoAccount(role);
    const seed = await setterSeedFor(account);
    for (const slot of keysOwed(state, account.address)) {
      await postLockedKeys(ctx, account, seed, state, slot.id);
    }
  }
  state = await loadExam(ctx);
  assert.ok(state.paper.every((slot) => slot.keysPosted));
  assert.equal(state.lockedKeys.length, 12);
  console.log("4. locked keys posted for all six questions, one copy per centre");

  // 5. Centre 1 opens the paper; someone without the centre's key cannot.
  const opened = await openPaper(state, centre1.address, await centreKeysFor(centre1));
  assert.ok(opened.every((q) => q.status === "ok"));
  const wrongKeys = await openPaper(state, centre1.address, await centreKeysFor(centre2));
  assert.ok(wrongKeys.every((q) => q.status === "bad-key"), "another centre's key opened Centre 1's copies");
  console.log("5. Centre 1 opens the paper:");
  for (const q of opened) {
    console.log(`   Q${q.id} (${DIFFICULTY_NAMES[state.boxes[q.box].difficulty].toLowerCase()}): ${q.text}`);
  }

  // 6. A bare key is refused during the exam.
  let refused = "";
  try {
    await revealKey(ctx, centre1, opened[0].id, opened[0].key!);
  } catch (error) {
    refused = explain(error);
  }
  assert.ok(refused.includes("too early"), `a bare key should be refused before the end, got: ${refused}`);
  console.log("6. bare key refused before the end time");

  // 7. Reveal after the end and verify from public data alone.
  await jumpTo(deployment, state.endTime);
  assert.equal(stageOf(state, await chainNow(ctx.client)), "revealing");
  const setterB = demoAccount("setterB");
  const owedA = revealsOwed(state, setterA.address);
  assert.equal(owedA.length + revealsOwed(state, setterB.address).length, 6);
  // Setter A makes their own keys public; Centre 1 does it for the rest.
  for (const slot of owedA) await revealOwnKey(ctx, setterA, await setterSeedFor(setterA), state, slot.id);
  state = await loadExam(ctx);
  assert.equal(revealsOwed(state, setterA.address).length, 0);
  for (const q of opened) if (!state.revealedKeys[q.id]) await revealKey(ctx, centre1, q.id, q.key!);
  state = await loadExam(ctx);
  assert.equal(stageOf(state, await chainNow(ctx.client)), "revealed");
  assert.equal(state.fullyRevealed, true);
  assert.equal(state.drawVerified, true);
  const verified = await verifyPaper(ctx, state);
  assert.ok(verified.every((v) => v.matchesBank && v.text !== null));
  assert.deepEqual(
    verified.map((v) => v.text),
    opened.map((q) => q.text),
  );
  console.log("7. all keys revealed; draw and every question verified from public data");

  // 8. The independent checks: redo everything here, then make sure each one
  //    notices when its evidence is tampered with.
  const evidence = await gatherEvidence(ctx, state);
  const report = await audit(state, evidence);
  assert.equal(report.allPassed, true, JSON.stringify(report, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  assert.deepEqual(
    report.paperText.map((q) => q.text),
    opened.map((q) => q.text),
  );
  assert.equal(report.bank.count, 60);
  assert.equal(report.draw.drawnCount, 9);

  const flipped = state.questions.map((q, i) => (i === 7 ? { ...q, ciphertext: q.ciphertext.map((b, j) => (j === 40 ? b ^ 1 : b)) } : q));
  const cases: [string, keyof typeof report, Promise<typeof report>][] = [
    ["a changed question text", "bank", audit({ ...state, questions: flipped }, evidence)],
    ["a question removed from the bank", "bank", audit({ ...state, questions: state.questions.slice(1) }, evidence)],
    ["a draw requested early", "timing", audit(state, { ...evidence, drawRequestedAt: state.releaseTime - 1 })],
    ["a different seed", "draw", audit({ ...state, drawSeed: state.drawSeed + 1n }, evidence)],
    ["a reordered draw", "draw", audit(state, { ...evidence, drawn: evidence.drawn.map((ids, i) => (i === 1 ? [ids[1], ids[0], ...ids.slice(2)] : ids)) })],
    ["a swapped-in question", "paper", audit(state, { ...evidence, replacements: [{ box: 0, slot: 0, oldId: state.paper[0].id, newId: 1 }] })],
    ["a key public during the exam", "secrecy", audit(state, { ...evidence, firstRevealAt: state.endTime - 1 })],
    ["a wrong key", "questions", audit({ ...state, revealedKeys: { ...state.revealedKeys, [state.paper[0].id]: new Uint8Array(32) } }, evidence)],
  ];
  for (const [what, check, pending] of cases) {
    const tampered = await pending;
    const verdict = (tampered[check] as { verdict: string }).verdict;
    assert.equal(verdict, "fail", `the ${check} check missed ${what}`);
    assert.equal(tampered.allPassed, false);
  }
  console.log(`8. independent checks all pass, and each of ${cases.length} tampered copies is caught`);
  console.log("\nEND TO END OK");
}

await runScript(main);
