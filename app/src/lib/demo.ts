// The demo's built-in accounts: one phrase, one account per role.
//
// On the LOCAL chain the phrase is anvil's well-known test phrase. Its keys are
// public, so those accounts must never be used on a public network.
// On a public test network the phrase is a private one that never enters the
// repository; configureDemoAccounts() switches to it.

import { mnemonicToAccount } from "viem/accounts";
import type { HDAccount } from "viem/accounts";
import { CENTRE_SEED_MESSAGE, SETTER_SEED_MESSAGE, centreKeyPair, seedFromSignature } from "./crypto.ts";
import type { CentreKeyPair } from "./crypto.ts";

export const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";

export const DEMO_ROLES = {
  board: { index: 0, label: "Exam board" },
  setterA: { index: 1, label: "Setter A" },
  setterB: { index: 2, label: "Setter B" },
  centre1: { index: 3, label: "Centre 1" },
  centre2: { index: 4, label: "Centre 2" },
} as const;

export type DemoRole = keyof typeof DEMO_ROLES;

export const SETTER_ROLES: DemoRole[] = ["setterA", "setterB"];
export const CENTRE_ROLES: DemoRole[] = ["centre1", "centre2"];

let phrase = ANVIL_MNEMONIC;

/// Chooses which accounts the demo uses. Call once, before any account is needed.
export function configureDemoAccounts(local: boolean, privatePhrase?: string): void {
  if (local) {
    phrase = ANVIL_MNEMONIC;
    return;
  }
  const cleaned = (privatePhrase ?? "").trim().replace(/^"|"$/g, "").trim();
  if (cleaned === "") throw new Error("No demo accounts are set up for this network.");
  if (cleaned === ANVIL_MNEMONIC) {
    throw new Error("The local chain's public test accounts must not be used on a public network.");
  }
  phrase = cleaned;
}

/// True while the accounts are the public local-chain ones.
export function usingPublicTestAccounts(): boolean {
  return phrase === ANVIL_MNEMONIC;
}

export function demoAccount(role: DemoRole): HDAccount {
  return mnemonicToAccount(phrase, { addressIndex: DEMO_ROLES[role].index });
}

/// An account with no role in the exam, for steps that anyone may take.
export function passerbyAccount(): HDAccount {
  return mnemonicToAccount(phrase, { addressIndex: 5 });
}

/// The seed a setter's question keys are derived from.
export async function setterSeedFor(account: HDAccount): Promise<Uint8Array> {
  return seedFromSignature(await account.signMessage({ message: SETTER_SEED_MESSAGE }));
}

/// A centre's decryption key pair.
export async function centreKeysFor(account: HDAccount): Promise<CentreKeyPair> {
  return centreKeyPair(seedFromSignature(await account.signMessage({ message: CENTRE_SEED_MESSAGE })));
}
