// The name, and which network and contract the desk is watching.

import type { ReactNode } from "react";
import { shortHex } from "./format.ts";

export interface MastheadProps {
  network: string;
  contract: string;
  contractPage: string | null;
  children?: ReactNode; // extra controls, such as the story mode switch
}

export function Masthead({ network, contract, contractPage, children }: MastheadProps) {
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
      {children}
    </div>
  );
}
