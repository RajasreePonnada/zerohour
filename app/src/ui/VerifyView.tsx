// What anyone can check, with no account and no trust in the board: the
// record on the public chain, re-examined in this browser.

import type { ReactNode } from "react";
import { toHex } from "../lib/crypto.ts";
import type { Audit, Verdict } from "../lib/verify.ts";
import { PHASE } from "../lib/zerohour.ts";
import type { ExamState } from "../lib/zerohour.ts";
import { boxName } from "./BoardView.tsx";
import { count, minutesText, shortHex, span, timeOfDay } from "./format.ts";

export interface VerifyViewProps {
  state: ExamState;
  report: Audit | null; // null while this browser is still working through the record
}

const VERDICT_TEXT: Record<Verdict, string> = { pass: "Passed", fail: "Failed", pending: "Not yet" };

export function VerifyView({ state, report }: VerifyViewProps) {
  const sample = state.questions[0];

  return (
    <>
      <section className="part">
        <h2>Checks</h2>
        <div className="part-body">
          {report === null ? (
            <p className="empty">Reading the public record and redoing each check in this browser…</p>
          ) : (
            <>
              <p className={`lede${hasFailure(report) ? " short" : ""}`}>{summary(report)}</p>
              <table className="checks">
                <thead>
                  <tr>
                    <th scope="col">Check</th>
                    <th scope="col">Result</th>
                    <th scope="col">What this browser found</th>
                  </tr>
                </thead>
                <tbody>
                  {rows(state, report).map((row) => (
                    <tr key={row.check}>
                      <th scope="row">{row.check}</th>
                      <td className={`verdict ${row.verdict}`}>{VERDICT_TEXT[row.verdict]}</td>
                      <td>{row.found}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="aside">
                Each check is redone here from the public record. The contract's own answer is used only as a second
                opinion.
              </p>
            </>
          )}
        </div>
      </section>

      {state.phase === PHASE.Drawn && report !== null && (
        <section className="part">
          <h2>Paper</h2>
          <div className="part-body">
            <p className="lede">
              {report.questions.revealed === 0
                ? "The paper has been drawn, but the public can't read it. Only the question numbers are known."
                : `${report.questions.revealed} of ${count(report.questions.total, "question")} can be read by anyone now.`}
            </p>
            <article className="exam-paper">
              <header>
                <h3>{[...new Set(state.boxes.map((box) => box.subject))].join(" and ")}</h3>
                <p>
                  <span>{count(report.paperText.length, "question")}</span>
                  <span>Time: {state.durationMinutes} minutes</span>
                </p>
              </header>
              <ol>
                {report.paperText.map((question, index) => (
                  <li key={`${question.box}-${question.slot}`}>
                    <span className="q-number">{index + 1}.</span>
                    <div className="q-body">
                      {question.matches === true && <p className="q-text">{question.text}</p>}
                      {question.matches === null && (
                        <p className="q-locked">
                          <span className="lock-bar" aria-hidden="true" />
                          <span>Locked until {timeOfDay(state.endTime)}</span>
                        </p>
                      )}
                      {question.matches === false && (
                        <p className="q-missing">The key made public doesn't open this question.</p>
                      )}
                      <p className="q-meta">Bank question no. {question.id}</p>
                    </div>
                    <span className="q-marks">[{minutesText(state.boxes[question.box].minutesX10)} min]</span>
                  </li>
                ))}
              </ol>
              <footer>Rebuilt from public data</footer>
            </article>
          </div>
        </section>
      )}

      <section className="part">
        <h2>Public record</h2>
        <div className="part-body">
          {sample === undefined ? (
            <p className="empty">No question has been submitted yet.</p>
          ) : (
            <>
              <p className="lede">
                Anyone can read the chain. This is question no. {sample.id} exactly as it is stored there, one of{" "}
                {state.questions.length}:
              </p>
              <p className="hex wrap">{toHex(sample.ciphertext)}</p>
              <p className="aside">
                Its labels are public: {sample.chapter} ({boxName(state.boxes[sample.box])}),{" "}
                {minutesText(state.boxes[sample.box].minutesX10)} min. Its text is not, unless it is drawn and the exam
                has ended.
              </p>
            </>
          )}
        </div>
      </section>
    </>
  );
}

function hasFailure(report: Audit): boolean {
  return verdictsOf(report).includes("fail");
}

function verdictsOf(report: Audit): Verdict[] {
  return [report.bank, report.timing, report.draw, report.paper, report.delivery, report.secrecy, report.questions].map(
    (part) => part.verdict,
  );
}

function summary(report: Audit): string {
  const verdicts = verdictsOf(report);
  const passed = verdicts.filter((verdict) => verdict === "pass").length;
  const failed = verdicts.filter((verdict) => verdict === "fail").length;
  if (failed === 1 && report.delivery.verdict === "fail") {
    const missing = report.delivery.total - report.delivery.delivered;
    return `The record holds together, but ${count(missing, "question")} never reached the centres. Candidates sat an incomplete paper, and anyone can see that.`;
  }
  if (failed > 0) return "A check failed. This exam's public record doesn't hold together.";
  if (report.allPassed) {
    return `All ${verdicts.length} checks pass. The paper came from the sealed bank, picked by the public random number, reached every centre, and no key was public before the exam ended.`;
  }
  return `${passed} of ${verdicts.length} checks pass so far. The rest become possible as the exam moves on.`;
}

function rows(state: ExamState, report: Audit): { check: string; verdict: Verdict; found: ReactNode }[] {
  const { bank, timing, draw, paper, delivery, secrecy, questions } = report;
  const noPaper = "No paper has been drawn yet.";

  return [
    {
      check: "The bank is the one that was sealed",
      verdict: bank.verdict,
      found:
        bank.verdict === "fail"
          ? bank.damaged.length > 0
            ? `The stored text of ${count(bank.damaged.length, "question")} doesn't match its fingerprint.`
            : "The stored questions don't add up to the bank's fingerprint."
          : bank.verdict === "pending"
            ? `The bank is still open, with ${count(bank.count, "question")}. The record is consistent so far.`
            : (
                <>
                  {count(bank.count, "encrypted question")} add up to <span className="hex">{shortHex(bank.digest, 8, 6)}</span>, the
                  fingerprint fixed at sealing.
                </>
              ),
    },
    {
      check: "The draw did not start early",
      verdict: timing.verdict,
      found:
        timing.verdict === "pending"
          ? `Nobody has asked for the draw. It is refused before ${timeOfDay(state.releaseTime)}.`
          : timing.verdict === "fail"
            ? `Asked for at ${timeOfDay(timing.requestedAt)}, before the start time.`
            : `Asked for at ${timeOfDay(timing.requestedAt)}, ${span(timing.requestedAt - state.releaseTime)} after the start time.`,
    },
    {
      check: "The draw follows the random number",
      verdict: draw.verdict,
      found:
        draw.verdict === "pending"
          ? noPaper
          : draw.verdict === "fail"
            ? "Redoing the draw from the public random number gives different questions."
            : `Redone here from the public random number: the same ${count(draw.drawnCount, "question")}, in the same order.`,
    },
    {
      check: "The paper is that draw and nothing else",
      verdict: paper.verdict,
      found:
        paper.verdict === "pending"
          ? noPaper
          : paper.verdict === "fail"
            ? "The paper holds a question the draw and its spares don't account for."
            : paper.replaced === 0
              ? "The first questions drawn in each box. None was replaced."
              : paper.replaced === 1
                ? "1 question was replaced by the next spare in line."
                : `${paper.replaced} questions were replaced, each by the next spare in line.`,
    },
    {
      check: "Every question reached the centres",
      verdict: delivery.verdict,
      found:
        delivery.total === 0
          ? noPaper
          : delivery.verdict === "pass"
            ? `Keys for all ${delivery.total} questions were posted to the centres before the exam ended.`
            : delivery.verdict === "fail"
              ? `Keys for ${count(delivery.total - delivery.delivered, "question")} never reached the centres before the exam ended.`
              : `${delivery.delivered} of ${count(delivery.total, "key")} posted to the centres so far.`,
    },
    {
      check: "No key was public during the exam",
      verdict: secrecy.verdict,
      found:
        secrecy.firstRevealAt === null
          ? "No bare key is on the chain."
          : secrecy.verdict === "fail"
            ? `A bare key appeared at ${timeOfDay(secrecy.firstRevealAt)}, before the exam ended.`
            : `The first bare key appeared at ${timeOfDay(secrecy.firstRevealAt)}, ${span(secrecy.firstRevealAt - state.endTime)} after the exam ended.`,
    },
    {
      check: "Every question matches the sealed bank",
      verdict: questions.verdict,
      found:
        questions.verdict === "fail"
          ? `The key made public for ${count(questions.wrong.length, "question")} doesn't fit.`
          : questions.total === 0
            ? noPaper
            : questions.verdict === "pass"
              ? `All ${questions.total} public keys open their questions, and each matches its sealed fingerprint.`
              : `${questions.revealed} of ${count(questions.total, "key")} public so far.`,
    },
  ];
}
