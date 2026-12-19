// The app's three hooks: the live exam, running an action, and async values.

import { useCallback, useEffect, useRef, useState } from "react";
import { chainNow } from "../lib/chain.ts";
import { explain, loadExam } from "../lib/zerohour.ts";
import type { Context, ExamState } from "../lib/zerohour.ts";

export interface ExamFeed {
  state: ExamState | null;
  now: number; // the chain's clock, ticking every second
  problem: string | null;
  refresh: () => Promise<void>;
}

/// Reads the exam every few seconds and keeps a ticking copy of the chain's clock.
export function useExam(ctx: Context, everyMs = 3000): ExamFeed {
  const [state, setState] = useState<ExamState | null>(null);
  const [clock, setClock] = useState<{ chain: number; wall: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const [next, chain] = await Promise.all([loadExam(ctx), chainNow(ctx.client)]);
      if (turn !== latest.current) return;
      setState(next);
      setClock({ chain, wall: Date.now() });
      setProblem(null);
    } catch {
      if (turn !== latest.current) return;
      setProblem(`Can't read the exam from ${ctx.deployment.rpcUrl}.`);
    }
  }, [ctx]);

  useEffect(() => {
    void refresh();
    const poll = setInterval(() => void refresh(), everyMs);
    const tick = setInterval(() => setTick((n) => n + 1), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [refresh, everyMs]);

  const now = clock ? clock.chain + Math.floor((Date.now() - clock.wall) / 1000) : 0;
  return { state, now, problem, refresh };
}

export interface Notice {
  kind: "ok" | "error";
  text: string;
}

export interface Action {
  busy: string | null; // what is running right now, if anything
  notice: Notice | null;
  run: (doing: string, done: string, work: () => Promise<void>) => Promise<boolean>;
  progress: (doing: string) => void; // updates what a long action says it is doing
}

/// Runs one action at a time, reports how it went, and re-reads the exam.
export function useAction(refresh: () => Promise<void>): Action {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const run = useCallback(
    async (doing: string, done: string, work: () => Promise<void>): Promise<boolean> => {
      setBusy(doing);
      setNotice(null);
      let ok = true;
      try {
        await work();
        setNotice({ kind: "ok", text: done });
      } catch (error) {
        ok = false;
        setNotice({ kind: "error", text: explain(error) });
      }
      await refresh();
      setBusy(null);
      return ok;
    },
    [refresh],
  );

  const progress = useCallback((doing: string) => setBusy((current) => (current === null ? null : doing)), []);

  return { busy, notice, run, progress };
}

/// The result of an async computation, or null until it is ready.
export function useAsync<T>(work: () => Promise<T>, deps: readonly unknown[]): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    work().then(
      (result) => {
        if (live) setValue(result);
      },
      () => {
        if (live) setValue(null);
      },
    );
    return () => {
      live = false;
    };
    // The caller lists what the computation depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return value;
}
