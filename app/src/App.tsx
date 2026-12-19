import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { HDAccount } from "viem/accounts";
import { isLocal, jumpTo, publicClientFor } from "./lib/chain.ts";
import type { Deployment } from "./lib/chain.ts";
import { DEMO_ROLES, demoAccount, passerbyAccount } from "./lib/demo.ts";
import type { DemoRole } from "./lib/demo.ts";
import { completeDraw } from "./lib/zerohour.ts";
import { BoardPage } from "./pages/BoardPage.tsx";
import { CentrePage } from "./pages/CentrePage.tsx";
import { SetterPage } from "./pages/SetterPage.tsx";
import { Masthead } from "./ui/Masthead.tsx";
import { StatusBar } from "./ui/StatusBar.tsx";
import { shortHex } from "./ui/format.ts";
import { useAction, useExam } from "./ui/hooks.ts";

type View = DemoRole | "public";

const VIEWS: { id: View; label: string }[] = [
  ...(Object.keys(DEMO_ROLES) as DemoRole[]).map((id) => ({ id, label: DEMO_ROLES[id].label as string })),
  { id: "public", label: "Public" },
];

function viewFromAddressBar(): View {
  if (typeof window === "undefined") return "board";
  const wanted = window.location.hash.slice(1);
  return VIEWS.some((view) => view.id === wanted) ? (wanted as View) : "board";
}

export function App({ deployment }: { deployment: Deployment }) {
  const ctx = useMemo(() => ({ deployment, client: publicClientFor(deployment) }), [deployment]);
  const [view, setView] = useState<View>(viewFromAddressBar);
  const feed = useExam(ctx);
  const action = useAction(feed.refresh);
  const local = isLocal(deployment);

  // The built-in accounts and the names shown for them.
  const accounts = useMemo(() => {
    const byView = new Map<View, HDAccount>();
    for (const { id } of VIEWS) byView.set(id, id === "public" ? passerbyAccount() : demoAccount(id));
    return byView;
  }, []);
  const nameOf = useMemo(() => {
    const names = new Map<string, string>();
    for (const { id, label } of VIEWS) names.set(accounts.get(id)!.address.toLowerCase(), label);
    return (address: string): string => names.get(address.toLowerCase()) ?? shortHex(address);
  }, [accounts]);
  const account = accounts.get(view)!;

  useEffect(() => {
    window.location.hash = view;
  }, [view]);

  if (!local) {
    return (
      <main className="sheet">
        <h1 className="wordmark">ZeroHour</h1>
        <p className="problem">This build only runs against the local test chain. The public test network comes next.</p>
      </main>
    );
  }

  const { state, now } = feed;
  const pageProps = state && { ctx, state, now, account, action, nameOf };

  return (
    <main className="sheet">
      <Masthead views={VIEWS} current={view} onChange={setView} />

      {!state || !pageProps ? (
        <p className="problem" role="status">
          {feed.problem ? (
            <>
              {feed.problem} Start the local chain with <code>anvil</code>, deploy, run <code>npm run seed</code>, and
              this page will pick it up.
            </>
          ) : (
            "Reading the exam from the chain…"
          )}
        </p>
      ) : (
        <>
          <StatusBar
            state={state}
            now={now}
            local={local}
            busy={action.busy}
            onDraw={() => void action.run("Drawing the paper", "Paper drawn.", () => completeDraw(ctx, account))}
            onJump={(timestamp) =>
              void action.run("Moving the local clock", "Clock moved.", () => jumpTo(deployment, timestamp))
            }
          />

          <p className={`notice ${action.notice?.kind ?? ""}`} role="status" aria-live="polite">
            {action.busy ? `${action.busy}…` : (action.notice?.text ?? "")}
            {feed.problem && !action.busy ? ` ${feed.problem} Showing the last state read.` : ""}
          </p>

          {view === "board" && <BoardPage {...pageProps} />}
          {(view === "setterA" || view === "setterB") && <SetterPage key={view} {...pageProps} />}
          {(view === "centre1" || view === "centre2") && <CentrePage key={view} {...pageProps} local={local} />}
          {view === "public" && (
            <ComingNext title="Public check">
              This is where anyone checks the exam from public data alone: that the draw followed the random number and
              that every question matches the bank sealed beforehand. It is the next page to be built. Until then, the
              draw button above already works from this view, because anyone may start the draw.
            </ComingNext>
          )}

          <footer className="colophon">
            Signed in as {nameOf(account.address)}, <span className="hex">{shortHex(account.address)}</span>, a built-in
            account of the local test chain. Contract <span className="hex">{shortHex(deployment.zeroHour)}</span>.
          </footer>
        </>
      )}
    </main>
  );
}

function ComingNext({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="part">
      <h2>{title}</h2>
      <div className="part-body">
        <p className="empty">{children}</p>
      </div>
    </section>
  );
}
