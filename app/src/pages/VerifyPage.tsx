import { audit, gatherEvidence } from "../lib/verify.ts";
import { VerifyView } from "../ui/VerifyView.tsx";
import { useAsync } from "../ui/hooks.ts";
import type { PageProps } from "./BoardPage.tsx";

export function VerifyPage({ ctx, state }: PageProps) {
  // Redo the checks only when something they depend on has changed, not on every poll.
  const recordKey = [
    state.phase,
    state.questions.length,
    state.bankDigest,
    state.drawSeed,
    state.paper.map((slot) => slot.id).join(","),
    Object.keys(state.revealedKeys).length,
    state.lockedKeys.length,
    state.chainTime >= state.endTime,
    state.drawVerified,
  ].join(":");
  const report = useAsync(async () => audit(state, await gatherEvidence(ctx, state)), [recordKey]);

  return <VerifyView state={state} report={report} />;
}
