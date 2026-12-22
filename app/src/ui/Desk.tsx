// The four-pane desk: the exam board, the setters, the centres and the public,
// each in its own colour, all watching the same exam at the same moment.

import type { ReactNode } from "react";
import type { Notice } from "./hooks.ts";

export type PaneId = "board" | "setter" | "centre" | "public";

export const PANES: Record<PaneId, { label: string; sees: string }> = {
  board: { label: "Exam board", sees: "Sees how full the bank is and whose keys arrived. Can't read a single question." },
  setter: { label: "Setters", sees: "Each setter sees only their own questions, never anyone else's." },
  centre: { label: "Centres", sees: "Sees the paper only once the exam starts and the setters' keys arrive." },
  public: { label: "Public", sees: "Sees everything on the chain. Questions stay locked until the exam ends." },
};

export const PANE_ORDER: PaneId[] = ["board", "setter", "centre", "public"];

export interface SubRoleChoice {
  options: { id: string; label: string; hasTurn: boolean }[];
  current: string;
  onChange: (id: string) => void;
}

export interface PaneProps {
  id: PaneId;
  turn: string | null; // what this role should do next, if anything
  busy: string | null;
  notice: Notice | null;
  subRoles?: SubRoleChoice;
  focused: boolean;
  onFocus: (focused: boolean) => void;
  spotlit?: boolean; // story mode is pointing at this pane
  children: ReactNode;
}

export function Pane({ id, turn, busy, notice, subRoles, focused, onFocus, spotlit = false, children }: PaneProps) {
  const { label, sees } = PANES[id];
  return (
    <section className={`pane${spotlit ? " spotlit" : ""}`} data-role={id} aria-label={label}>
      <header className="pane-head">
        <div className="pane-title">
          <h2>{label}</h2>
          {subRoles && (
            <div className="subroles" role="group" aria-label={`Which of the ${label.toLowerCase()}`}>
              {subRoles.options.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={option.id === subRoles.current}
                  onClick={() => subRoles.onChange(option.id)}
                >
                  {option.label}
                  {option.hasTurn && <span className="dot" role="img" aria-label="has something to do" />}
                </button>
              ))}
            </div>
          )}
          <button type="button" className="enlarge" onClick={() => onFocus(!focused)}>
            {focused ? "Show all four" : "Enlarge"}
          </button>
        </div>
        <p className="sees">{sees}</p>
        {turn && (
          <p className="turn">
            <span className="dot" aria-hidden="true" />
            {turn}
          </p>
        )}
        <p className={`pane-notice ${notice?.kind ?? ""}`} aria-live="polite">
          {busy ? `${busy}…` : (notice?.text ?? "")}
        </p>
      </header>
      <div className="pane-body">{children}</div>
    </section>
  );
}

export interface DeskProps {
  band: ReactNode;
  story?: ReactNode; // the story strip, when story mode is on
  spotlight?: boolean; // dims every pane but the one story mode points at
  focus: PaneId | null;
  children: ReactNode;
}

export function Desk({ band, story, spotlight = false, focus, children }: DeskProps) {
  return (
    <main className={`desk${focus ? " is-focused" : ""}${spotlight ? " has-spotlight" : ""}`}>
      {band}
      {story}
      <div className="panes">{children}</div>
    </main>
  );
}
