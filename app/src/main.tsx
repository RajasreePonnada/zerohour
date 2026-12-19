import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { isLocal } from "./lib/chain.ts";
import { configureDemoAccounts } from "./lib/demo.ts";
import { demoPhrase, deployment, network } from "./lib/deployment.ts";
import "./styles.css";

/// What is still missing before the app can start, if anything.
function missingSetup(): string | null {
  if (deployment === null) {
    return network === "local"
      ? "No local deployment found. Start anvil, deploy, and run npm run seed."
      : "No testnet deployment found. Deploy first, then run npm run testnet:check.";
  }
  try {
    configureDemoAccounts(isLocal(deployment), demoPhrase);
  } catch (error) {
    return `${(error as Error).message} Run npm run testnet:accounts, then start the app again.`;
  }
  return null;
}

const missing = missingSetup();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {missing !== null || deployment === null ? (
      <main className="sheet">
        <h1 className="wordmark">ZeroHour</h1>
        <p className="problem">{missing}</p>
      </main>
    ) : (
      <App deployment={deployment} />
    )}
  </StrictMode>,
);
