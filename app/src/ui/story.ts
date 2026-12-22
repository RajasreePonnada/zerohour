// Story mode's script. The next step is worked out from what is on the chain
// right now, never from a counter, so the story can't drift out of step with
// the exam even if someone clicks around the panes in between.

import type { Address } from "viem";
import sampleBank from "../../data/questions.json";
import { spareLeft, stageOf } from "../lib/zerohour.ts";
import type { ExamState, NewQuestion, PaperSlot } from "../lib/zerohour.ts";
import type { PaneId } from "./Desk.tsx";
import { count, timeOfDay } from "./format.ts";

export const CHAPTERS = [
  "The bank",
  "Sealed",
  "Zero hour",
  "Keys go out",
  "Someone is late",
  "A spare comes in",
  "The exam ends",
  "Anyone can check",
] as const;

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
  say: string; // the caption: what is happening, in one or two sentences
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

export function storyStep(
  state: ExamState,
  now: number,
  local: boolean,
  nameOf: (address: string) => string,
  roleOf: (address: Address) => SetterRole | null,
): StoryStep {
  const stage = stageOf(state, now);
  const number = (slot: PaperSlot): number => state.paper.indexOf(slot) + 1;
  const who = (slot: PaperSlot): string => nameOf(slot.setter);
  const skipTo = (to: number, label: string, done: string, waiting: string): Pick<StoryStep, "move" | "wait"> =>
    local ? { move: { label, doing: "Moving the local clock", done, action: { kind: "jump", to } } } : { wait: waiting };

  if (stage === "open") {
    const short = state.boxes.some((box) => box.size < box.needed);
    if (short && heldSample(state)) {
      return {
        chapter: 0,
        spotlight: "setter",
        setter: "setterA",
        say: "A setter encrypts a question in their own browser. Only scrambled text and two fingerprints ever reach the chain.",
        move: { label: "Setter A submits a question", doing: "Encrypting and submitting", done: "Question submitted.", action: { kind: "submit" } },
      };
    }
    if (short) {
      return { chapter: 0, spotlight: "board", say: "The bank is still filling up.", wait: "Fill the bank with npm run seed, then come back." };
    }
    if (state.centres.length < 2) {
      return {
        chapter: 0,
        spotlight: "board",
        say: "Each exam centre gives the board a public key. Question keys will later be locked to these, one copy per centre.",
        move: { label: "Register the two centres", doing: "Registering the centres", done: "Centres registered.", action: { kind: "register" } },
      };
    }
    const setters = new Set(state.questions.map((question) => question.setter.toLowerCase())).size;
    return {
      chapter: 0,
      spotlight: "board",
      say: `${count(state.questions.length, "encrypted question")} from ${count(setters, "setter")}. The board can count them but can't read a single one. Sealing freezes the bank for good.`,
      move: { label: "The board seals the bank", doing: "Sealing the bank", done: "Bank sealed.", action: { kind: "seal" } },
    };
  }

  if (stage === "lapsed") {
    return {
      chapter: 0,
      spotlight: "band",
      say: "The start time passed before the bank was sealed, so this exam can't run.",
      wait: "Deploy a fresh exam to run the story again.",
    };
  }

  if (stage === "sealed") {
    return {
      chapter: 1,
      spotlight: "public",
      say: "No paper exists yet, so there is nothing to steal. The public sees only scrambled text, and nobody knows which questions will be picked.",
      ...skipTo(state.releaseTime, "Skip to zero hour", "It's zero hour.", `Zero hour is at ${timeOfDay(state.releaseTime)}.`),
    };
  }

  if (stage === "zero-hour" || stage === "drawing") {
    return {
      chapter: 2,
      spotlight: "band",
      say: "Anyone can start the draw. Chainlink's random number picks the paper box by box, spares included, and nobody can choose it.",
      move: {
        label: stage === "drawing" ? "Finish the draw" : "Draw the paper",
        doing: "Asking for the draw",
        done: "Paper drawn.",
        action: { kind: "draw" },
      },
    };
  }

  if (stage === "missed") {
    return {
      chapter: 2,
      spotlight: "band",
      say: "Nobody drew the paper before the exam ended, so no paper was ever made.",
      wait: "Deploy a fresh exam to run the story again.",
    };
  }

  if (stage === "exam") {
    const unposted = state.paper.filter((slot) => !slot.keysPosted);
    if (unposted.length === 0) {
      return {
        chapter: 6,
        spotlight: "centre",
        say: "Every centre can read the whole paper. Anyone watching the chain still sees only keys locked to the centres.",
        ...skipTo(state.endTime, "Skip to the end of the exam", "The exam is over.", `The exam ends at ${timeOfDay(state.endTime)}.`),
      };
    }

    // One question is held back to show a late key and a spare, if its box has one.
    const heldBack = unposted.find((slot) => !slot.spare && spareLeft(state, slot.box)) ?? null;
    const onTime = unposted.filter((slot) => slot.id !== heldBack?.id && now <= slot.keyDeadline);
    if (onTime.length > 0) {
      const spares = onTime.every((slot) => slot.spare);
      const owner = roleOf(onTime[0].setter) ?? undefined;
      if (spares) {
        return {
          chapter: 5,
          spotlight: "setter",
          setter: owner,
          say: `The spare's own setter, ${who(onTime[0])}, gets a fresh ${state.keyWindow} seconds and posts its key.`,
          move: {
            label: `${who(onTime[0])} posts the spare's key`,
            doing: "Locking and posting keys",
            done: "Spare's key posted.",
            action: { kind: "post", ids: onTime.map((slot) => slot.id) },
          },
        };
      }
      return {
        chapter: 3,
        spotlight: "centre",
        setter: owner,
        say: heldBack
          ? `Setters lock every key to both centres, so only centres can open the paper. ${who(heldBack)} holds back question ${number(heldBack)} to show what happens when a key is late.`
          : "Setters lock every key to both centres, so only centres can open the paper.",
        move: {
          label: heldBack ? "Setters post keys, all but one" : "Setters post their keys",
          doing: "Locking and posting keys",
          done: "Keys posted.",
          action: { kind: "post", ids: onTime.map((slot) => slot.id) },
        },
      };
    }

    if (heldBack && now <= heldBack.keyDeadline) {
      return {
        chapter: 4,
        spotlight: "centre",
        setter: roleOf(heldBack.setter) ?? undefined,
        say: `${who(heldBack)} lets the ${state.keyWindow}-second key window run out on question ${number(heldBack)}.`,
        ...skipTo(
          heldBack.keyDeadline + 1,
          "Let the key window run out",
          "The key is late.",
          `${who(heldBack)}'s key is due at ${timeOfDay(heldBack.keyDeadline)}.`,
        ),
      };
    }

    const late = unposted.filter((slot) => now > slot.keyDeadline);
    const replaceable = late.find((slot) => spareLeft(state, slot.box));
    if (replaceable) {
      return {
        chapter: 5,
        spotlight: "centre",
        say: "Anyone can bring in a spare. Which spare comes in was fixed by the same random number, so nobody gets to choose it.",
        move: {
          label: `Bring in a spare for question ${number(replaceable)}`,
          doing: "Bringing in a spare",
          done: "Spare brought in.",
          action: { kind: "replace", box: replaceable.box, slot: replaceable.slot },
        },
      };
    }
    const stuck = late[0] ?? unposted[0];
    return {
      chapter: 5,
      spotlight: "setter",
      setter: roleOf(stuck.setter) ?? undefined,
      say: `Question ${number(stuck)} has no spare left. ${who(stuck)} can still post the key until the exam ends.`,
      move: {
        label: `${who(stuck)} posts the late key`,
        doing: "Locking and posting keys",
        done: "Late key posted.",
        action: { kind: "post", ids: [stuck.id] },
      },
    };
  }

  if (stage === "revealing") {
    return {
      chapter: 6,
      spotlight: "setter",
      say: "After the end, setters make the bare keys public. The contract accepts only keys that match the fingerprints sealed before the exam.",
      move: { label: "Make every key public", doing: "Making keys public", done: "Every key is public.", action: { kind: "reveal" } },
    };
  }

  return {
    chapter: 7,
    spotlight: "public",
    say: "This browser redid every check from public data, without trusting the contract. The paper and the seven checks are in the Public pane.",
    wait: "End of the story.",
  };
}
