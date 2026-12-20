// The public's side of ZeroHour: redo every check from public data, in this
// process, without taking the contract's word for the result.
//
// The pure functions at the top mirror the contract's own rules. gatherEvidence
// fetches the few extra public facts the checks need; audit() does the checking.

import { encodeAbiParameters, keccak256 } from "viem";
import type { Hex } from "viem";
import { zeroHourAbi } from "../abi/contracts.ts";
import { decryptQuestion, fingerprint } from "./crypto.ts";
import { PHASE } from "./zerohour.ts";
import type { BankQuestion, Context, ExamState } from "./zerohour.ts";

// --------------------------------------------------------- the contract's rules

/// The bank's running fingerprint, rebuilt from the submissions in order.
export function bankDigestOf(questions: BankQuestion[]): Hex {
  let digest: Hex = `0x${"00".repeat(32)}`;
  for (const question of [...questions].sort((a, b) => a.id - b.id)) {
    digest = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "uint32" }, { type: "address" }, { type: "uint16" }, { type: "bytes32" }, { type: "bytes32" }],
        [digest, question.id, question.setter, question.box, question.cipherHash, question.keyHash],
      ),
    );
  }
  return digest;
}

/// The contract's draw for one box: a partial shuffle of the box's questions,
/// driven only by the seed. Returns the picks followed by the spares.
export function selectFromSeed(seed: bigint, box: number, boxQuestionIds: number[], howMany: number): number[] {
  const pool = [...boxQuestionIds];
  const selected: number[] = [];
  for (let i = 0; i < howMany; i++) {
    const roll = BigInt(
      keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "uint16" }, { type: "uint256" }], [seed, box, BigInt(i)])),
    );
    const j = i + Number(roll % BigInt(pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
    selected.push(pool[i]);
  }
  return selected;
}

export interface Replacement {
  box: number;
  slot: number;
  oldId: number;
  newId: number;
}

/// The paper that should exist: the first picks of each box's draw, with each
/// replacement taking the next unused spare of its box. Null if a replacement
/// on record breaks that rule.
export function paperFrom(drawn: number[][], pickCounts: number[], replacements: Replacement[]): number[][] | null {
  const paper = drawn.map((ids, box) => ids.slice(0, pickCounts[box]));
  const used = drawn.map(() => 0);
  for (const { box, slot, oldId, newId } of replacements) {
    const spare = drawn[box]?.[pickCounts[box] + used[box]];
    if (spare === undefined || spare !== newId || paper[box][slot] !== oldId) return null;
    paper[box][slot] = newId;
    used[box] += 1;
  }
  return paper;
}

// ------------------------------------------------------------------- evidence

/// Public facts the checks need beyond the exam's state.
export interface Evidence {
  drawn: number[][]; // per box: what the contract recorded as drawn, picks then spares
  replacements: Replacement[]; // in the order they happened
  drawRequestedAt: number; // 0 if the draw has not been requested
  firstRevealAt: number | null; // block time of the first bare key, if any
}

export async function gatherEvidence(ctx: Context, state: ExamState): Promise<Evidence> {
  const zh = { address: ctx.deployment.zeroHour, abi: zeroHourAbi } as const;
  const { client } = ctx;

  const fromBlock = BigInt(ctx.deployment.fromBlock ?? 0);
  const [drawRequestedAt, replaced, revealed] = await Promise.all([
    client.readContract({ ...zh, functionName: "drawRequestedAt" }),
    client.getContractEvents({ ...zh, eventName: "QuestionReplaced", fromBlock, strict: true }),
    client.getContractEvents({ ...zh, eventName: "KeyRevealed", fromBlock, strict: true }),
  ]);

  const drawn =
    state.phase === PHASE.Drawn
      ? await Promise.all(
          state.boxes.map(async (box) => [...(await client.readContract({ ...zh, functionName: "getDrawn", args: [box.index] }))]),
        )
      : [];

  let firstRevealAt: number | null = null;
  if (revealed.length > 0) {
    const first = revealed.reduce((a, b) => (a.blockNumber <= b.blockNumber ? a : b));
    firstRevealAt = Number((await client.getBlock({ blockNumber: first.blockNumber })).timestamp);
  }

  return {
    drawn,
    replacements: replaced.map((log) => ({ box: log.args.box, slot: log.args.slot, oldId: log.args.oldId, newId: log.args.newId })),
    drawRequestedAt: Number(drawRequestedAt),
    firstRevealAt,
  };
}

// ---------------------------------------------------------------------- audit

export type Verdict = "pass" | "fail" | "pending";

export interface AuditedQuestion {
  id: number;
  box: number;
  slot: number;
  text: string | null; // null until its key is public, or if the key is wrong
  matches: boolean | null; // null until its key is public
}

export interface Audit {
  bank: { verdict: Verdict; count: number; digest: Hex; damaged: number[] };
  timing: { verdict: Verdict; requestedAt: number };
  draw: { verdict: Verdict; seed: bigint; drawnCount: number; contractAgrees: boolean };
  paper: { verdict: Verdict; replaced: number };
  delivery: { verdict: Verdict; delivered: number; total: number };
  secrecy: { verdict: Verdict; firstRevealAt: number | null };
  questions: { verdict: Verdict; revealed: number; total: number; wrong: number[] };
  paperText: AuditedQuestion[];
  allPassed: boolean;
}

const sameList = (a: number[], b: number[]): boolean => a.length === b.length && a.every((value, i) => value === b[i]);

export async function audit(state: ExamState, evidence: Evidence): Promise<Audit> {
  const drawnPhase = state.phase === PHASE.Drawn;

  // 1. The bank: every stored text hashes to its fingerprint, and the
  //    fingerprints chain up to the bank's fingerprint.
  const damaged = state.questions.filter((q) => fingerprint(q.ciphertext) !== q.cipherHash).map((q) => q.id);
  const digest = bankDigestOf(state.questions);
  const bankOk = damaged.length === 0 && digest === state.bankDigest;
  const bank = {
    verdict: (!bankOk ? "fail" : state.phase === PHASE.Setup ? "pending" : "pass") as Verdict,
    count: state.questions.length,
    digest,
    damaged,
  };

  // 2. The draw was not asked for before the start time.
  const timing = {
    verdict: (evidence.drawRequestedAt === 0 ? "pending" : evidence.drawRequestedAt >= state.releaseTime ? "pass" : "fail") as Verdict,
    requestedAt: evidence.drawRequestedAt,
  };

  // 3. The draw is what the seed dictates.
  let drawOk = false;
  if (drawnPhase) {
    drawOk = state.boxes.every((box) => {
      const pool = state.questions.filter((q) => q.box === box.index).map((q) => q.id);
      const expected = selectFromSeed(state.drawSeed, box.index, pool, box.pickCount + box.spareCount);
      return sameList(expected, evidence.drawn[box.index] ?? []);
    });
  }
  const draw = {
    verdict: (!drawnPhase ? "pending" : drawOk && state.drawVerified ? "pass" : "fail") as Verdict,
    seed: state.drawSeed,
    drawnCount: evidence.drawn.reduce((sum, ids) => sum + ids.length, 0),
    contractAgrees: state.drawVerified,
  };

  // 4. The paper is that draw, changed only by spares taken in order.
  let paperOk = false;
  if (drawnPhase) {
    const expected = paperFrom(evidence.drawn, state.boxes.map((box) => box.pickCount), evidence.replacements);
    paperOk = expected !== null && sameList(expected.flat(), state.paper.map((slot) => slot.id));
  }
  const paper = {
    verdict: (!drawnPhase ? "pending" : paperOk ? "pass" : "fail") as Verdict,
    replaced: evidence.replacements.length,
  };

  // 5. Every paper question reached the centres while the exam was on. Keys
  //    can only be posted before the end, so a missing one means candidates
  //    sat without that question.
  const delivered = state.paper.filter((slot) => slot.keysPosted).length;
  const over = state.chainTime >= state.endTime;
  const delivery = {
    verdict: (!drawnPhase
      ? "pending"
      : delivered === state.paper.length && state.paper.length > 0
        ? "pass"
        : over
          ? "fail"
          : "pending") as Verdict,
    delivered,
    total: state.paper.length,
  };

  // 6. No bare key appeared before the exam ended.
  const secrecy = {
    verdict: (evidence.firstRevealAt === null ? "pending" : evidence.firstRevealAt >= state.endTime ? "pass" : "fail") as Verdict,
    firstRevealAt: evidence.firstRevealAt,
  };

  // 7. Every paper question opens with its public key into the sealed text.
  const paperText: AuditedQuestion[] = await Promise.all(
    state.paper.map(async (slot): Promise<AuditedQuestion> => {
      const base = { id: slot.id, box: slot.box, slot: slot.slot };
      const question = state.questions.find((q) => q.id === slot.id);
      const key = state.revealedKeys[slot.id];
      if (!key) return { ...base, text: null, matches: null };
      if (!question || fingerprint(key) !== question.keyHash || fingerprint(question.ciphertext) !== question.cipherHash) {
        return { ...base, text: null, matches: false };
      }
      try {
        return { ...base, text: await decryptQuestion(question.ciphertext, key), matches: true };
      } catch {
        return { ...base, text: null, matches: false };
      }
    }),
  );
  const wrong = paperText.filter((q) => q.matches === false).map((q) => q.id);
  const revealedCount = paperText.filter((q) => q.matches !== null).length;
  const questions = {
    verdict: (wrong.length > 0 ? "fail" : drawnPhase && revealedCount === paperText.length && paperText.length > 0 ? "pass" : "pending") as Verdict,
    revealed: revealedCount,
    total: paperText.length,
    wrong,
  };

  const verdicts = [bank.verdict, timing.verdict, draw.verdict, paper.verdict, delivery.verdict, secrecy.verdict, questions.verdict];
  return { bank, timing, draw, paper, delivery, secrecy, questions, paperText, allPassed: verdicts.every((v) => v === "pass") };
}
