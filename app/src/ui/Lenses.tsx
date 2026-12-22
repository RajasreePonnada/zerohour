// One question, four views: what the board, the question's own setter, a centre
// and the public can each see of the same question at this moment.

import type { Address } from "viem";
import { decryptQuestion, fingerprint, questionKeyFor, unlockKey } from "../lib/crypto.ts";
import type { CentreKeyPair } from "../lib/crypto.ts";
import { PHASE } from "../lib/zerohour.ts";
import type { BankQuestion, ExamState } from "../lib/zerohour.ts";
import type { SetterRole } from "./story.ts";
import type { SetterSeeds } from "./StoryBar.tsx";

/// The question the four views follow: the paper's first question once there
/// is a paper, and before that the newest question in the bank.
export function followedQuestion(state: ExamState): BankQuestion | null {
  const first = state.paper[0];
  if (first) return state.questions.find((candidate) => candidate.id === first.id) ?? null;
  return state.questions[state.questions.length - 1] ?? null;
}

/// What each role can read of the followed question right now; null where it can't.
export interface LensTexts {
  id: number;
  author: string | null;
  centre: string | null;
  public: string | null;
}

export async function readLens(
  state: ExamState,
  centre: Address,
  centreKeys: CentreKeyPair | null,
  seeds: SetterSeeds | null,
  roleOf: (address: Address) => SetterRole | null,
): Promise<LensTexts | null> {
  const question = followedQuestion(state);
  if (!question) return null;
  const open = async (key: Uint8Array): Promise<string | null> =>
    fingerprint(key) === question.keyHash ? decryptQuestion(question.ciphertext, key).catch(() => null) : null;

  const role = roleOf(question.setter);
  const author = role && seeds ? await open(questionKeyFor(seeds[role], question.ciphertext)) : null;
  const posted = state.lockedKeys.find((key) => key.id === question.id && key.centre.toLowerCase() === centre.toLowerCase());
  const centreText = posted && centreKeys ? await unlockKey(posted.lockedKey, centreKeys).then(open, () => null) : null;
  const revealed = state.revealedKeys[question.id];
  return { id: question.id, author, centre: centreText, public: revealed ? await open(revealed) : null };
}

export interface LensesProps {
  state: ExamState;
  texts: LensTexts | null;
}

function Padlock() {
  return (
    <svg className="padlock" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 10V7a5 5 0 0 1 10 0v3" fill="none" stroke="currentColor" strokeWidth="2.2" />
      <rect x="4" y="10" width="16" height="11" rx="2" fill="currentColor" />
    </svg>
  );
}

function Shut({ text }: { text: string }) {
  return (
    <p className="lens-shut">
      <Padlock />
      {text}
    </p>
  );
}

function Open({ text, tag }: { text: string; tag: string }) {
  return (
    <>
      <p className="q-text">{text}</p>
      <p className="lens-tag">{tag}</p>
    </>
  );
}

export function Lenses({ state, texts }: LensesProps) {
  const question = followedQuestion(state);
  const slot = question ? (state.paper.find((candidate) => candidate.id === question.id) ?? null) : null;
  // Texts read for an earlier question are not shown against this one.
  const current = texts && question && texts.id === question.id ? texts : null;
  if (!question) return null;

  const number = slot ? state.paper.indexOf(slot) + 1 : null;
  const drawn = state.phase === PHASE.Drawn;
  const shown = (role: string, open: string | null, shut: string, tag: string) => (
    <article className="lens" data-role={role}>
      <h3>{LENS_NAMES[role]}</h3>
      <div className="lens-body" key={open ? "open" : "shut"}>
        {open ? <Open text={open} tag={tag} /> : <Shut text={shut} />}
      </div>
    </article>
  );

  return (
    <div className="lenses">
      <p className="lenses-head">{number !== null ? `Who can read question ${number}?` : "Who can read this question?"}</p>
      <div className="lens-row">
        {shown("board", current?.public ?? null, "Can't read it", "Public now")}
        {shown("setter", current?.author ?? null, "…", "Wrote it")}
        {shown("centre", current?.centre ?? null, !drawn ? "No paper yet" : number === null ? "Not on the paper" : "Key not here yet", "Own key")}
        {shown("public", current?.public ?? null, "Scrambled", "Matches the seal")}
      </div>
    </div>
  );
}

const LENS_NAMES: Record<string, string> = { board: "Exam board", setter: "Its setter", centre: "Centre", public: "Public" };
