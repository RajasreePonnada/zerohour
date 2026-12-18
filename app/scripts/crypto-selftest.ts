// Self-test for the encryption library. Run with: npm run selftest

import assert from "node:assert/strict";
import { keccak256 } from "viem";
import {
  centreKeyPair,
  decryptQuestion,
  encryptQuestion,
  fingerprint,
  fromHex,
  lockKey,
  questionKeyFor,
  toHex,
  unlockKey,
} from "../src/lib/crypto.ts";
import { centreKeysFor, demoAccount, setterSeedFor } from "../src/lib/demo.ts";

let passed = 0;

async function check(name: string, run: () => Promise<void> | void): Promise<void> {
  await run();
  passed++;
  console.log(`ok  ${name}`);
}

async function rejects(run: () => Promise<unknown>): Promise<void> {
  let threw = false;
  try {
    await run();
  } catch {
    threw = true;
  }
  assert.ok(threw, "expected the operation to fail");
}

const setterSeed = await setterSeedFor(demoAccount("setterA"));
const otherSeed = await setterSeedFor(demoAccount("setterB"));
const centre1 = await centreKeysFor(demoAccount("centre1"));
const centre2 = await centreKeysFor(demoAccount("centre2"));
const text = "A disc rolls without slipping down an incline. Find its acceleration. (uses \u03b8, g)";

await check("fingerprint matches viem's keccak256", () => {
  const data = fromHex("0x00ff10abcdef");
  assert.equal(fingerprint(data), keccak256(toHex(data)));
});

await check("seeds are stable for one account and differ between accounts", async () => {
  assert.deepEqual(await setterSeedFor(demoAccount("setterA")), setterSeed);
  assert.notDeepEqual(setterSeed, otherSeed);
  assert.equal(setterSeed.length, 32);
});

await check("a question encrypts and decrypts", async () => {
  const q = await encryptQuestion(setterSeed, text);
  assert.equal(await decryptQuestion(q.ciphertext, q.key), text);
  assert.equal(q.key.length, 32);
  assert.equal(q.keyHash, fingerprint(q.key));
  assert.equal(q.cipherHash, fingerprint(q.ciphertext));
});

await check("the same text encrypts differently each time", async () => {
  const a = await encryptQuestion(setterSeed, text);
  const b = await encryptQuestion(setterSeed, text);
  assert.notEqual(a.cipherHash, b.cipherHash);
  assert.notEqual(a.keyHash, b.keyHash);
});

await check("the setter can re-derive a key from the ciphertext alone", async () => {
  const q = await encryptQuestion(setterSeed, text);
  assert.deepEqual(questionKeyFor(setterSeed, q.ciphertext), q.key);
});

await check("another setter's seed derives a different key that cannot decrypt", async () => {
  const q = await encryptQuestion(setterSeed, text);
  const wrong = questionKeyFor(otherSeed, q.ciphertext);
  assert.notDeepEqual(wrong, q.key);
  await rejects(() => decryptQuestion(q.ciphertext, wrong));
});

await check("a tampered ciphertext is rejected", async () => {
  const q = await encryptQuestion(setterSeed, text);
  const tampered = q.ciphertext.slice();
  tampered[tampered.length - 1] ^= 1;
  await rejects(() => decryptQuestion(tampered, q.key));
});

await check("centre key pairs are stable, distinct and 33-byte", async () => {
  assert.deepEqual((await centreKeysFor(demoAccount("centre1"))).publicKey, centre1.publicKey);
  assert.notDeepEqual(centre1.publicKey, centre2.publicKey);
  assert.equal(centre1.publicKey.length, 33);
  assert.deepEqual(centreKeyPair(new Uint8Array(32).fill(7)), centreKeyPair(new Uint8Array(32).fill(7)));
});

await check("a locked key opens for its centre and matches the onchain fingerprint", async () => {
  const q = await encryptQuestion(setterSeed, text);
  const locked = await lockKey(q.key, centre1.publicKey);
  const opened = await unlockKey(locked, centre1);
  assert.deepEqual(opened, q.key);
  assert.equal(fingerprint(opened), q.keyHash);
  assert.equal(await decryptQuestion(q.ciphertext, opened), text);
  assert.equal(locked.length, 33 + 12 + 32 + 16);
});

await check("a locked key does not open for another centre", async () => {
  const q = await encryptQuestion(setterSeed, text);
  const locked = await lockKey(q.key, centre1.publicKey);
  await rejects(() => unlockKey(locked, centre2));
});

await check("a tampered locked key is rejected", async () => {
  const q = await encryptQuestion(setterSeed, text);
  const locked = await lockKey(q.key, centre1.publicKey);
  locked[50] ^= 1;
  await rejects(() => unlockKey(locked, centre1));
});

await check("locking the same key twice gives different bytes", async () => {
  const q = await encryptQuestion(setterSeed, text);
  const a = await lockKey(q.key, centre1.publicKey);
  const b = await lockKey(q.key, centre1.publicKey);
  assert.notDeepEqual(a, b);
});

console.log(`\n${passed} checks passed`);
