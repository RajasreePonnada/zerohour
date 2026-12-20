import { jumpTo } from "../lib/chain.ts";
import { toHex } from "../lib/crypto.ts";
import { centreKeysFor } from "../lib/demo.ts";
import { flagBadKey, openPaper, replaceNoShow, revealKey } from "../lib/zerohour.ts";
import { CentreView } from "../ui/CentreView.tsx";
import { count } from "../ui/format.ts";
import { useAsync } from "../ui/hooks.ts";
import type { PageProps } from "./BoardPage.tsx";

export function CentrePage({ ctx, state, now, account, action, nameOf, local }: PageProps & { local: boolean }) {
  const keys = useAsync(() => centreKeysFor(account), [account.address]);
  const registered = state.centres.find((centre) => centre.address.toLowerCase() === account.address.toLowerCase());
  const registeredKey = registered ? toHex(registered.publicKey) : null;
  const keyMatches = keys && registeredKey ? toHex(keys.publicKey) === registeredKey : null;

  // Re-open only when the paper or the posted keys have changed, not on every poll.
  const paperKey = `${state.paper.map((slot) => slot.id).join(",")}:${state.lockedKeys.length}`;
  const opened = useAsync(
    async () => (keys && state.paper.length > 0 ? openPaper(state, account.address, keys) : null),
    [keys, account.address, paperKey],
  );

  const reveal = (): void => {
    const holding = (opened ?? []).filter((question) => question.key !== null && !state.revealedKeys[question.id]);
    void action.run("Making keys public", `Keys made public for ${count(holding.length, "question")}.`, async () => {
      for (const question of holding) await revealKey(ctx, account, question.id, question.key!);
    });
  };

  return (
    <CentreView
      state={state}
      now={now}
      name={nameOf(account.address)}
      nameOf={nameOf}
      registeredKey={registeredKey}
      keyMatches={keyMatches}
      opened={opened}
      busy={action.busy}
      local={local}
      onFlag={(id) => void action.run("Flagging the key", "Key flagged.", async () => void (await flagBadKey(ctx, account, id)))}
      onReplace={(box, slot) =>
        void action.run(
          "Bringing in a spare",
          `Spare brought in. Its setter has ${state.keyWindow} seconds to post the key; see the Setters pane.`,
          async () => void (await replaceNoShow(ctx, account, box, slot)),
        )
      }
      onReveal={reveal}
      onSkipTo={(timestamp) =>
        void action.run("Moving the local clock", "Clock moved.", () => jumpTo(ctx.deployment, timestamp))
      }
    />
  );
}
