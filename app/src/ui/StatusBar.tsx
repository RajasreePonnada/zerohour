// The band across the top of the desk: where the exam stands, the exam's clock
// drawn as one line that fills from the start time to the end time, and the
// steps anyone may take.

import type { ReactNode } from "react";
import { stageOf } from "../lib/zerohour.ts";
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

// One word for where the exam stands, shown in the middle of the time line.
const STAGE_WORD: Record<Stage, string> = {
  open: "Bank open",
  lapsed: "Never sealed",
  sealed: "Sealed, not started",
  "zero-hour": "Started, no paper yet",
  missed: "Ended with no paper",
  drawing: "Drawing the paper",
  exam: "Exam running",
  revealing: "Exam over, keys going public",
  revealed: "Exam over, every key public",
};

/// Share of the exam's time that has gone, from the start time to the end time.
function examProgress(state: ExamState, now: number): number {
  const span = Math.max(1, state.endTime - state.releaseTime);
  return Math.min(1, Math.max(0, (now - state.releaseTime) / span));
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
  spotlit?: boolean; // story mode is pointing at the band
}

export function StatusBar({ state, now, local, busy, notice, masthead, onDraw, onJump, spotlit = false }: StatusBarProps) {
  const stage = stageOf(state, now);
  const progress = examProgress(state, now);
  const percent = Math.round(progress * 1000) / 10;
  const urgent = stage === "zero-hour" || stage === "drawing" || stage === "missed";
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
    <header className={`band${spotlit ? " spotlit" : ""}`}>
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

      <div
        className={`timeline${urgent ? " urgent" : ""}${progress >= 1 ? " done" : ""}`}
        role="progressbar"
        aria-label="Exam time gone"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        aria-valuetext={`${Math.round(percent)} percent of the exam time has gone. ${STAGE_WORD[stage]}.`}
      >
        <div className="tl-rail">
          <div className="tl-fill" style={{ width: `${percent}%` }} />
          <span className="tl-head" style={{ left: `${percent}%` }} />
        </div>
        <div className="tl-labels">
          <span>Starts {timeOfDay(state.releaseTime)}</span>
          <span className="tl-stage">{STAGE_WORD[stage]}</span>
          <span>Ends {timeOfDay(state.endTime)}</span>
        </div>
      </div>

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
