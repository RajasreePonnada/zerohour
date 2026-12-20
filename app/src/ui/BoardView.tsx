// What the exam board sees and does: the blueprint, the centres, the seal.

import { DIFFICULTY_NAMES, PHASE, paperMinutes, readyToSeal } from "../lib/zerohour.ts";
import type { BoxInfo, ExamState } from "../lib/zerohour.ts";
import { count, minutesText, shortHex, timeOfDay } from "./format.ts";

export interface BoardViewProps {
  state: ExamState;
  now: number;
  busy: string | null;
  nameOf: (address: string) => string;
  unregistered: { label: string; onRegister: () => void }[];
  onSeal: () => void;
}

export function boxName(box: BoxInfo): string {
  return `${box.subject}, ${DIFFICULTY_NAMES[box.difficulty]?.toLowerCase() ?? `level ${box.difficulty}`}`;
}

export function BoardView({ state, now, busy, nameOf, unregistered, onSeal }: BoardViewProps) {
  const open = state.phase === PHASE.Setup;
  const paperSize = state.boxes.reduce((sum, box) => sum + box.pickCount, 0);
  const shortfalls = state.boxes.filter((box) => box.size < box.needed);
  const canSeal = readyToSeal(state) && now < state.releaseTime;

  const sections = {
    seal: (
      <section className="part" key="seal">
        <h2>Seal</h2>
        <div className="part-body">
          {open ? (
            <>
              <p className="lede">
                Sealing fixes the bank. After it, nobody can add, change or remove a question, the board included.
              </p>
              {shortfalls.length > 0 && (
                <ul className="todo">
                  {shortfalls.map((box) => (
                    <li key={box.index}>
                      {boxName(box)} needs {count(box.needed - box.size, "more question")}.
                    </li>
                  ))}
                </ul>
              )}
              {state.centres.length === 0 && (
                <ul className="todo">
                  <li>Register at least one centre.</li>
                </ul>
              )}
              <p className="actions">
                <button type="button" className="button" disabled={!canSeal || busy !== null} onClick={onSeal}>
                  Seal the bank
                </button>
              </p>
            </>
          ) : (
            <>
              <p className="stamp">Sealed</p>
              <p className="lede">
                {count(state.questions.length, "question")} from {count(setterCount(state), "setter")}. Nothing in the
                bank can change now.
              </p>
              <dl className="facts">
                <dt>Bank fingerprint</dt>
                <dd className="hex wrap">{state.bankDigest}</dd>
              </dl>
            </>
          )}
        </div>
      </section>
    ),
    bank: (
      <section className="part" key="bank">
        <h2>Bank</h2>
        <div className="part-body">
          <p className="lede">
            The paper is drawn box by box, so every candidate gets the same mix. {count(paperSize, "question")},{" "}
            {paperMinutes(state)} minutes of work in a {state.durationMinutes}-minute exam.
          </p>
          <table>
            <thead>
              <tr>
                <th scope="col">Box</th>
                <th scope="col" className="num">On the paper</th>
                <th scope="col" className="num">Spares</th>
                <th scope="col" className="num">Minutes each</th>
                <th scope="col">In the bank</th>
              </tr>
            </thead>
            <tbody>
              {state.boxes.map((box) => (
                <tr key={box.index}>
                  <th scope="row">{boxName(box)}</th>
                  <td className="num">{box.pickCount}</td>
                  <td className="num">{box.spareCount}</td>
                  <td className="num">{minutesText(box.minutesX10)}</td>
                  <td>
                    <span className="fill">
                      <progress max={box.needed} value={Math.min(box.size, box.needed)} aria-label={`${boxName(box)} filled`} />
                      <span className={box.size < box.needed ? "short" : undefined}>
                        {box.size} of {box.needed} needed
                      </span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="aside">
            A box needs {state.bankMultiple} times as many questions as the paper takes from it, so knowing the bank
            says little about the paper.
          </p>
        </div>
      </section>
    ),
    centres: (
      <section className="part" key="centres">
        <h2>Centres</h2>
        <div className="part-body">
          <p className="lede">
            Each centre gives the board a public key. Question keys are later locked to these, one copy per centre.
          </p>
          {state.centres.length === 0 ? (
            <p className="empty">No centre is registered yet. The bank can't be sealed without one.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th scope="col">Centre</th>
                  <th scope="col">Account</th>
                  <th scope="col">Public key</th>
                </tr>
              </thead>
              <tbody>
                {state.centres.map((centre) => (
                  <tr key={centre.address}>
                    <th scope="row">{nameOf(centre.address)}</th>
                    <td className="hex">{shortHex(centre.address)}</td>
                    <td className="hex">{shortHex(hexOf(centre.publicKey), 10, 8)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {open && unregistered.length > 0 && (
            <p className="actions">
              {unregistered.map((centre) => (
                <button key={centre.label} type="button" className="button quiet" disabled={busy !== null} onClick={centre.onRegister}>
                  Register {centre.label}
                </button>
              ))}
              <span className="aside">In this demo the app works out the centre's public key for you.</span>
            </p>
          )}
        </div>
      </section>
    ),
    schedule: (
      <section className="part" key="schedule">
        <h2>Schedule</h2>
        <div className="part-body">
          <dl className="facts">
            <dt>Exam starts</dt>
            <dd>{timeOfDay(state.releaseTime)}. The paper can't be drawn a second earlier.</dd>
            <dt>Exam ends</dt>
            <dd>{timeOfDay(state.endTime)}. Bare keys are refused until then.</dd>
            <dt>Key window</dt>
            <dd>
              Setters get {state.keyWindow} seconds after the draw to hand over keys. After that, a spare question takes
              the place.
            </dd>
          </dl>
        </div>
      </section>
    ),
    paper:
      state.paper.length > 0 ? (
        <section className="part" key="paper">
          <h2>Paper</h2>
          <div className="part-body">
            <p className="lede">
              The board sees which questions were drawn and whether their keys have arrived. It can't read them.
            </p>
            <table>
              <thead>
                <tr>
                  <th scope="col">Question</th>
                  <th scope="col">Box</th>
                  <th scope="col">Setter</th>
                  <th scope="col">Keys</th>
                </tr>
              </thead>
              <tbody>
                {state.paper.map((slot) => (
                  <tr key={`${slot.box}-${slot.slot}`}>
                    <th scope="row">No. {slot.id}</th>
                    <td>{boxName(state.boxes[slot.box])}</td>
                    <td>{nameOf(slot.setter)}</td>
                    <td className={!slot.keysPosted && now >= state.endTime ? "short" : undefined}>
                      {!slot.keysPosted && now >= state.endTime
                        ? slot.revealed
                          ? "Public, but never reached the centres"
                          : "Never reached the centres"
                        : slot.revealed
                          ? "Public"
                          : slot.keysPosted
                            ? "With the centres"
                            : "Not posted yet"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null,
  };
  // What matters at this stage comes first.
  const order = open
    ? [sections.seal, sections.bank, sections.centres, sections.schedule]
    : [sections.seal, sections.paper, sections.bank, sections.centres, sections.schedule];

  return <>{order}</>;
}

function setterCount(state: ExamState): number {
  return new Set(state.questions.map((question) => question.setter.toLowerCase())).size;
}

function hexOf(bytes: Uint8Array): string {
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
