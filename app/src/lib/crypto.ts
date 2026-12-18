// ZeroHour encryption.
//
// Questions: each question gets its own 32-byte key, derived from the setter's
// seed and a random salt stored in the ciphertext. The setter can therefore
// re-derive any of their keys from the ciphertext alone; nothing needs storing.
//
// Locked keys: a question key is locked for a centre with an ephemeral
// secp256k1 key exchange, so only that centre's private key can open it.
//
// Runs unchanged in the browser and in Node (both provide crypto.subtle).

import { secp256k1 } from "@noble/curves/secp256k1";
import { mapHashToField } from "@noble/curves/abstract/modular";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils";

export type Hex = `0x${string}`;

/// Messages a wallet signs to derive its ZeroHour secrets. Changing either one
/// changes every key derived from it.
export const SETTER_SEED_MESSAGE =
  "ZeroHour setter seed v1\n\nSign this only in the ZeroHour app. It derives the keys for your questions.";
export const CENTRE_SEED_MESSAGE =
  "ZeroHour centre seed v1\n\nSign this only in the ZeroHour app. It derives your centre's decryption key.";

const QUESTION_VERSION = 1;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;
const PUBLIC_KEY_BYTES = 33;
const QUESTION_HEADER_BYTES = 1 + SALT_BYTES + IV_BYTES;

const QUESTION_INFO = utf8ToBytes("zerohour/question-key/v1");
const CENTRE_INFO = utf8ToBytes("zerohour/centre-key/v1");
const LOCK_INFO = utf8ToBytes("zerohour/locked-key/v1");

// ------------------------------------------------------------------ helpers

export function toHex(bytes: Uint8Array): Hex {
  return `0x${bytesToHex(bytes)}`;
}

export function fromHex(hex: string): Uint8Array {
  return hexToBytes(hex.startsWith("0x") ? hex.slice(2) : hex);
}

/// keccak256, the fingerprint the contract stores for keys and ciphertexts.
export function fingerprint(bytes: Uint8Array): Hex {
  return toHex(keccak_256(bytes));
}

async function aesKey(raw: Uint8Array, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, [usage]);
}

async function aesEncrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const out = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    await aesKey(key, "encrypt"),
    data as BufferSource,
  );
  return new Uint8Array(out);
}

async function aesDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const out = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    await aesKey(key, "decrypt"),
    data as BufferSource,
  );
  return new Uint8Array(out);
}

// -------------------------------------------------------------------- seeds

/// Turns a wallet signature over one of the seed messages into a 32-byte seed.
export function seedFromSignature(signature: string): Uint8Array {
  return keccak_256(fromHex(signature));
}

// ---------------------------------------------------------------- questions

export interface EncryptedQuestion {
  ciphertext: Uint8Array; // version | salt | iv | AES-GCM(question text)
  key: Uint8Array; // the question's 32-byte key
  keyHash: Hex; // keccak256(key), stored onchain
  cipherHash: Hex; // keccak256(ciphertext), stored onchain
}

function deriveQuestionKey(setterSeed: Uint8Array, salt: Uint8Array): Uint8Array {
  return hkdf(sha256, setterSeed, salt, QUESTION_INFO, KEY_BYTES);
}

/// Encrypts one question for the bank.
export async function encryptQuestion(setterSeed: Uint8Array, text: string): Promise<EncryptedQuestion> {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = deriveQuestionKey(setterSeed, salt);
  const body = await aesEncrypt(key, iv, utf8ToBytes(text));
  const ciphertext = concatBytes(new Uint8Array([QUESTION_VERSION]), salt, iv, body);
  return { ciphertext, key, keyHash: fingerprint(key), cipherHash: fingerprint(ciphertext) };
}

/// Re-derives a question's key from the setter's seed and the ciphertext.
export function questionKeyFor(setterSeed: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  if (ciphertext.length <= QUESTION_HEADER_BYTES || ciphertext[0] !== QUESTION_VERSION) {
    throw new Error("Not a ZeroHour question ciphertext");
  }
  return deriveQuestionKey(setterSeed, ciphertext.slice(1, 1 + SALT_BYTES));
}

/// Decrypts a question with its key. Throws if the key or the text is wrong.
export async function decryptQuestion(ciphertext: Uint8Array, key: Uint8Array): Promise<string> {
  if (ciphertext.length <= QUESTION_HEADER_BYTES || ciphertext[0] !== QUESTION_VERSION) {
    throw new Error("Not a ZeroHour question ciphertext");
  }
  const iv = ciphertext.slice(1 + SALT_BYTES, QUESTION_HEADER_BYTES);
  const body = ciphertext.slice(QUESTION_HEADER_BYTES);
  return new TextDecoder().decode(await aesDecrypt(key, iv, body));
}

// ------------------------------------------------------------------ centres

export interface CentreKeyPair {
  privateKey: Uint8Array; // stays with the centre
  publicKey: Uint8Array; // 33 bytes, registered onchain
}

/// Derives a centre's key pair from its seed.
export function centreKeyPair(centreSeed: Uint8Array): CentreKeyPair {
  const wide = hkdf(sha256, centreSeed, undefined, CENTRE_INFO, 48);
  const privateKey = mapHashToField(wide, secp256k1.CURVE.n);
  return { privateKey, publicKey: secp256k1.getPublicKey(privateKey, true) };
}

function lockSecret(shared: Uint8Array, ephemeralPublic: Uint8Array, centrePublic: Uint8Array): Uint8Array {
  // shared is a compressed point; drop the prefix byte to keep the x coordinate.
  return hkdf(sha256, shared.slice(1), concatBytes(ephemeralPublic, centrePublic), LOCK_INFO, KEY_BYTES);
}

/// Locks a question key so that only the given centre can open it.
/// Output: ephemeral public key (33) | iv (12) | AES-GCM(question key).
export async function lockKey(questionKey: Uint8Array, centrePublic: Uint8Array): Promise<Uint8Array> {
  if (centrePublic.length !== PUBLIC_KEY_BYTES) throw new Error("Centre public key must be 33 bytes");
  const ephemeralPrivate = secp256k1.utils.randomPrivateKey();
  const ephemeralPublic = secp256k1.getPublicKey(ephemeralPrivate, true);
  const shared = secp256k1.getSharedSecret(ephemeralPrivate, centrePublic, true);
  const iv = randomBytes(IV_BYTES);
  const body = await aesEncrypt(lockSecret(shared, ephemeralPublic, centrePublic), iv, questionKey);
  return concatBytes(ephemeralPublic, iv, body);
}

/// Opens a locked key with the centre's key pair. Throws if it was locked for
/// someone else or has been altered.
export async function unlockKey(locked: Uint8Array, centre: CentreKeyPair): Promise<Uint8Array> {
  if (locked.length <= PUBLIC_KEY_BYTES + IV_BYTES) throw new Error("Locked key is too short");
  const ephemeralPublic = locked.slice(0, PUBLIC_KEY_BYTES);
  const iv = locked.slice(PUBLIC_KEY_BYTES, PUBLIC_KEY_BYTES + IV_BYTES);
  const body = locked.slice(PUBLIC_KEY_BYTES + IV_BYTES);
  const shared = secp256k1.getSharedSecret(centre.privateKey, ephemeralPublic, true);
  return aesDecrypt(lockSecret(shared, ephemeralPublic, centre.publicKey), iv, body);
}
