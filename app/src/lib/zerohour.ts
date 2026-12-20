// Everything the app does with the ZeroHour contract: reading the exam's
// state and the actions each role can take. The pages are thin wrappers
// around this file, and the end-to-end script runs the same functions.

import type { Account, Address, Hex, PublicClient } from "viem";
import { mockRandomnessAbi, zeroHourAbi } from "../abi/contracts.ts";
import { isLocal, walletClientFor } from "./chain.ts";
import type { Deployment } from "./chain.ts";
import { decryptQuestion, encryptQuestion, fingerprint, fromHex, lockKey, questionKeyFor, toHex, unlockKey } from "./crypto.ts";
import type { CentreKeyPair } from "./crypto.ts";
import { usingPublicTestAccounts } from "./demo.ts";

export const PHASE = { Setup: 0, Sealed: 1, DrawRequested: 2, SeedReady: 3, Drawn: 4 } as const;
export const PHASE_NAMES = ["Setup", "Sealed", "Draw requested", "Seed ready", "Paper drawn"] as const;
export const DIFFICULTY_NAMES = ["", "Easy", "Medium", "Hard"] as const;
export const STATUS = { Banked: 0, Picked: 1, Spare: 2, Replaced: 3 } as const;

export interface BoxInfo {
  index: number;
  subject: string;
  difficulty: number;
  minutesX10: number;
  pickCount: number;
  spareCount: number;
  size: number; // questions currently in the bank for this box
  needed: number; // questions the box must hold before the bank can be sealed
  sparesUsed: number; // spares already brought in to replace late questions
}

export interface BankQuestion {
  id: number;
  setter: Address;
  box: number;
  chapter: string;
  ciphertext: Uint8Array;
  cipherHash: Hex;
  keyHash: Hex;
}

export interface PaperSlot {
  id: number;
  box: number;
  slot: number;
  setter: Address;
  keysPosted: boolean;
  revealed: boolean;
  flags: number;
  keyDeadline: number;
  spare: boolean; // brought in to replace a late question
}

export interface CentreInfo {
  address: Address;
  publicKey: Uint8Array;
}

export interface LockedKey {
  id: number;
  centre: Address;
  lockedKey: Uint8Array;
}

export interface ExamState {
  phase: number;
  chainTime: number;
  releaseTime: number;
  endTime: number;
  durationMinutes: number;
  bankMultiple: number;
  keyWindow: number;
  flagThreshold: number;
  boxes: BoxInfo[];
  centres: CentreInfo[];
  questions: BankQuestion[]; // every question in the bank, by id
  bankDigest: Hex;
  drawSeed: bigint;
  drawRequestId: bigint;
  paper: PaperSlot[];
  lockedKeys: LockedKey[];
  revealedKeys: Record<number, Uint8Array>;
  fullyRevealed: boolean;
  drawVerified: boolean;
}

export interface OpenedQuestion {
  id: number;
  box: number;
  slot: number;
  status: "waiting" | "ok" | "bad-key";
  text: string | null;
  key: Uint8Array | null;
}

export interface Context {
  deployment: Deployment;
  client: PublicClient;
}

const sameAddress = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase();

// ------------------------------------------------------------------ reading

export async function loadExam(ctx: Context): Promise<ExamState> {
  const { client } = ctx;
  const zh = { address: ctx.deployment.zeroHour, abi: zeroHourAbi } as const;
  const read = client.readContract;

  const [phase, releaseTime, endTime, durationMinutes, bankMultiple, keyWindow, flagThreshold] = await Promise.all([
    read({ ...zh, functionName: "phase" }),
    read({ ...zh, functionName: "releaseTime" }),
    read({ ...zh, functionName: "endTime" }),
    read({ ...zh, functionName: "durationMinutes" }),
    read({ ...zh, functionName: "bankMultiple" }),
    read({ ...zh, functionName: "keyWindow" }),
    read({ ...zh, functionName: "flagThreshold" }),
  ]);
  const [boxCount, centreAddresses, bankDigest, drawSeed, drawRequestId, block] = await Promise.all([
    read({ ...zh, functionName: "boxCount" }),
    read({ ...zh, functionName: "getCentres" }),
    read({ ...zh, functionName: "bankDigest" }),
    read({ ...zh, functionName: "drawSeed" }),
    read({ ...zh, functionName: "drawRequestId" }),
    client.getBlock(),
  ]);

  const boxes: BoxInfo[] = await Promise.all(
    Array.from({ length: Number(boxCount) }, async (_, index) => {
      const [box, size, sparesUsed] = await Promise.all([
        read({ ...zh, functionName: "getBox", args: [index] }),
        read({ ...zh, functionName: "boxSize", args: [index] }),
        read({ ...zh, functionName: "sparesUsed", args: [index] }),
      ]);
      return {
        index,
        subject: box.subject,
        difficulty: box.difficulty,
        minutesX10: box.minutesX10,
        pickCount: box.pickCount,
        spareCount: box.spareCount,
        size: Number(size),
        needed: Math.max(box.pickCount * bankMultiple, box.pickCount + box.spareCount),
        sparesUsed: Number(sparesUsed),
      };
    }),
  );

  const centres: CentreInfo[] = await Promise.all(
    centreAddresses.map(async (address) => ({
      address,
      publicKey: fromHex(await read({ ...zh, functionName: "centrePublicKey", args: [address] })),
    })),
  );

  const fromBlock = BigInt(ctx.deployment.fromBlock ?? 0);
  const [submitted, locked, revealed, replaced] = await Promise.all([
    client.getContractEvents({ ...zh, eventName: "QuestionSubmitted", fromBlock, strict: true }),
    client.getContractEvents({ ...zh, eventName: "LockedKeyPosted", fromBlock, strict: true }),
    client.getContractEvents({ ...zh, eventName: "KeyRevealed", fromBlock, strict: true }),
    client.getContractEvents({ ...zh, eventName: "QuestionReplaced", fromBlock, strict: true }),
  ]);
  const spares = new Set(replaced.map((log) => log.args.newId));

  const questions: BankQuestion[] = submitted
    .map((log) => ({
      id: log.args.id,
      setter: log.args.setter,
      box: log.args.box,
      chapter: log.args.chapter,
      ciphertext: fromHex(log.args.ciphertext),
      cipherHash: log.args.cipherHash,
      keyHash: log.args.keyHash,
    }))
    .sort((a, b) => a.id - b.id);

  const lockedKeys: LockedKey[] = locked.map((log) => ({
    id: log.args.id,
    centre: log.args.centre,
    lockedKey: fromHex(log.args.lockedKey),
  }));

  const revealedKeys: Record<number, Uint8Array> = {};
  for (const log of revealed) revealedKeys[log.args.id] = fromHex(log.args.key);

  let paper: PaperSlot[] = [];
  let fullyRevealed = false;
  let drawVerified = false;
  if (phase === PHASE.Drawn) {
    const [ids, revealedAll, verified] = await Promise.all([
      read({ ...zh, functionName: "getPaper" }),
      read({ ...zh, functionName: "isFullyRevealed" }),
      read({ ...zh, functionName: "verifyDraw" }),
    ]);
    fullyRevealed = revealedAll;
    drawVerified = verified;
    const details = await Promise.all(ids.map((id) => read({ ...zh, functionName: "getQuestion", args: [id] })));
    let cursor = 0;
    for (const box of boxes) {
      for (let slot = 0; slot < box.pickCount; slot++, cursor++) {
        const q = details[cursor];
        paper.push({
          id: ids[cursor],
          box: box.index,
          slot,
          setter: q.setter,
          keysPosted: q.keysPosted,
          revealed: q.revealed,
          flags: q.flags,
          keyDeadline: Number(q.keyDeadline),
          spare: spares.has(ids[cursor]),
        });
      }
    }
  }

  return {
    phase,
    chainTime: Number(block.timestamp),
    releaseTime: Number(releaseTime),
    endTime: Number(endTime),
    durationMinutes,
    bankMultiple,
    keyWindow,
    flagThreshold,
    boxes,
    centres,
    questions,
    bankDigest,
    drawSeed,
    drawRequestId,
    paper,
    lockedKeys,
    revealedKeys,
    fullyRevealed,
    drawVerified,
  };
}

export async function hasSetterRole(ctx: Context, who: Address): Promise<boolean> {
  const zh = { address: ctx.deployment.zeroHour, abi: zeroHourAbi } as const;
  const role = await ctx.client.readContract({ ...zh, functionName: "SETTER_ROLE" });
  return ctx.client.readContract({ ...zh, functionName: "hasRole", args: [role, who] });
}

/// True when every box holds enough questions and a centre is registered.
export function readyToSeal(state: ExamState): boolean {
  return (
    state.phase === PHASE.Setup &&
    state.centres.length > 0 &&
    state.boxes.length > 0 &&
    state.boxes.every((box) => box.size >= box.needed)
  );
}

/// Where the exam stands for a person looking at it, given the chain's clock.
export type Stage =
  | "open"
  | "lapsed"
  | "sealed"
  | "zero-hour"
  | "missed"
  | "drawing"
  | "exam"
  | "revealing"
  | "revealed";

export function stageOf(state: ExamState, now: number): Stage {
  if (state.phase === PHASE.Setup) return now >= state.releaseTime ? "lapsed" : "open";
  if (state.phase === PHASE.Sealed) {
    if (now >= state.endTime) return "missed";
    return now >= state.releaseTime ? "zero-hour" : "sealed";
  }
  if (state.phase !== PHASE.Drawn) return "drawing";
  if (state.fullyRevealed) return "revealed";
  return now >= state.endTime ? "revealing" : "exam";
}

/// Minutes of work the blueprint adds up to.
export function paperMinutes(state: ExamState): number {
  return state.boxes.reduce((sum, box) => sum + box.pickCount * box.minutesX10, 0) / 10;
}

// ---------------------------------------------------------------- sending

async function send(ctx: Context, account: Account, request: Record<string, unknown>): Promise<Hex> {
  if (!isLocal(ctx.deployment) && usingPublicTestAccounts()) {
    throw new Error("The local chain's public test accounts must not be used on a public network.");
  }
  const wallet = walletClientFor(ctx.deployment, account);
  const hash = await wallet.writeContract({
    address: ctx.deployment.zeroHour,
    abi: zeroHourAbi,
    ...request,
  } as never);
  const receipt = await ctx.client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction was reverted");
  return hash;
}

// ------------------------------------------------------------------- board

export function registerCentre(ctx: Context, board: Account, centre: Address, publicKey: Uint8Array): Promise<Hex> {
  return send(ctx, board, { functionName: "registerCentre", args: [centre, toHex(publicKey)] });
}

export function sealBank(ctx: Context, board: Account): Promise<Hex> {
  return send(ctx, board, { functionName: "sealBank" });
}

// ------------------------------------------------------------------ setter

export interface NewQuestion {
  box: number;
  chapter: string;
  text: string;
}

export interface SubmittedQuestion {
  hash: Hex;
  cipherHash: Hex;
  keyHash: Hex;
  ciphertextBytes: number;
}

/// Encrypts a question in this process and submits it. Only the encrypted
/// text and the two fingerprints leave the setter.
export async function submitQuestion(
  ctx: Context,
  setter: Account,
  setterSeed: Uint8Array,
  question: NewQuestion,
): Promise<SubmittedQuestion> {
  const encrypted = await encryptQuestion(setterSeed, question.text);
  const hash = await send(ctx, setter, {
    functionName: "submitQuestion",
    args: [question.box, encrypted.keyHash, question.chapter, toHex(encrypted.ciphertext)],
  });
  return {
    hash,
    cipherHash: encrypted.cipherHash,
    keyHash: encrypted.keyHash,
    ciphertextBytes: encrypted.ciphertext.length,
  };
}

/// The setter's own questions, decrypted with keys re-derived from their seed.
export interface OwnQuestion {
  question: BankQuestion;
  text: string;
}

export async function myQuestions(state: ExamState, setter: Address, setterSeed: Uint8Array): Promise<OwnQuestion[]> {
  const mine = state.questions.filter((q) => sameAddress(q.setter, setter));
  return Promise.all(
    mine.map(async (question) => ({
      question,
      text: await decryptQuestion(question.ciphertext, questionKeyFor(setterSeed, question.ciphertext)),
    })),
  );
}

/// This setter's questions that are on the paper.
export function myPaperSlots(state: ExamState, setter: Address): PaperSlot[] {
  return state.paper.filter((slot) => sameAddress(slot.setter, setter));
}

/// True while a late question in this box can still be swapped for a spare.
export function spareLeft(state: ExamState, box: number): boolean {
  const info = state.boxes[box];
  return info !== undefined && info.sparesUsed < info.spareCount;
}

/// Paper questions whose keys this setter can make public after the exam.
/// That includes keys that never reached the centres: the contract still
/// accepts them after the end, so the public can check those questions too.
export function revealsOwed(state: ExamState, setter: Address): PaperSlot[] {
  return myPaperSlots(state, setter).filter((slot) => !slot.revealed);
}

/// Paper questions this setter still has to post locked keys for.
export function keysOwed(state: ExamState, setter: Address): PaperSlot[] {
  return state.paper.filter((slot) => sameAddress(slot.setter, setter) && !slot.keysPosted);
}

/// Locks one picked question's key for every centre and posts the locked copies.
export async function postLockedKeys(ctx: Context, setter: Account, setterSeed: Uint8Array, state: ExamState, id: number): Promise<Hex> {
  const question = state.questions.find((q) => q.id === id);
  if (!question) throw new Error(`Question ${id} is not in the bank`);
  const key = questionKeyFor(setterSeed, question.ciphertext);
  if (fingerprint(key) !== question.keyHash) throw new Error("This account's key does not match the question");
  const locked: Hex[] = [];
  for (const centre of state.centres) locked.push(toHex(await lockKey(key, centre.publicKey)));
  return send(ctx, setter, { functionName: "postLockedKeys", args: [id, locked] });
}

/// After the exam: publishes the bare key of one of the setter's paper questions.
export function revealOwnKey(ctx: Context, setter: Account, setterSeed: Uint8Array, state: ExamState, id: number): Promise<Hex> {
  const question = state.questions.find((q) => q.id === id);
  if (!question) throw new Error(`Question ${id} is not in the bank`);
  return revealKey(ctx, setter, id, questionKeyFor(setterSeed, question.ciphertext));
}

// -------------------------------------------------------------------- draw

export function requestDraw(ctx: Context, anyone: Account): Promise<Hex> {
  return send(ctx, anyone, { functionName: "requestDraw" });
}

export function drawPaper(ctx: Context, anyone: Account): Promise<Hex> {
  return send(ctx, anyone, { functionName: "drawPaper" });
}

/// LOCAL chain only: plays the part of the randomness service.
export async function deliverLocalRandomness(ctx: Context, anyone: Account, requestId: bigint): Promise<Hex> {
  const randomness = ctx.deployment.randomness;
  if (!randomness) throw new Error("This deployment uses a real randomness service");
  const seed = BigInt(toHex(crypto.getRandomValues(new Uint8Array(32))));
  const wallet = walletClientFor(ctx.deployment, anyone);
  const hash = await wallet.writeContract({
    address: randomness,
    abi: mockRandomnessAbi,
    functionName: "fulfill",
    args: [requestId, seed],
  } as never);
  const receipt = await ctx.client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction was reverted");
  return hash;
}

export type DrawStep = "requesting" | "waiting" | "drawing";

/// Takes the draw from wherever it stands to a drawn paper: asks for the
/// random number, waits for it (on the local chain, supplies it) and draws.
export async function completeDraw(ctx: Context, anyone: Account, onStep: (step: DrawStep) => void = () => {}): Promise<void> {
  const zh = { address: ctx.deployment.zeroHour, abi: zeroHourAbi } as const;
  const phaseNow = (): Promise<number> => ctx.client.readContract({ ...zh, functionName: "phase" });

  let phase = await phaseNow();
  if (phase === PHASE.Setup) throw new Error("The bank has to be sealed before the paper can be drawn.");
  if (phase === PHASE.Sealed) {
    onStep("requesting");
    try {
      await requestDraw(ctx, anyone);
    } catch (error) {
      // A refusal that isn't one of ZeroHour's own comes from the randomness service.
      if (ctx.deployment.randomness || refusalName(error) !== null) throw error;
      throw new Error(
        "The randomness service refused the request. Check that the adapter is added as a consumer on the Chainlink subscription and that the subscription has funds.",
      );
    }
    phase = await phaseNow();
  }
  if (phase === PHASE.DrawRequested) {
    onStep("waiting");
    if (ctx.deployment.randomness) {
      const requestId = await ctx.client.readContract({ ...zh, functionName: "drawRequestId" });
      await deliverLocalRandomness(ctx, anyone, requestId);
      phase = await phaseNow();
    } else {
      for (let attempt = 0; attempt < 90 && phase === PHASE.DrawRequested; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        phase = await phaseNow();
      }
      if (phase === PHASE.DrawRequested) {
        throw new Error("The random number hasn't arrived yet. Try again in a minute.");
      }
    }
  }
  if (phase === PHASE.SeedReady) {
    onStep("drawing");
    await drawPaper(ctx, anyone);
  }
}

// ------------------------------------------------------------------ centre

/// Opens the paper as one centre: unlocks each key, checks it against the
/// onchain fingerprint and decrypts the question.
export async function openPaper(state: ExamState, centre: Address, keys: CentreKeyPair): Promise<OpenedQuestion[]> {
  return Promise.all(
    state.paper.map(async (slot): Promise<OpenedQuestion> => {
      const base = { id: slot.id, box: slot.box, slot: slot.slot };
      const posted = state.lockedKeys.find((k) => k.id === slot.id && sameAddress(k.centre, centre));
      const question = state.questions.find((q) => q.id === slot.id);
      if (!posted || !question) return { ...base, status: "waiting", text: null, key: null };
      try {
        const key = await unlockKey(posted.lockedKey, keys);
        if (fingerprint(key) !== question.keyHash) return { ...base, status: "bad-key", text: null, key: null };
        return { ...base, status: "ok", text: await decryptQuestion(question.ciphertext, key), key };
      } catch {
        return { ...base, status: "bad-key", text: null, key: null };
      }
    }),
  );
}

export function flagBadKey(ctx: Context, centre: Account, id: number): Promise<Hex> {
  return send(ctx, centre, { functionName: "flagBadKey", args: [id] });
}

export function replaceNoShow(ctx: Context, anyone: Account, box: number, slot: number): Promise<Hex> {
  return send(ctx, anyone, { functionName: "replaceNoShow", args: [box, slot] });
}

// ------------------------------------------------------------------ public

export function revealKey(ctx: Context, anyone: Account, id: number, key: Uint8Array): Promise<Hex> {
  return send(ctx, anyone, { functionName: "revealKey", args: [id, toHex(key)] });
}

export interface VerifiedQuestion {
  id: number;
  box: number;
  matchesBank: boolean; // the contract confirms the text and key match the sealed fingerprints
  text: string | null;
}

/// What anyone can check once keys are revealed: each paper question against
/// the sealed bank, using only public data.
export async function verifyPaper(ctx: Context, state: ExamState): Promise<VerifiedQuestion[]> {
  const zh = { address: ctx.deployment.zeroHour, abi: zeroHourAbi } as const;
  return Promise.all(
    state.paper.map(async (slot): Promise<VerifiedQuestion> => {
      const question = state.questions.find((q) => q.id === slot.id);
      const key = state.revealedKeys[slot.id];
      if (!question || !key) return { id: slot.id, box: slot.box, matchesBank: false, text: null };
      const matchesBank = await ctx.client.readContract({
        ...zh,
        functionName: "verifyQuestion",
        args: [slot.id, toHex(question.ciphertext), toHex(key)],
      });
      let text: string | null = null;
      try {
        text = await decryptQuestion(question.ciphertext, key);
      } catch {
        text = null;
      }
      return { id: slot.id, box: slot.box, matchesBank, text };
    }),
  );
}

// ------------------------------------------------------------------ errors

const REASONS: Record<string, string> = {
  WrongPhase: "That step isn't available at this stage of the exam.",
  TooEarly: "It's too early for that. The contract only allows it from the set time.",
  SealTooLate: "The release time has passed, so the bank can no longer be sealed.",
  BoxTooSmall: "A box doesn't hold enough questions yet.",
  NoCentres: "Register at least one centre first.",
  DuplicateQuestion: "This exact question has already been submitted.",
  NotQuestionSetter: "Only the setter who wrote this question can do that.",
  NotOnPaper: "That question isn't on the paper.",
  KeysAlreadyPosted: "Locked keys were already posted for this question.",
  KeysNotPosted: "No keys have been posted for this question yet.",
  DeadlineNotPassed: "The setter still has time to post the keys.",
  NoSpareLeft: "No spare question is left in this box.",
  NotACentre: "Only a registered centre can do that.",
  AlreadyFlagged: "This centre has already flagged that key.",
  WrongKey: "That key doesn't match the question's fingerprint.",
  AlreadyRevealed: "That key has already been revealed.",
  ExamEnded: "The exam has ended.",
  CentreAlreadyRegistered: "That centre is already registered.",
  AccessControlUnauthorizedAccount: "This account doesn't have permission for that.",
};

/// The name of the contract's own refusal behind a failed call, if there is one.
export function refusalName(error: unknown): string | null {
  let current = error as { cause?: unknown; data?: { errorName?: string } } | undefined;
  for (let depth = 0; current && depth < 6; depth++) {
    const name = current.data?.errorName;
    if (name) return name;
    current = current.cause as typeof current;
  }
  return null;
}

/// Turns a failed call into one plain sentence.
export function explain(error: unknown): string {
  const name = refusalName(error);
  if (name) return REASONS[name] ?? `The contract refused: ${name}.`;
  const top = error as { shortMessage?: string; message?: string };
  return top.shortMessage ?? top.message ?? "Something went wrong.";
}
