// The name, and which network and contract the desk is watching.

import { shortHex } from "./format.ts";

export interface MastheadProps {
  network: string;
  contract: string;
  contractPage: string | null;
}

export function Masthead({ network, contract, contractPage }: MastheadProps) {
  return (
    <div className="masthead">
      <h1 className="wordmark">ZeroHour</h1>
      <p className="network">
        On {network}. Contract{" "}
        {contractPage ? (
          <a className="hex" href={contractPage} target="_blank" rel="noreferrer">
            {shortHex(contract)}
          </a>
        ) : (
          <span className="hex">{shortHex(contract)}</span>
        )}
      </p>
    </div>
  );
}
