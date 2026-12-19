// Built-in demo accounts for the LOCAL chain only.
//
// These are anvil's well-known test accounts. Their keys are public, so they
// must never hold anything of value or be used on a public network.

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

export function demoAccount(role: DemoRole): HDAccount {
  return mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: DEMO_ROLES[role].index });
}

/// An account with no role in the exam, for steps that anyone may take.
export function passerbyAccount(): HDAccount {
  return mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 5 });
}

/// The seed a setter's question keys are derived from.
export async function setterSeedFor(account: HDAccount): Promise<Uint8Array> {
  return seedFromSignature(await account.signMessage({ message: SETTER_SEED_MESSAGE }));
}

/// A centre's decryption key pair.
export async function centreKeysFor(account: HDAccount): Promise<CentreKeyPair> {
  return centreKeyPair(seedFromSignature(await account.signMessage({ message: CENTRE_SEED_MESSAGE })));
}
