import type { HDAccount } from "viem/accounts";
import { CENTRE_ROLES, DEMO_ROLES, centreKeysFor, demoAccount } from "../lib/demo.ts";
import { registerCentre, sealBank } from "../lib/zerohour.ts";
import type { Context, ExamState } from "../lib/zerohour.ts";
import { BoardView } from "../ui/BoardView.tsx";
import type { Action } from "../ui/hooks.ts";

export interface PageProps {
  ctx: Context;
  state: ExamState;
  now: number;
  account: HDAccount;
  action: Action;
  nameOf: (address: string) => string;
}

export function BoardPage({ ctx, state, now, account, action, nameOf }: PageProps) {
  const registered = new Set(state.centres.map((centre) => centre.address.toLowerCase()));
  const unregistered = CENTRE_ROLES.filter((role) => !registered.has(demoAccount(role).address.toLowerCase())).map((role) => ({
    label: DEMO_ROLES[role].label,
    onRegister: () => {
      const centre = demoAccount(role);
      void action.run(`Registering ${DEMO_ROLES[role].label}`, `${DEMO_ROLES[role].label} registered.`, async () => {
        const keys = await centreKeysFor(centre);
        await registerCentre(ctx, account, centre.address, keys.publicKey);
      });
    },
  }));

  return (
    <BoardView
      state={state}
      now={now}
      busy={action.busy}
      nameOf={nameOf}
      unregistered={unregistered}
      onSeal={() => void action.run("Sealing the bank", "Bank sealed.", async () => void (await sealBank(ctx, account)))}
    />
  );
}
