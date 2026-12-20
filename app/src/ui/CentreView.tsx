// What an exam centre sees and does: nothing until the paper is drawn, then
// the paper itself, opened with the centre's own key.

import { PHASE, spareLeft } from "../lib/zerohour.ts";
import { boxName } from "./BoardView.tsx";
import type { ExamState, OpenedQuestion, PaperSlot } from "../lib/zerohour.ts";
import { clock, count, minutesText, shortHex } from "./format.ts";

export interface CentreViewProps {
  state: ExamState;
  now: number;
  name: string;
  nameOf: (address: string) => string;
  registeredKey: string | null; // the public key the board registered for this centre
  keyMatches: boolean | null; // null while this browser is still rebuilding its key pair
  opened: OpenedQuestion[] | null; // null while this browser is still opening the paper
  busy: string | null;
  local: boolean;
  onFlag: (id: number) => void;
  onReplace: (box: number, slot: number) => void;
  onReveal: () => void;
  onSkipTo: (timestamp: number) => void;
}

export function CentreView(props: CentreViewProps) {
  const { state, name, registeredKey, keyMatches } = props;

  return (
    <>

      <section className="part">
        <h2>Paper</h2>
        <div className="part-body">{state.phase === PHASE.Drawn ? <Paper {...props} /> : <NoPaperYet state={state} />}</div>
      </section>

      <section className="part">
        <h2>This centre</h2>
        <div className="part-body">
          {registeredKey === null ? (
            <p className="short">{name} isn't registered for this exam, so no key will be locked for it.</p>
          ) : (
            <>
              <p className="lede">
                {name} holds a private key that never leaves this browser. The board registered the matching public
                key, and setters lock each question key to it.
              </p>
              <dl className="facts">
                <dt>Registered public key</dt>
                <dd className="hex">{shortHex(registeredKey, 10, 8)}</dd>
                <dt>This browser's key</dt>
                <dd className={keyMatches === false ? "short" : undefined}>
                  {keyMatches === null ? "Rebuilding…" : keyMatches ? "Matches" : "Doesn't match the registered key"}
                </dd>
              </dl>
            </>
          )}
        </div>
      </section>
    </>
  );
}

function NoPaperYet({ state }: { state: ExamState }) {
  return (
    <p className="empty">
      There is no paper to open
      {state.phase === PHASE.Setup ? ", and the bank isn't sealed yet" : ""}. It is drawn from the sealed bank when the
      exam starts, not before, so there is nothing here that could leak.
    </p>
  );
}

function Paper({ state, now, name, nameOf, opened, busy, local, onFlag, onReplace, onReveal, onSkipTo }: CentreViewProps) {
  const over = now >= state.endTime;
  const subjects = [...new Set(state.boxes.map((box) => box.subject))].join(" and ");
  const slotOf = (question: OpenedQuestion): PaperSlot | undefined =>
    state.paper.find((slot) => slot.box === question.box && slot.slot === question.slot);

  if (opened === null) return <p className="empty">Opening the paper with this centre's key…</p>;

  const readable = opened.filter((question) => question.status === "ok");
  const toReveal = readable.filter((question) => !state.revealedKeys[question.id]);
  const nextDeadline = opened
    .filter((question) => question.status === "waiting")
    .map((question) => slotOf(question)?.keyDeadline ?? 0)
    .filter((deadline) => deadline >= now)
    .sort((a, b) => a - b)[0];
  // The questions (by their number on the paper) that skipping would make late.
  const madeLate = opened
    .map((question, index) => ({ question, number: index + 1 }))
    .filter(({ question }) => question.status === "waiting" && slotOf(question)?.keyDeadline === nextDeadline)
    .map(({ number }) => number);
  const spareInPlay = state.boxes.some((box) => box.sparesUsed > 0);
  // Says why a late question can't get a spare: spares belong to a box, and
  // the box's spares already sit elsewhere on the paper.
  const noSpareReason = (question: OpenedQuestion): string => {
    const info = state.boxes[question.box];
    const label = info ? boxName(info) : "this box";
    const takers = opened
      .map((other, index) => ({ other, number: index + 1 }))
      .filter(({ other }) => other !== question && other.box === question.box && slotOf(other)?.spare)
      .map(({ number }) => number);
    if (takers.length === 0) return `${label} has no spare left.`;
    if (info?.spareCount === 1) return `${label} has only one spare, and it is already question ${takers[0]}.`;
    return `All ${label} spares are in use, as ${questionList(takers)}.`;
  };
  const questionList = (numbers: number[]): string =>
    numbers.length === 1
      ? `question ${numbers[0]}`
      : `questions ${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`;

  return (
    <>
      <p className="lede">
        {readable.length === opened.length
          ? `All ${opened.length} questions are open. Each key was checked against the fingerprint sealed in the bank.`
          : `${readable.length} of ${count(opened.length, "question")} open so far.`}
      </p>

      <article className="exam-paper">
        <header>
          <h3>{subjects}</h3>
          <p>
            <span>{count(opened.length, "question")}</span>
            <span>Time: {state.durationMinutes} minutes</span>
          </p>
        </header>
        <ol>
          {opened.map((question, index) => {
            const slot = slotOf(question);
            const late = slot !== undefined && now > slot.keyDeadline;
            const who = slot ? nameOf(slot.setter) : "the setter";
            const spareNote = slot?.spare ? "Spare. " : "";
            return (
              <li key={`${question.box}-${question.slot}`}>
                <span className="q-number">{index + 1}.</span>
                <div className="q-body">
                  {question.status === "ok" && <p className="q-text">{question.text}</p>}
                  {question.status === "waiting" && (
                    <p className={over || late ? "q-missing" : "q-locked"}>
                      {!over && !late && <span className="lock-bar" aria-hidden="true" />}
                      {over
                        ? `${spareNote}${who}'s key never arrived.`
                        : late
                          ? spareLeft(state, question.box)
                            ? `${spareNote}${who} missed the deadline for this key.`
                            : `${spareNote}${who} is late. ${noSpareReason(question)} ${who} can still post the key until the exam ends.`
                          : `${spareNote}${who}'s key due in ${clock((slot?.keyDeadline ?? now) - now)}`}
                    </p>
                  )}
                  {question.status === "bad-key" && (
                    <p className="q-missing">The key posted for this question doesn't match the sealed fingerprint.</p>
                  )}
                  {!over && question.status === "waiting" && late && spareLeft(state, question.box) && (
                    <button type="button" className="button" disabled={busy !== null} onClick={() => onReplace(question.box, question.slot)}>
                      Bring in a spare
                    </button>
                  )}
                  {!over && question.status === "bad-key" && (
                    <button type="button" className="button" disabled={busy !== null} onClick={() => onFlag(question.id)}>
                      Flag the key
                    </button>
                  )}
                  <p className="q-meta">
                    Bank question no. {question.id}
                    {slot?.spare ? ", a spare" : ""}
                  </p>
                </div>
                <span className="q-marks">[{minutesText(state.boxes[question.box].minutesX10)} min]</span>
              </li>
            );
          })}
        </ol>
        <footer>Opened at {name}</footer>
      </article>

      <p className="actions">
        {over && toReveal.length > 0 && (
          <button type="button" className="button" disabled={busy !== null} onClick={onReveal}>
            Make keys public for {count(toReveal.length, "question")}
          </button>
        )}
        {over && toReveal.length === 0 && readable.length > 0 && (
          <span className="aside">Every key this centre holds is public now. Anyone can check the paper.</span>
        )}
        {!over && local && nextDeadline !== undefined && (
          <>
            <button type="button" className="button quiet" disabled={busy !== null} onClick={() => onSkipTo(nextDeadline + 1)}>
              Make {questionList(madeLate)} late
            </button>
            <span className="aside">
              {spareInPlay
                ? `Local test chain only. A spare's setter gets a fresh ${state.keyWindow} seconds to post its key; this skips past that too.`
                : "Local test chain only. Skips past the setters' key deadline, so a centre can bring in a spare."}
            </span>
          </>
        )}
      </p>
    </>
  );
}
