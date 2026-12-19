import { useState } from "react";
import sampleBank from "../../data/questions.json";
import { toHex } from "../lib/crypto.ts";
import { setterSeedFor } from "../lib/demo.ts";
import { keysOwed, myQuestions, postLockedKeys, revealOwnKey, revealsOwed, submitQuestion } from "../lib/zerohour.ts";
import type { NewQuestion } from "../lib/zerohour.ts";
import { SetterView } from "../ui/SetterView.tsx";
import type { Receipt } from "../ui/SetterView.tsx";
import { count } from "../ui/format.ts";
import { useAsync } from "../ui/hooks.ts";
import type { PageProps } from "./BoardPage.tsx";

export function SetterPage({ ctx, state, now, account, action }: PageProps) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const seed = useAsync(() => setterSeedFor(account), [account.address]);
  // Re-decrypt only when the bank itself has changed, not on every poll.
  const mine = useAsync(
    async () => (seed ? myQuestions(state, account.address, seed) : null),
    [seed, account.address, state.questions.length],
  );

  // The demo bank leaves one easy question out so there is something to submit live.
  const easy = state.boxes[0];
  const held = sampleBank.boxes[0][sampleBank.boxes[0].length - 1];
  const sample: NewQuestion | null = easy && held && easy.size < easy.needed ? { box: 0, ...held } : null;

  const shownReceipt: Receipt | null = receipt && {
    ...receipt,
    ciphertextHex: ((): string | null => {
      const stored = state.questions.find((question) => question.cipherHash === receipt.cipherHash);
      return stored ? toHex(stored.ciphertext) : null;
    })(),
  };

  const submit = (question: NewQuestion): Promise<boolean> =>
    action.run("Encrypting and submitting", "Question submitted.", async () => {
      if (!seed) throw new Error("This account's keys aren't ready yet. Try again in a moment.");
      const sent = await submitQuestion(ctx, account, seed, question);
      setReceipt({
        text: question.text,
        cipherHash: sent.cipherHash,
        keyHash: sent.keyHash,
        ciphertextBytes: sent.ciphertextBytes,
        ciphertextHex: null,
      });
    });

  const postKeys = (): void => {
    const owed = keysOwed(state, account.address);
    void action.run("Locking and posting keys", `Keys posted for ${count(owed.length, "question")}.`, async () => {
      if (!seed) throw new Error("This account's keys aren't ready yet. Try again in a moment.");
      for (const slot of owed) await postLockedKeys(ctx, account, seed, state, slot.id);
    });
  };

  const reveal = (): void => {
    const owed = revealsOwed(state, account.address);
    void action.run("Making keys public", `Keys made public for ${count(owed.length, "question")}.`, async () => {
      if (!seed) throw new Error("This account's keys aren't ready yet. Try again in a moment.");
      for (const slot of owed) await revealOwnKey(ctx, account, seed, state, slot.id);
    });
  };

  return (
    <SetterView
      state={state}
      now={now}
      address={account.address}
      mine={mine}
      busy={action.busy}
      sample={sample}
      receipt={shownReceipt}
      onSubmit={submit}
      onPostKeys={postKeys}
      onReveal={reveal}
    />
  );
}
