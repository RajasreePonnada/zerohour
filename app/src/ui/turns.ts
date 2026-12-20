// Whose move it is: the next step for each role, given the record and the clock.
// The desk shows these as a line in the role's pane and a dot on its switch.

import type { Address } from "viem";
import type { DemoRole } from "../lib/demo.ts";
import { keysOwed, revealsOwed, stageOf } from "../lib/zerohour.ts";
import type { ExamState } from "../lib/zerohour.ts";
import type { PaneId } from "./Desk.tsx";
import { clock, count, timeOfDay } from "./format.ts";

export interface Turn {
  pane: PaneId;
  role: DemoRole | "public";
  text: string;
}

const SETTERS: { role: DemoRole; label: string }[] = [
  { role: "setterA", label: "Setter A" },
  { role: "setterB", label: "Setter B" },
];

export function turnsFor(state: ExamState, now: number, addressOf: Record<DemoRole, Address>): Turn[] {
  const stage = stageOf(state, now);
  const turns: Turn[] = [];

  if (stage === "open") {
    const missing = state.boxes.reduce((sum, box) => sum + Math.max(0, box.needed - box.size), 0);
    if (missing > 0) {
      turns.push({ pane: "setter", role: "setterA", text: `Add ${count(missing, "more question")} before the bank can be sealed.` });
    } else if (state.centres.length === 0) {
      turns.push({ pane: "board", role: "board", text: "Register the centres." });
    } else {
      turns.push({ pane: "board", role: "board", text: `Seal the bank before ${timeOfDay(state.releaseTime)}.` });
    }
  }

  if (stage === "zero-hour" || stage === "drawing") {
    turns.push({ pane: "public", role: "public", text: "Anyone can draw the paper now, with the button at the top." });
  }

  if (stage === "exam") {
    // Late keys are still accepted until the exam ends, so setters keep being asked.
    for (const { role, label } of SETTERS) {
      const owed = keysOwed(state, addressOf[role]);
      const late = owed.filter((slot) => now > slot.keyDeadline).length;
      // A spare just brought in is the easiest key to miss: its setter may
      // think they had already finished.
      const spare = owed.find((slot) => slot.spare && now <= slot.keyDeadline);
      if (spare) {
        turns.push({
          pane: "setter",
          role,
          text: `${label}: a spare of yours was just brought in. Post its key within ${clock(spare.keyDeadline - now)}.`,
        });
      } else if (owed.length > 0) {
        turns.push({
          pane: "setter",
          role,
          text: `${label}: post keys for ${count(owed.length, "question")}${late > 0 ? `, ${late} of them late` : ""}.`,
        });
      }
    }
    // A centre can only swap in a spare where the question's box still has one.
    const late = state.paper.filter((slot) => !slot.keysPosted && now > slot.keyDeadline);
    // Each box has only so many spares, so count at most that many per box.
    const swappable = state.boxes.reduce((sum, box) => {
      const lateHere = late.filter((slot) => slot.box === box.index).length;
      return sum + Math.min(lateHere, Math.max(0, box.spareCount - box.sparesUsed));
    }, 0);
    if (swappable > 0) {
      turns.push({
        pane: "centre",
        role: "centre1",
        text: `${count(late.length, "question")} late. Spares can replace ${swappable} of them.`,
      });
    }
  }

  if (stage === "revealing") {
    for (const { role, label } of SETTERS) {
      const owed = revealsOwed(state, addressOf[role]);
      if (owed.length > 0) turns.push({ pane: "setter", role, text: `${label}: make ${count(owed.length, "key")} public.` });
    }
    // A centre can publish only the keys it received.
    const held = state.paper.filter((slot) => slot.keysPosted && !slot.revealed).length;
    if (held > 0) {
      turns.push({ pane: "centre", role: "centre1", text: `Make the ${count(held, "key")} this centre holds public.` });
    }
  }

  if (stage === "revealed") {
    turns.push({ pane: "public", role: "public", text: "Every check can be run now." });
  }

  return turns;
}
