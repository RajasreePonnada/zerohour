// Story mode's script. The next step is worked out from what is on the chain
// right now, never from a counter, so the story can't drift out of step with
// the exam even if someone clicks around the panes in between.

import type { Address } from "viem";
import sampleBank from "../../data/questions.json";
import { spareLeft, stageOf } from "../lib/zerohour.ts";
import type { ExamState, NewQuestion, PaperSlot } from "../lib/zerohour.ts";
import type { PaneId } from "./Desk.tsx";
import { count, timeOfDay } from "./format.ts";

export const CHAPTERS = ["Bank", "Sealed", "Zero hour", "Keys", "Late", "Spare", "End", "Check"] as const;

export type SetterRole = "setterA" | "setterB";

export type StoryMove =
  | { kind: "submit" }
  | { kind: "register" }
  | { kind: "seal" }
  | { kind: "jump"; to: number }
  | { kind: "draw" }
  | { kind: "post"; ids: number[] }
  | { kind: "replace"; box: number; slot: number }
  | { kind: "reveal" };

export interface StoryStep {
  chapter: number; // index into CHAPTERS
  title: string; // a few words: what is happening
  line: string; // one short sentence: why it matters
  spotlight: PaneId | "band";
  setter?: SetterRole; // which setter the Setters pane should show
  move?: { label: string; doing: string; done: string; action: StoryMove };
  wait?: string; // why there is nothing to press
}

/// The demo bank leaves one easy question out so a setter can submit it live.
export function heldSample(state: ExamState): NewQuestion | null {
  const easy = state.boxes[0];
  const held = sampleBank.boxes[0][sampleBank.boxes[0].length - 1];
  return easy && held && easy.size < easy.needed ? { box: 0, ...held } : null;
}

/// "2-minute" or "45-second", for the key window.
function windowText(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60}-minute` : `${seconds}-second`;
}

export function storyStep(
  state: ExamState,
  now: number,
  local: boolean,
  nameOf: (address: string) => string,
  roleOf: (address: Address) => SetterRole | null,
): StoryStep {
  const stage = stageOf(state, now);
  const who = (slot: PaperSlot): string => nameOf(slot.setter);
  const skipTo = (to: number, label: string, done: string, waiting: string): Pick<StoryStep, "move" | "wait"> =>
    local ? { move: { label, doing: "Moving the clock", done, action: { kind: "jump", to } } } : { wait: waiting };

  if (stage === "open") {
    const short = state.boxes.some((box) => box.size < box.needed);
    if (short && heldSample(state)) {
      return {
        chapter: 0,
        spotlight: "board",
        setter: "setterA",
        title: "A setter adds a question",
        line: "It's encrypted in their browser. The chain sees only scrambled text.",
        move: { label: "Add the question", doing: "Encrypting", done: "Added.", action: { kind: "submit" } },
      };
    }
    if (short) {
      return { chapter: 0, spotlight: "board", title: "The bank is filling up", line: "Run npm run seed to fill it.", wait: "Waiting for questions" };
    }
    if (state.centres.length < 2) {
      return {
        chapter: 0,
        spotlight: "board",
        title: "Centres join",
        line: "Each centre gives the board a public key.",
        move: { label: "Register the centres", doing: "Registering", done: "Registered.", action: { kind: "register" } },
      };
    }
    return {
      chapter: 0,
      spotlight: "board",
      title: "The board seals the bank",
      line: `${count(state.questions.length, "question")}. The board can't read any of them.`,
      move: { label: "Seal the bank", doing: "Sealing", done: "Sealed.", action: { kind: "seal" } },
    };
  }

  if (stage === "lapsed") {
    return { chapter: 0, spotlight: "band", title: "Too late to seal", line: "Deploy a fresh exam to start again.", wait: "This exam can't run" };
  }

  if (stage === "sealed") {
    return {
      chapter: 1,
      spotlight: "board",
      title: "No paper exists yet",
      line: "So there's nothing to steal.",
      ...skipTo(state.releaseTime, "Skip to zero hour", "Zero hour.", `Starts at ${timeOfDay(state.releaseTime)}`),
    };
  }

  if (stage === "zero-hour" || stage === "drawing") {
    return {
      chapter: 2,
      spotlight: "centre",
      title: "Zero hour",
      line: "A public random number picks the paper. Nobody chooses it.",
      move: {
        label: stage === "drawing" ? "Finish the draw" : "Draw the paper",
        doing: "Drawing",
        done: "Drawn.",
        action: { kind: "draw" },
      },
    };
  }

  if (stage === "missed") {
    return { chapter: 2, spotlight: "band", title: "No draw, no paper", line: "Deploy a fresh exam to start again.", wait: "This exam can't run" };
  }

  if (stage === "exam") {
    const unposted = state.paper.filter((slot) => !slot.keysPosted);
    if (unposted.length === 0) {
      return {
        chapter: 6,
        spotlight: "centre",
        title: "Every centre has the paper",
        line: "The chain still shows only locked keys.",
        ...skipTo(state.endTime, "Skip to the end", "Exam over.", `Ends at ${timeOfDay(state.endTime)}`),
      };
    }

    // One question is held back to show a late key and a spare, if its box has one.
    const heldBack = unposted.find((slot) => !slot.spare && spareLeft(state, slot.box)) ?? null;
    const onTime = unposted.filter((slot) => slot.id !== heldBack?.id && now <= slot.keyDeadline);
    if (onTime.length > 0) {
      const owner = roleOf(onTime[0].setter) ?? undefined;
      if (onTime.every((slot) => slot.spare)) {
        return {
          chapter: 5,
          spotlight: "centre",
          setter: owner,
          title: "The spare's key arrives",
          line: `${who(onTime[0])} posts it in time.`,
          move: { label: "Post the spare's key", doing: "Posting", done: "Posted.", action: { kind: "post", ids: onTime.map((slot) => slot.id) } },
        };
      }
      return {
        chapter: 3,
        spotlight: "centre",
        setter: owner,
        title: "Keys go to the centres",
        line: heldBack ? "Locked so only centres can open them. One is held back." : "Locked so only centres can open them.",
        move: { label: "Post the keys", doing: "Posting", done: "Posted.", action: { kind: "post", ids: onTime.map((slot) => slot.id) } },
      };
    }

    if (heldBack && now <= heldBack.keyDeadline) {
      return {
        chapter: 4,
        spotlight: "centre",
        setter: roleOf(heldBack.setter) ?? undefined,
        title: "A key is late",
        line: `${who(heldBack)} misses the ${windowText(state.keyWindow)} window.`,
        ...skipTo(heldBack.keyDeadline + 1, "Let it run late", "Late.", `Due at ${timeOfDay(heldBack.keyDeadline)}`),
      };
    }

    const late = unposted.filter((slot) => now > slot.keyDeadline);
    const replaceable = late.find((slot) => spareLeft(state, slot.box));
    if (replaceable) {
      return {
        chapter: 5,
        spotlight: "centre",
        title: "A spare steps in",
        line: "Chosen by the same random number, not by anyone.",
        move: {
          label: "Bring in the spare",
          doing: "Bringing it in",
          done: "Spare in.",
          action: { kind: "replace", box: replaceable.box, slot: replaceable.slot },
        },
      };
    }
    const stuck = late[0] ?? unposted[0];
    return {
      chapter: 5,
      spotlight: "centre",
      setter: roleOf(stuck.setter) ?? undefined,
      title: "No spare left",
      line: `${who(stuck)} can still post until the end.`,
      move: { label: "Post the late key", doing: "Posting", done: "Posted.", action: { kind: "post", ids: [stuck.id] } },
    };
  }

  if (stage === "revealing") {
    return {
      chapter: 6,
      spotlight: "public",
      title: "The exam ends",
      line: "Keys go public. Each must match its seal.",
      move: { label: "Make keys public", doing: "Publishing", done: "Public.", action: { kind: "reveal" } },
    };
  }

  return {
    chapter: 7,
    spotlight: "public",
    title: "Anyone can check",
    line: "Every check runs right here, in this browser.",
    wait: "The end",
  };
}
