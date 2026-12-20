// The band across the top of the desk: where the exam stands, the shared clock
// drawn as an answer sheet's timing marks, and the steps anyone may take.

import type { ReactNode } from "react";
import { PHASE, stageOf } from "../lib/zerohour.ts";
import type { ExamState, Stage } from "../lib/zerohour.ts";
import type { Notice } from "./hooks.ts";
import { clock, timeOfDay } from "./format.ts";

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

const CURRENT: Record<Stage, number> = {
  open: 0,
  lapsed: 0,
  sealed: 1,
  "zero-hour": 2,
  missed: 2,
  drawing: 2,
  exam: 2,
  revealing: 3,
  revealed: 3,
};

interface Segment {
  label: string;
  marks: number;
  filled: number;
}

/// Four stretches of marks. The exam's stretch fills with the clock; the
/// others fill as the record moves on (questions in, seal, keys out).
function segments(state: ExamState, now: number): Segment[] {
  const sealed = state.phase >= PHASE.Sealed;
  const needed = state.boxes.reduce((sum, box) => sum + box.needed, 0);
  const span = Math.max(1, state.endTime - state.releaseTime);
  const examMarks = Math.min(48, Math.max(12, Math.round(span / 10)));
  const elapsed = Math.min(1, Math.max(0, (now - state.releaseTime) / span));
  const onPaper = new Set(state.paper.map((slot) => slot.id));
  const revealed = Object.keys(state.revealedKeys).filter((id) => onPaper.has(Number(id))).length;
  return [
    {
      label: "Bank open",
      marks: 10,
      filled: sealed ? 10 : needed > 0 ? Math.round(10 * Math.min(1, state.questions.length / needed)) : 0,
    },
    { label: "Sealed", marks: 4, filled: sealed ? (now >= state.releaseTime ? 4 : 2) : 0 },
    { label: "Exam", marks: examMarks, filled: Math.round(examMarks * elapsed) },
    { label: "Keys public", marks: 10, filled: state.paper.length > 0 ? Math.round((10 * revealed) / state.paper.length) : 0 },
  ];
}

export interface StatusBarProps {
  state: ExamState;
  now: number;
  local: boolean;
  busy: string | null;
  notice: Notice | null;
  masthead: ReactNode;
  onDraw: () => void;
  onJump: (timestamp: number) => void;
}

export function StatusBar({ state, now, local, busy, notice, masthead, onDraw, onJump }: StatusBarProps) {
  const stage = stageOf(state, now);
  const current = CURRENT[stage];
  const countdown =
    stage === "open" || stage === "sealed"
      ? { until: state.releaseTime, label: `until the exam starts at ${timeOfDay(state.releaseTime)}`, urgent: false }
      : stage === "exam"
        ? { until: state.endTime, label: `left in the exam, which ends at ${timeOfDay(state.endTime)}`, urgent: false }
        : stage === "zero-hour" || stage === "drawing"
          ? { until: state.endTime, label: `left in the exam, and no paper yet`, urgent: true }
          : null;
  const skipTo = local && (stage === "sealed" || stage === "exam") ? countdown?.until : undefined;

  return (
    <header className="band">
      <div className="band-top">
        <div className="band-id">
          {masthead}
          <p className="headline">{HEADLINE[stage]}</p>
        </div>
        {countdown && (
          <p className={`countdown${countdown.urgent ? " urgent" : ""}`}>
            <span className="countdown-digits">{clock(countdown.until - now)}</span>
            <span className="countdown-label">{countdown.label}</span>
          </p>
        )}
      </div>

      <ol className="track" aria-label="Where the exam stands">
        {segments(state, now).map((segment, index) => (
          <li
            key={segment.label}
            className={`seg${index === current ? " current" : ""}`}
            style={{ flexGrow: segment.marks }}
            aria-current={index === current ? "step" : undefined}
          >
            <span className="marks" aria-hidden="true">
              {Array.from({ length: segment.marks }, (_, i) => (
                <span key={i} className={i < segment.filled ? "mk on" : "mk"} />
              ))}
            </span>
            <span className="seg-label">{segment.label}</span>
          </li>
        ))}
      </ol>

      <div className="band-actions">
        {(stage === "zero-hour" || stage === "drawing") && (
          <>
            <button type="button" className="button" disabled={busy !== null} onClick={onDraw}>
              {stage === "drawing" ? "Finish the draw" : "Draw the paper"}
            </button>
            {stage === "zero-hour" && (
              <span className="short">
                Anyone may draw. Setters get {state.keyWindow} seconds after it to post keys, and a draw after{" "}
                {timeOfDay(state.endTime)} is refused.
              </span>
            )}
          </>
        )}
        {skipTo !== undefined && (
          <>
            <button type="button" className="button quiet" disabled={busy !== null} onClick={() => onJump(skipTo)}>
              {stage === "exam" ? "Skip to the end of the exam" : "Skip to the start of the exam"}
            </button>
            <span className="aside">Moves the local test chain's clock. A public chain has no such button.</span>
          </>
        )}
        <span className={`band-notice ${notice?.kind ?? ""}`} aria-live="polite">
          {busy ? `${busy}…` : (notice?.text ?? "")}
        </span>
      </div>
    </header>
  );
}
