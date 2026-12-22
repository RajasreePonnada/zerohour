import { useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import type { HDAccount } from "viem/accounts";
import { chainName, explorerUrl, isLocal, jumpTo, publicClientFor } from "./lib/chain.ts";
import type { Deployment } from "./lib/chain.ts";
import { DEMO_ROLES, centreKeysFor, demoAccount, passerbyAccount, setterSeedFor } from "./lib/demo.ts";
import type { DemoRole } from "./lib/demo.ts";
import { completeDraw } from "./lib/zerohour.ts";
import { BoardPage } from "./pages/BoardPage.tsx";
import { CentrePage } from "./pages/CentrePage.tsx";
import { SetterPage } from "./pages/SetterPage.tsx";
import { VerifyPage } from "./pages/VerifyPage.tsx";
import { Desk, PANE_ORDER, Pane } from "./ui/Desk.tsx";
import { Lenses, followedQuestion, readLens } from "./ui/Lenses.tsx";
import type { PaneId } from "./ui/Desk.tsx";
import { Masthead } from "./ui/Masthead.tsx";
import { StatusBar } from "./ui/StatusBar.tsx";
import { shortHex } from "./ui/format.ts";
import { StoryBar } from "./ui/StoryBar.tsx";
import { useAction, useAsync, useExam } from "./ui/hooks.ts";
import { storyStep } from "./ui/story.ts";
import type { SetterRole as StorySetter } from "./ui/story.ts";
import { turnsFor } from "./ui/turns.ts";

type SetterRole = "setterA" | "setterB";
type CentreRole = "centre1" | "centre2";

const DRAW_STEPS = {
  requesting: "Asking for the draw",
  waiting: "Waiting for the random number",
  drawing: "Drawing the paper",
} as const;

function storyFromAddressBar(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).has("story");
}

function focusFromAddressBar(): PaneId | null {
  if (typeof window === "undefined") return null;
  const wanted = window.location.hash.slice(1);
  return (PANE_ORDER as string[]).includes(wanted) ? (wanted as PaneId) : null;
}

export function App({ deployment }: { deployment: Deployment }) {
  const ctx = useMemo(() => ({ deployment, client: publicClientFor(deployment) }), [deployment]);
  const local = isLocal(deployment);
  const feed = useExam(ctx, local ? 3000 : 8000);

  // Each pane runs its own actions, so the board can seal while a setter submits.
  const bandAction = useAction(feed.refresh);
  const boardAction = useAction(feed.refresh);
  const setterAction = useAction(feed.refresh);
  const centreAction = useAction(feed.refresh);
  const publicAction = useAction(feed.refresh);
  const storyAction = useAction(feed.refresh);

  const [setterRole, setSetterRole] = useState<SetterRole>("setterA");
  const [centreRole, setCentreRole] = useState<CentreRole>("centre1");
  const [focus, setFocus] = useState<PaneId | null>(focusFromAddressBar);
  const [story, setStory] = useState<boolean>(storyFromAddressBar);
  const [lensesShown, setLensesShown] = useState(true);

  useEffect(() => {
    const search = story ? "?story" : "";
    const url = `${window.location.pathname}${search}${focus ? `#${focus}` : ""}`;
    window.history.replaceState(null, "", url);
  }, [focus, story]);

  const accounts = useMemo(() => {
    const roles = Object.keys(DEMO_ROLES) as DemoRole[];
    const byRole = Object.fromEntries(roles.map((role) => [role, demoAccount(role)])) as Record<DemoRole, HDAccount>;
    return { ...byRole, public: passerbyAccount() };
  }, []);
  const addressOf = useMemo(
    () => Object.fromEntries((Object.keys(DEMO_ROLES) as DemoRole[]).map((role) => [role, accounts[role].address])) as Record<DemoRole, Address>,
    [accounts],
  );
  const nameOf = useMemo(() => {
    const names = new Map<string, string>();
    for (const role of Object.keys(DEMO_ROLES) as DemoRole[]) names.set(accounts[role].address.toLowerCase(), DEMO_ROLES[role].label);
    names.set(accounts.public.address.toLowerCase(), "Public");
    return (address: string): string => names.get(address.toLowerCase()) ?? shortHex(address);
  }, [accounts]);
  const roleOf = useMemo(() => {
    const roles: StorySetter[] = ["setterA", "setterB"];
    return (address: Address): StorySetter | null =>
      roles.find((role) => accounts[role].address.toLowerCase() === address.toLowerCase()) ?? null;
  }, [accounts]);
  const seeds = useAsync(
    async () => ({ setterA: await setterSeedFor(accounts.setterA), setterB: await setterSeedFor(accounts.setterB) }),
    [accounts],
  );

  const lensCentreKeys = useAsync(() => centreKeysFor(accounts.centre1), [accounts]);
  // Re-read the four views only when what they show can have changed.
  const lensKey = feed.state
    ? `${followedQuestion(feed.state)?.id}:${feed.state.lockedKeys.length}:${Object.keys(feed.state.revealedKeys).length}`
    : "";
  const lensTexts = useAsync(
    async () =>
      story && feed.state ? readLens(feed.state, accounts.centre1.address, lensCentreKeys, seeds, roleOf) : null,
    [story, lensKey, lensCentreKeys, seeds],
  );

  const step = story && feed.state ? storyStep(feed.state, feed.now, local, nameOf, roleOf) : null;
  // Story mode shows the setter it is talking about.
  const storySetter = step?.setter;
  useEffect(() => {
    if (storySetter) setSetterRole(storySetter);
  }, [storySetter]);

  const masthead = (
    <Masthead network={chainName(deployment)} contract={deployment.zeroHour} contractPage={explorerUrl(deployment, deployment.zeroHour)}>
      <button type="button" className="story-toggle" aria-pressed={story} onClick={() => setStory(!story)}>
        Story mode
      </button>
    </Masthead>
  );
  const { state, now } = feed;

  if (!state) {
    return (
      <main className="desk">
        <header className="band">{masthead}</header>
        <p className="problem" role="status">
          {feed.problem ? (
            <>
              {feed.problem}{" "}
              {local ? (
                <>
                  Start the local chain with <code>anvil</code>, deploy, run <code>npm run seed</code>, and this page
                  will pick it up.
                </>
              ) : (
                "Check the connection. This page keeps trying."
              )}
            </>
          ) : (
            "Reading the exam from the chain…"
          )}
        </p>
      </main>
    );
  }

  const turns = turnsFor(state, now, addressOf);
  const turnFor = (pane: PaneId): string | null =>
    turns
      .filter((turn) => turn.pane === pane)
      .map((turn) => turn.text)
      .join(" ") || null;
  const hasTurn = (role: DemoRole): boolean => turns.some((turn) => turn.role === role);
  const shared = { ctx, state, now, nameOf };
  const paneProps = (id: PaneId) => ({
    id,
    turn: turnFor(id),
    focused: focus === id,
    onFocus: (on: boolean) => setFocus(on ? id : null),
    spotlit: step?.spotlight === id,
  });
  const shows = (id: PaneId): boolean => focus === null || focus === id;

  return (
    <Desk
      focus={focus}
      spotlight={step !== null}
      story={
        step && (
          <StoryBar
            step={step}
            ctx={ctx}
            state={state}
            accounts={accounts}
            seeds={seeds}
            roleOf={roleOf}
            action={storyAction}
            lensesShown={lensesShown}
            onToggleLenses={() => setLensesShown(!lensesShown)}
            onExit={() => setStory(false)}
            lenses={
              <Lenses state={state} now={now} centreName={DEMO_ROLES.centre1.label} texts={lensTexts} nameOf={nameOf} />
            }
          />
        )
      }
      band={
        <StatusBar
          state={state}
          now={now}
          local={local}
          busy={bandAction.busy}
          notice={bandAction.notice}
          masthead={masthead}
          onDraw={() =>
            void bandAction.run("Asking for the draw", "Paper drawn.", () =>
              completeDraw(ctx, accounts.public, (step) => bandAction.progress(DRAW_STEPS[step])),
            )
          }
          onJump={(timestamp) => void bandAction.run("Moving the local clock", "Clock moved.", () => jumpTo(deployment, timestamp))}
          spotlit={step?.spotlight === "band"}
        />
      }
    >
      {shows("board") && (
        <Pane {...paneProps("board")} busy={boardAction.busy} notice={boardAction.notice}>
          <BoardPage {...shared} account={accounts.board} action={boardAction} />
        </Pane>
      )}
      {shows("setter") && (
        <Pane
          {...paneProps("setter")}
          busy={setterAction.busy}
          notice={setterAction.notice}
          subRoles={{
            options: [
              { id: "setterA", label: "Setter A", hasTurn: hasTurn("setterA") },
              { id: "setterB", label: "Setter B", hasTurn: hasTurn("setterB") },
            ],
            current: setterRole,
            onChange: (id) => setSetterRole(id as SetterRole),
          }}
        >
          <SetterPage key={setterRole} {...shared} account={accounts[setterRole]} action={setterAction} />
        </Pane>
      )}
      {shows("centre") && (
        <Pane
          {...paneProps("centre")}
          busy={centreAction.busy}
          notice={centreAction.notice}
          subRoles={{
            options: [
              { id: "centre1", label: "Centre 1", hasTurn: hasTurn("centre1") },
              { id: "centre2", label: "Centre 2", hasTurn: hasTurn("centre2") },
            ],
            current: centreRole,
            onChange: (id) => setCentreRole(id as CentreRole),
          }}
        >
          <CentrePage key={centreRole} {...shared} account={accounts[centreRole]} action={centreAction} local={local} />
        </Pane>
      )}
      {shows("public") && (
        <Pane {...paneProps("public")} busy={publicAction.busy} notice={publicAction.notice}>
          <VerifyPage {...shared} account={accounts.public} action={publicAction} />
        </Pane>
      )}
    </Desk>
  );
}
