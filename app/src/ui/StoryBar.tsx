// The story strip: a caption for the audience and one button that takes the
// exam to its next moment. A presenter's clicker works too (→ or Page Down).

import { useEffect } from "react";
import type { ReactNode } from "react";
import type { Address } from "viem";
import type { HDAccount } from "viem/accounts";
import { jumpTo } from "../lib/chain.ts";
import { CENTRE_ROLES, SETTER_ROLES, centreKeysFor } from "../lib/demo.ts";
import {
  completeDraw,
  postLockedKeys,
  registerCentre,
  replaceNoShow,
  revealOwnKey,
  revealsOwed,
  sealBank,
  submitQuestion,
} from "../lib/zerohour.ts";
import type { Context, ExamState } from "../lib/zerohour.ts";
import type { Action } from "./hooks.ts";
import { CHAPTERS, heldSample } from "./story.ts";
import type { SetterRole, StoryMove, StoryStep } from "./story.ts";

export type StoryAccounts = Record<"board" | "setterA" | "setterB" | "centre1" | "centre2" | "public", HDAccount>;
export type SetterSeeds = Record<SetterRole, Uint8Array>;

const DRAW_STEPS = {
  requesting: "Asking for the draw",
  waiting: "Waiting for the random number",
  drawing: "Drawing the paper",
} as const;

export async function perform(
  move: StoryMove,
  ctx: Context,
  state: ExamState,
  accounts: StoryAccounts,
  seeds: SetterSeeds,
  roleOf: (address: Address) => SetterRole | null,
  action: Action,
): Promise<void> {
  switch (move.kind) {
    case "submit": {
      const question = heldSample(state);
      if (!question) throw new Error("The bank already has every question it needs.");
      await submitQuestion(ctx, accounts.setterA, seeds.setterA, question);
      return;
    }
    case "register": {
      const registered = new Set(state.centres.map((centre) => centre.address.toLowerCase()));
      for (const role of CENTRE_ROLES) {
        const centre = accounts[role as "centre1" | "centre2"];
        if (registered.has(centre.address.toLowerCase())) continue;
        const keys = await centreKeysFor(centre);
        await registerCentre(ctx, accounts.board, centre.address, keys.publicKey);
      }
      return;
    }
    case "seal":
      await sealBank(ctx, accounts.board);
      return;
    case "jump":
      await jumpTo(ctx.deployment, move.to);
      return;
    case "draw":
      await completeDraw(ctx, accounts.public, (step) => action.progress(DRAW_STEPS[step]));
      return;
    case "post":
      for (const id of move.ids) {
        const slot = state.paper.find((candidate) => candidate.id === id);
        const role = slot ? roleOf(slot.setter) : null;
        if (!slot || !role) throw new Error(`Question ${id} isn't on the paper.`);
        await postLockedKeys(ctx, accounts[role], seeds[role], state, id);
      }
      return;
    case "replace":
      await replaceNoShow(ctx, accounts.centre1, move.box, move.slot);
      return;
    case "reveal":
      for (const role of SETTER_ROLES as SetterRole[]) {
        for (const slot of revealsOwed(state, accounts[role].address)) {
          await revealOwnKey(ctx, accounts[role], seeds[role], state, slot.id);
        }
      }
      return;
  }
}

function typingInto(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

export interface StoryBarProps {
  step: StoryStep;
  ctx: Context;
  state: ExamState;
  accounts: StoryAccounts;
  seeds: SetterSeeds | null;
  roleOf: (address: Address) => SetterRole | null;
  action: Action;
  lensesShown: boolean;
  onToggleLenses: () => void;
  onExit: () => void;
  lenses: ReactNode;
}

export function StoryBar({ step, ctx, state, accounts, seeds, roleOf, action, lensesShown, onToggleLenses, onExit, lenses }: StoryBarProps) {
  const move = step.move;
  const ready = move !== undefined && action.busy === null && seeds !== null;

  const go = (): void => {
    if (!move || !seeds || action.busy !== null) return;
    void action.run(move.doing, move.done, () => perform(move.action, ctx, state, accounts, seeds, roleOf, action));
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (typingInto(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        go();
      } else if (event.key === "Escape") {
        onExit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <section className="story" aria-label="Story mode">
      <ol className="story-track" aria-label={`Chapter ${step.chapter + 1} of ${CHAPTERS.length}`}>
        {CHAPTERS.map((title, index) => (
          <li
            key={title}
            className={index < step.chapter ? "done" : index === step.chapter ? "current" : undefined}
            aria-current={index === step.chapter ? "step" : undefined}
          >
            <span className="sr-only">{title}</span>
          </li>
        ))}
      </ol>
      <div className="story-main">
        <p className="story-where">
          Chapter {step.chapter + 1} of {CHAPTERS.length}. <strong>{CHAPTERS[step.chapter]}</strong>
        </p>
        <p className="story-say">{step.say}</p>
      </div>
      <div className="story-act">
        {move ? (
          <button type="button" className="button" disabled={!ready} onClick={go}>
            {move.label}
          </button>
        ) : (
          <span className="story-wait">{step.wait}</span>
        )}
        <span className={`story-notice ${action.notice?.kind ?? ""}`} aria-live="polite">
          {action.busy ? `${action.busy}…` : (action.notice?.text ?? "")}
        </span>
        <span className="story-links">
          {move && <span className="story-hint">Press → or Page Down</span>}
          <button type="button" className="link-button" onClick={onToggleLenses} aria-pressed={lensesShown}>
            {lensesShown ? "Hide the four views" : "Show the four views"}
          </button>
          <button type="button" className="link-button" onClick={onExit}>
            Exit story
          </button>
        </span>
      </div>
      {lensesShown && lenses}
    </section>
  );
}
