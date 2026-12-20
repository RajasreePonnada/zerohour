// The strip under the header: where the exam stands, the countdown, and the
// steps that anyone may take (the draw, and on the local chain, the clock).

import { stageOf } from "../lib/zerohour.ts";
import type { ExamState, Stage } from "../lib/zerohour.ts";
import { clock, timeOfDay } from "./format.ts";

const STEPS = ["Bank open", "Bank sealed", "Exam running", "Keys public"] as const;

const STEP_OF: Record<Stage, number> = {
  open: 0,
  lapsed: 0,
  sealed: 1,
  "zero-hour": 1,
  missed: 1,
  drawing: 1,
  exam: 2,
  revealing: 3,
  revealed: 4, // past the last step: all done
};

const HEADLINE: Record<Stage, string> = {
  open: "The bank is open. Setters are adding encrypted questions.",
  lapsed: "The start time passed before the bank was sealed, so this exam can't run. Deploy a new one.",
  sealed: "The bank is sealed. No paper exists yet.",
  "zero-hour": "The exam has started and has no paper yet. Draw it now.",
  missed: "The exam ended without a draw, so no paper was ever made. Deploy a new exam to run it again.",
  drawing: "The draw has started and is waiting to be finished.",
  exam: "The exam is running. Only the centres can read the paper.",
  revealing: "The exam is over. The keys can now be made public.",
  revealed: "Every key is public. Anyone can check the whole paper.",
};

export interface StatusBarProps {
  state: ExamState;
  now: number;
  local: boolean;
  busy: string | null;
  onDraw: () => void;
  onJump: (timestamp: number) => void;
}

export function StatusBar({ state, now, local, busy, onDraw, onJump }: StatusBarProps) {
  const stage = stageOf(state, now);
  const current = STEP_OF[stage];
  const waitingFor =
    stage === "open" || stage === "sealed"
      ? { until: state.releaseTime, label: "until the exam starts" }
      : stage === "exam"
        ? { until: state.endTime, label: "until the exam ends" }
        : null;

  return (
    <section className="status" aria-label="Exam status">
      <ol className="track">
        {STEPS.map((step, index) => (
          <li
            key={step}
            className={index < current ? "done" : index === current ? "current" : undefined}
            aria-current={index === current ? "step" : undefined}
          >
            {step}
          </li>
        ))}
      </ol>

      <div className="status-row">
        <p className="headline">{HEADLINE[stage]}</p>
        {waitingFor && (
          <p className="countdown">
            <span className="countdown-digits">{clock(waitingFor.until - now)}</span>
            <span className="countdown-label">
              {waitingFor.label}, at {timeOfDay(waitingFor.until)}
            </span>
          </p>
        )}
        {(stage === "zero-hour" || stage === "drawing") && (
          <p className="countdown">
            <span className="countdown-digits">{clock(state.endTime - now)}</span>
            <span className="countdown-label">
              left in the exam, which ends at {timeOfDay(state.endTime)}
            </span>
          </p>
        )}
      </div>

      <div className="status-actions">
        {(stage === "zero-hour" || stage === "drawing") && (
          <button type="button" className="button" disabled={busy !== null} onClick={onDraw}>
            {stage === "drawing" ? "Finish the draw" : "Draw the paper"}
          </button>
        )}
        {stage === "zero-hour" && (
          <span className="short">
            Every second counts: setters get {state.keyWindow} seconds after the draw to post keys, and a draw after{" "}
            {timeOfDay(state.endTime)} is refused.
          </span>
        )}
        {local && waitingFor && stage !== "open" && (
          <button type="button" className="button quiet" disabled={busy !== null} onClick={() => onJump(waitingFor.until)}>
            {stage === "exam" ? "Skip to the end of the exam" : "Skip to the start of the exam"}
          </button>
        )}
        {local && waitingFor && stage !== "open" && (
          <span className="aside">Skipping moves the clock of the local test chain. A public chain has no such button.</span>
        )}
      </div>
    </section>
  );
}
