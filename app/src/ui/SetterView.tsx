// What a question setter sees and does: write and encrypt questions, hand
// over keys for the ones that are drawn, and make those keys public afterwards.

import { useState } from "react";
import type { FormEvent } from "react";
import { PHASE, keysOwed, myPaperSlots, revealsOwed, spareLeft } from "../lib/zerohour.ts";
import type { ExamState, NewQuestion, OwnQuestion, PaperSlot } from "../lib/zerohour.ts";
import { boxName } from "./BoardView.tsx";
import { clock, count, minutesText, shortHex } from "./format.ts";

/// What the last submission kept and what it sent.
export interface Receipt {
  text: string;
  cipherHash: string;
  keyHash: string;
  ciphertextBytes: number;
  ciphertextHex: string | null;
}

export interface SetterViewProps {
  state: ExamState;
  now: number;
  address: string;
  mine: OwnQuestion[] | null; // null while the browser is still decrypting
  busy: string | null;
  sample: NewQuestion | null;
  receipt: Receipt | null;
  onSubmit: (question: NewQuestion) => Promise<boolean>;
  onPostKeys: () => void;
  onReveal: () => void;
}

export function SetterView(props: SetterViewProps) {
  const { state, now, address, mine } = props;
  const open = state.phase === PHASE.Setup;
  const drawn = state.phase === PHASE.Drawn;

  return (
    <>
      {open && <WriteQuestion {...props} />}

      {!open && !drawn && (
        <section className="part">
          <h2>Bank sealed</h2>
          <div className="part-body">
            <p className="lede">
              Nothing can be added or changed now. If any of your questions are drawn at the start of the exam, you'll
              hand over their keys here.
            </p>
          </div>
        </section>
      )}

      {drawn && <PaperDuties {...props} slots={myPaperSlots(state, address as `0x${string}`)} />}

      <section className="part">
        <h2>Your questions</h2>
        <div className="part-body">
          {mine === null ? (
            <p className="empty">Decrypting your questions in this browser…</p>
          ) : mine.length === 0 ? (
            <p className="empty">You haven't submitted a question yet.</p>
          ) : (
            <>
              <p className="lede">
                {count(mine.length, "question")}, decrypted here with keys only this account can rebuild. Everyone else
                sees encrypted text.
              </p>
              <ol className="questions">
                {mine.map(({ question, text }) => (
                  <li key={question.id}>
                    <span className="q-number">No. {question.id}</span>
                    <span className="q-text">{text}</span>
                    <span className="q-meta">
                      {question.chapter} ({boxName(state.boxes[question.box])})
                      {onPaper(state, question.id) && <strong> Drawn for the paper.</strong>}
                    </span>
                    <span className="q-marks">[{minutesText(state.boxes[question.box].minutesX10)} min]</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </section>
    </>
  );
}

function onPaper(state: ExamState, id: number): boolean {
  return state.paper.some((slot) => slot.id === id);
}

function WriteQuestion({ state, busy, sample, receipt, onSubmit }: SetterViewProps) {
  const [box, setBox] = useState(0);
  const [chapter, setChapter] = useState("");
  const [text, setText] = useState("");
  const ready = chapter.trim().length > 0 && text.trim().length > 0;

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!ready) return;
    const sent = await onSubmit({ box, chapter: chapter.trim(), text: text.trim() });
    if (sent) {
      setChapter("");
      setText("");
    }
  };

  return (
    <section className="part">
      <h2>Write a question</h2>
      <div className="part-body">
        <p className="lede">
          The question is encrypted in this browser. Only the encrypted copy and two fingerprints are sent.
        </p>
        <form onSubmit={(event) => void submit(event)}>
          <div className="field-row">
            <label>
              Box
              <select value={box} onChange={(event) => setBox(Number(event.target.value))}>
                {state.boxes.map((option) => (
                  <option key={option.index} value={option.index}>
                    {boxName(option)}, {minutesText(option.minutesX10)} min ({option.size} of {option.needed})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Chapter
              <input value={chapter} maxLength={60} onChange={(event) => setChapter(event.target.value)} />
            </label>
          </div>
          <label>
            Question
            <textarea rows={4} value={text} maxLength={2000} onChange={(event) => setText(event.target.value)} />
          </label>
          <p className="actions">
            <button type="submit" className="button" disabled={!ready || busy !== null}>
              Encrypt and submit
            </button>
            {sample && (
              <button
                type="button"
                className="button quiet"
                disabled={busy !== null}
                onClick={() => {
                  setBox(sample.box);
                  setChapter(sample.chapter);
                  setText(sample.text);
                }}
              >
                Fill in a sample question
              </button>
            )}
          </p>
        </form>

        {receipt && (
          <div className="receipt">
            <div>
              <h3>Stayed in this browser</h3>
              <p className="q-text">{receipt.text}</p>
              <p className="aside">The key is never stored. This account rebuilds it when it is needed.</p>
            </div>
            <div>
              <h3>Went to the public chain</h3>
              <p className="hex wrap">{receipt.ciphertextHex ?? "…"}</p>
              <dl className="facts">
                <dt>Encrypted size</dt>
                <dd>{receipt.ciphertextBytes} bytes</dd>
                <dt>Text fingerprint</dt>
                <dd className="hex">{shortHex(receipt.cipherHash, 10, 8)}</dd>
                <dt>Key fingerprint</dt>
                <dd className="hex">{shortHex(receipt.keyHash, 10, 8)}</dd>
              </dl>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function PaperDuties({ state, now, address, busy, onPostKeys, onReveal, slots }: SetterViewProps & { slots: PaperSlot[] }) {
  const owed = keysOwed(state, address as `0x${string}`);
  const toReveal = revealsOwed(state, address as `0x${string}`);
  const over = now >= state.endTime;

  if (slots.length === 0) {
    return (
      <section className="part">
        <h2>On the paper</h2>
        <div className="part-body">
          <p className="empty">None of your questions were drawn, so there is nothing for you to do.</p>
        </div>
      </section>
    );
  }

  return (
    <section className="part">
      <h2>On the paper</h2>
      <div className="part-body">
        <p className="lede">
          {count(slots.length, "question")} of yours {slots.length === 1 ? "was" : "were"} drawn. Each key is locked
          once per centre, so only the centres can open it during the exam.
        </p>
        <table>
          <thead>
            <tr>
              <th scope="col">Question</th>
              <th scope="col">Box</th>
              <th scope="col">Keys</th>
            </tr>
          </thead>
          <tbody>
            {slots.map((slot) => (
              <tr key={slot.id}>
                <th scope="row">No. {slot.id}</th>
                <td>{boxName(state.boxes[slot.box])}</td>
                <td className={!slot.keysPosted && !over ? "short" : undefined}>{keyStatus(state, slot, now, over)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="actions">
          {owed.length > 0 && !over && (
            <button type="button" className="button" disabled={busy !== null} onClick={onPostKeys}>
              Lock and post keys for {count(owed.length, "question")}
            </button>
          )}
          {over && toReveal.length > 0 && (
            <button type="button" className="button" disabled={busy !== null} onClick={onReveal}>
              Make keys public for {count(toReveal.length, "question")}
            </button>
          )}
          {over && toReveal.some((slot) => !slot.keysPosted) && (
            <span className="aside">
              Some of these keys never reached the centres. Making them public still lets anyone check those questions
              came from the sealed bank.
            </span>
          )}
          {!over && owed.length === 0 && <span className="aside">All your keys are with the centres. After the exam you can make them public.</span>}
        </p>
      </div>
    </section>
  );
}

function keyStatus(state: ExamState, slot: PaperSlot, now: number, over: boolean): string {
  if (slot.revealed) return slot.keysPosted ? "Public" : "Public, but never reached the centres";
  if (slot.keysPosted) return "With the centres";
  if (over) return "Never reached the centres";
  if (slot.spare && now <= slot.keyDeadline) return `Spare, brought in. Due in ${clock(slot.keyDeadline - now)}`;
  if (now > slot.keyDeadline) {
    return spareLeft(state, slot.box)
      ? "Late. Post now, or a centre may swap in a spare."
      : "Late. No spare is left, so post it now.";
  }
  return `Due in ${clock(slot.keyDeadline - now)}`;
}
