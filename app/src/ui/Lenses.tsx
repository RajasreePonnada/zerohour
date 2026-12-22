// One question, four views: what the board, the question's own setter, a centre
// and the public can each see of the same question at this moment.

import type { Address } from "viem";
import { decryptQuestion, fingerprint, questionKeyFor, toHex, unlockKey } from "../lib/crypto.ts";
import type { CentreKeyPair } from "../lib/crypto.ts";
import { PHASE } from "../lib/zerohour.ts";
import type { BankQuestion, ExamState } from "../lib/zerohour.ts";
import { boxName } from "./BoardView.tsx";
import { minutesText } from "./format.ts";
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
  now: number;
  centreName: string;
  texts: LensTexts | null;
  nameOf: (address: string) => string;
}

function Locked({ text }: { text: string }) {
  return (
    <p className="lens-locked">
      <span className="lock-bar" aria-hidden="true" />
      {text}
    </p>
  );
}

export function Lenses({ state, now, centreName, texts, nameOf }: LensesProps) {
  const question = followedQuestion(state);
  const slot = question ? (state.paper.find((candidate) => candidate.id === question.id) ?? null) : null;
  // Texts read for an earlier question are not shown against this one.
  const current = texts && question && texts.id === question.id ? texts : null;
  const authorText = current?.author ?? null;
  const centreText = current?.centre ?? null;
  const publicText = current?.public ?? null;

  if (!question) return null;

  const box = state.boxes[question.box];
  const author = nameOf(question.setter);
  const number = slot ? state.paper.indexOf(slot) + 1 : null;
  const drawn = state.phase === PHASE.Drawn;
  const over = now >= state.endTime;
  const sealed = state.phase >= PHASE.Sealed;
  const ciphertext = toHex(question.ciphertext);

  return (
    <div className="lenses">
      <p className="lenses-head">
        <strong>One question, four views</strong>
        <span>
          Bank question no. {question.id}
          {number !== null ? `, question ${number} on the paper` : ", the newest in the bank"}
        </span>
      </p>
      <div className="lens-row">
        <article className="lens" data-role="board">
          <h3>Exam board</h3>
          <div className="lens-body">
            <p className="lens-label">
              {box ? `${boxName(box)}, ${minutesText(box.minutesX10)} min` : "Unknown box"}. {question.chapter}. By {author}.
            </p>
            <p className="lens-note">
              {number !== null
                ? slot?.keysPosted
                  ? `On the paper. Keys with the centres.`
                  : `On the paper. Keys not here yet.`
                : drawn
                  ? "Not on the paper."
                  : sealed
                    ? "Sealed in the bank."
                    : "In the bank."}
            </p>
            {publicText ? <p className="lens-note ok">Public now, like every other key.</p> : <Locked text="Can't read it" />}
          </div>
        </article>

        <article className="lens" data-role="setter">
          <h3>{author}, who wrote it</h3>
          <div className="lens-body">
            {authorText ? <p className="q-text">{authorText}</p> : <Locked text="Rebuilding the key…" />}
            <p className="lens-note">Can always read it: the key comes from {author}'s own wallet.</p>
          </div>
        </article>

        <article className="lens" data-role="centre">
          <h3>{centreName}</h3>
          <div className="lens-body" key={centreText ? "open" : "shut"}>
            {centreText ? (
              <>
                <p className="q-text">{centreText}</p>
                <p className="lens-note ok">Opened with {centreName}'s own key.</p>
              </>
            ) : (
              <Locked
                text={
                  !drawn
                    ? "No paper exists yet."
                    : number === null
                      ? "Not on the paper."
                      : "Locked until the setter's key arrives."
                }
              />
            )}
          </div>
        </article>

        <article className="lens" data-role="public">
          <h3>Public</h3>
          <div className="lens-body" key={publicText ? "open" : "shut"}>
            {publicText ? (
              <>
                <p className="q-text">{publicText}</p>
                <p className="lens-note ok">Key matches the fingerprint sealed in the bank.</p>
              </>
            ) : (
              <>
                <p className="lens-hex" aria-label="Encrypted question">
                  {ciphertext}
                </p>
                <p className="lens-note">{drawn && !over ? "Still scrambled during the exam." : "Scrambled until the exam ends."}</p>
              </>
            )}
          </div>
        </article>
      </div>
    </div>
  );
}
