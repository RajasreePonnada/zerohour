# ZeroHour: architecture and design

This document records how ZeroHour is built and why. It covers the contracts, the
cryptography, the random draw, the web app, the deployment, and every design
decision taken so far, with the alternatives that were considered and rejected.

The one idea: **you can't leak a paper that doesn't exist yet.** No finished paper
exists before the exam starts. At the start time, a public random number picks the
paper from a sealed, encrypted question bank. Afterwards, anyone can check that it
was done honestly.

Contents

1. [System at a glance](#1-system-at-a-glance)
2. [Roles and what each can see](#2-roles-and-what-each-can-see)
3. [Exam lifecycle](#3-exam-lifecycle)
4. [Smart contracts](#4-smart-contracts)
5. [Cryptography](#5-cryptography)
6. [Randomness and the draw](#6-randomness-and-the-draw)
7. [Fair papers: the blueprint](#7-fair-papers-the-blueprint)
8. [Spares and failure handling](#8-spares-and-failure-handling)
9. [Public verification: the seven checks](#9-public-verification-the-seven-checks)
10. [The web app](#10-the-web-app)
11. [Environments and deployment](#11-environments-and-deployment)
12. [Decision log](#12-decision-log)
13. [Threat model](#13-threat-model)
14. [Problems found while building, and what changed](#14-problems-found-while-building-and-what-changed)
15. [Testing](#15-testing)
16. [Limits and future work](#16-limits-and-future-work)

---

## 1. System at a glance

```mermaid
flowchart LR
    subgraph Browser["Web app (runs entirely in the browser)"]
        B[Board pane]
        S[Setter pane]
        C[Centre pane]
        P[Public pane]
        L["lib/: zerohour.ts, crypto.ts, verify.ts"]
        B & S & C & P --> L
    end
    L -- "reads state + event logs, sends transactions (viem)" --> ZH
    subgraph Chain["Arbitrum Sepolia (or a local anvil chain)"]
        ZH["ZeroHour.sol<br/>one contract per exam"]
        AD["ChainlinkRandomness.sol<br/>VRF v2.5 adapter"]
        CO["Chainlink VRF coordinator"]
        ZH -- requestRandomness --> AD
        AD -- requestRandomWords --> CO
        CO -- "fulfillRandomWords (verified)" --> AD
        AD -- "fulfillRandomness(seed)" --> ZH
    end
```

| Layer | What it holds | Trust placed in it |
|---|---|---|
| `ZeroHour.sol` | Fingerprints of every question and key, the blueprint, the schedule, the draw, the paper, spares used, revealed keys | Enforces the rules; holds no secrets |
| Event logs | The encrypted questions, locked keys, bare keys after the exam | Public, permanent, cheap |
| `ChainlinkRandomness.sol` | Nothing but the VRF settings and the linked exam | Can't choose the seed; only forwards it |
| Chainlink VRF | Produces a random number with a proof the coordinator checks onchain | Nobody, Chainlink included, can pick the number |
| Browser | Setter and centre secrets (derived, never stored onchain), all checking logic | Each person runs the checks themselves |

There is no backend server. Every piece of state the app shows comes from the chain.

---

## 2. Roles and what each can see

| Role | Holds | Can see | Can never see |
|---|---|---|---|
| Exam board | `DEFAULT_ADMIN_ROLE` | How full each box is, whose keys arrived, the schedule | The text of any question, until keys are public after the exam |
| Setter | `SETTER_ROLE`, a seed derived from their wallet signature | Their own questions, and which of them were drawn | Anyone else's questions |
| Exam centre | A key pair derived from its wallet signature; the public half is registered onchain | The paper, once the exam has started and the keys have arrived | Anything before the draw |
| Public | Nothing | Everything on the chain: fingerprints, labels, encrypted text, the seed, the paper's question numbers | Question text until the exam has ended |

Anyone can trigger the draw, bring in a spare for a late question, or publish a key
after the exam. None of these need trust: the contract checks each one.

---

## 3. Exam lifecycle

### Contract phases

```mermaid
stateDiagram-v2
    [*] --> Setup
    Setup --> Sealed: sealBank() by board, before release time
    Sealed --> DrawRequested: requestDraw() by anyone, release ≤ now < end
    DrawRequested --> SeedReady: Chainlink VRF delivers the seed
    SeedReady --> Drawn: drawPaper() by anyone
    Drawn --> Drawn: keys, flags and spares before end, revealKey() after end
```

### Timeline (demo settings)

```text
 deploy ── bank open ── seal ──┬── release time ─────────── 12-minute exam ─────────── end time ── keys public
                               │   draw (≈1 block local, ≈1 min on Arbitrum)          │
                               │   └─ key window: 120 s per question ─┐               │
                               │                                    spares            │
                               │                       late keys accepted ────────────┤
                               │                              bare keys refused until here
```

### One exam, end to end

```mermaid
sequenceDiagram
    autonumber
    participant Bd as Board
    participant St as Setter
    participant ZH as ZeroHour
    participant VRF as Chainlink VRF
    participant Ce as Centre
    participant Pu as Public
    Bd->>ZH: setBlueprint(boxes), registerCentre(addr, pubkey)
    St->>ZH: submitQuestion(box, keyHash, chapter, ciphertext) ×N
    Bd->>ZH: sealBank()  (checks every box is big enough)
    Note over ZH: release time
    Pu->>ZH: requestDraw()
    ZH->>VRF: requestRandomness()
    VRF-->>ZH: fulfillRandomness(seed)
    Pu->>ZH: drawPaper()  (picks + spares per box)
    St->>ZH: postLockedKeys(id, [locked for each centre])
    Ce->>Ce: unlock, check keccak(key) == keyHash, decrypt
    opt key late
        Pu->>ZH: replaceNoShow(box, slot)  (next spare, fresh window)
    end
    Note over ZH: end time
    St->>ZH: revealKey(id, key)  (checked against keyHash)
    Pu->>Pu: redo all seven checks from public data
```

### What a viewer sees: app stages

The app turns the contract's phase and the chain's clock into one of nine stages
(`stageOf` in `app/src/lib/zerohour.ts`). These drive the headline, the countdown
and whose turn it is.

| Stage | Contract phase | Clock | Meaning |
|---|---|---|---|
| `open` | Setup | before release | Bank accepting questions |
| `lapsed` | Setup | after release | Never sealed in time; this exam can't run |
| `sealed` | Sealed | before release | Waiting for the start |
| `zero-hour` | Sealed | release ≤ now < end | Draw now (the countdown turns red) |
| `missed` | Sealed | after end | Nobody drew in time; the record shows the exam lapsed |
| `drawing` | DrawRequested or SeedReady | any | Random number in flight |
| `exam` | Drawn | before end | Keys arriving, centres opening |
| `revealing` | Drawn | after end | Keys being made public |
| `revealed` | Drawn, every key public | after end | Everything can be checked |

---

## 4. Smart contracts

### Files

| File | Purpose |
|---|---|
| `src/ZeroHour.sol` | The exam. Solidity ^0.8.24 (built with solc 0.8.39), OpenZeppelin `AccessControl`. About 15.7 KB of bytecode, under the 24 KB limit |
| `src/ChainlinkRandomness.sol` | Adapter from Chainlink VRF v2.5 (`VRFConsumerBaseV2Plus`) to ZeroHour's `IRandomnessProvider` |
| `src/mocks/MockRandomness.sol` | Stands in for VRF on the local chain; the app supplies the number itself |
| `script/Deploy.s.sol` | Testnet deploy: adapter + exam, link them, optional demo setup, `fund()` top-ups |
| `script/DeployLocal.s.sol` | Local deploy on anvil with the mock and anvil's accounts |

### Data model

```solidity
struct Box      { string subject; uint8 difficulty; uint16 minutesX10; uint16 pickCount; uint16 spareCount; }
struct Question { address setter; uint16 box; QStatus status; bool keysPosted; bool revealed;
                  uint8 flags; uint64 keyDeadline; bytes32 cipherHash; bytes32 keyHash; }
enum QStatus    { Banked, Picked, Spare, Replaced }
```

| Kept in storage (small, needed by the rules) | Kept only in event logs (large, needed by people) |
|---|---|
| `cipherHash`, `keyHash`, setter, box, status, deadlines | The encrypted question (`QuestionSubmitted.ciphertext`, up to 8,192 bytes) |
| `bankDigest`, the running fingerprint of all submissions | The chapter label |
| `_drawn[box]`: picks then spares, as first drawn | Each locked key (`LockedKeyPosted`) |
| `_paper[box]`: the current paper slots | Each bare key (`KeyRevealed`) |
| `sparesUsed[box]`, the seed, request and draw times | The `QuestionReplaced` history |

Logs cost a small fraction of storage, stay permanently readable, and the contract
never needs to read the text itself, only its fingerprint.

### Parameters, fixed at deployment (`immutable`)

| Parameter | Demo value | Role |
|---|---|---|
| `releaseTime` | deploy + 1,500 s (testnet) | Draw and locked keys not before this |
| `endTime` | release + 720 s | Locked keys refused, bare keys allowed, from here |
| `durationMinutes` | 12 | Caps the blueprint's total solving time |
| `bankMultiple` | 10 | Each box must hold at least 10× what the paper takes from it |
| `keyWindow` | 120 s | Time a setter has to post locked keys after the draw, or after a spare comes in |
| `flagThreshold` | 1 | Centre flags of a bad key needed to swap in a spare |

Each exam is one contract that runs once. Rehearsals deploy a new one.

### Functions and their guards

| Function | Caller | Phase | Other checks |
|---|---|---|---|
| `setBlueprint(boxes)` | Board | Setup | Once only; each box has picks, minutes, difficulty 1 to 3; total minutes ≤ duration |
| `registerCentre(centre, publicKey)` | Board | Setup | Non-zero, not already registered |
| `submitQuestion(box, keyHash, chapter, ciphertext)` | Setter | Setup | Blueprint set; box exists; 1 to 8,192 bytes; no duplicate ciphertext; extends `bankDigest` |
| `sealBank()` | Board | Setup | A centre exists; before release; every box holds ≥ max(pickCount × bankMultiple, pickCount + spareCount) |
| `requestDraw()` | Anyone | Sealed | release ≤ now < end |
| `fulfillRandomness(requestId, seed)` | Adapter only | DrawRequested | Request id matches; stores the seed and nothing else |
| `drawPaper()` | Anyone | SeedReady | Picks + spares per box; sets every pick's key deadline |
| `postLockedKeys(id, lockedKeys)` | That question's setter | Drawn | On the paper; not posted yet; before end; one locked key per centre, in registration order |
| `flagBadKey(id)` | A registered centre | Drawn | Keys posted; before end; once per centre; at the threshold, swaps in a spare |
| `replaceNoShow(box, slot)` | Anyone | Drawn | Keys not posted; deadline passed; before end; a spare left |
| `revealKey(id, key)` | Anyone | Drawn | After end; on the paper; not revealed yet; `keccak256(key) == keyHash` |
| `verifyDraw()`, `verifyQuestion(...)`, `getPaper()`, `getDrawn(box)`, `paperDigest()` | Anyone | Any | Read only |

Every refusal is a named custom error (`TooEarly`, `ExamEnded`, `NoSpareLeft`,
`WrongKey` and others). The app maps each one to a plain sentence.

### Invariants the contract keeps

- Nothing in the bank changes after sealing. Every submission is chained into `bankDigest`.
- The paper always has exactly `pickCount` questions per box, as the blueprint says.
- The draw happens at most once, and only inside the exam window.
- A replacement always takes the **next unused spare of the same box**, in draw order.
- No bare key is accepted before `endTime`, and only a key matching the sealed fingerprint is accepted.
- Only the question's own setter can post its locked keys.

### Roles at deployment

The deploy script starts with the deploying wallet as board, approves the setters,
publishes the blueprint, then grants the board role to the demo board account and
**renounces its own**. After that the deploy wallet has no power over the exam. The
adapter's consumer is set once and can't be changed.

---

## 5. Cryptography

All of it is in `app/src/lib/crypto.ts`. It runs unchanged in the browser and in
Node, using WebCrypto for AES-GCM and `@noble/curves` / `@noble/hashes` for
everything else.

### Secrets come from wallet signatures

```text
setter seed = keccak256( signature over "ZeroHour setter seed v1 …" )
centre seed = keccak256( signature over "ZeroHour centre seed v1 …" )
```

A wallet's signature over a fixed message is deterministic, so the same wallet always
rebuilds the same seed. **Nothing secret is ever stored**, onchain or off, and a setter
can recover every one of their keys from their wallet alone.

### Question encryption

```text
salt (16 B, random), iv (12 B, random)
question key = HKDF-SHA256(ikm = setter seed, salt, info = "zerohour/question-key/v1", 32 B)
ciphertext   = 0x01 ‖ salt ‖ iv ‖ AES-256-GCM(question key, iv, question text)
onchain      : cipherHash = keccak256(ciphertext), keyHash = keccak256(question key)
```

- **One key per question.** Revealing one key opens one question and nothing else.
- **The salt sits inside the ciphertext**, so the setter re-derives a key from the ciphertext alone (`questionKeyFor`).
- **AES-GCM authenticates.** A wrong key or altered text fails loudly instead of decrypting to garbage.
- **Two fingerprints.** `cipherHash` pins the text; `keyHash` pins the key. Together they prove a published question is the one sealed weeks earlier.

### Locking a key for a centre

```text
centre private key = HKDF-SHA256(centre seed, info = "zerohour/centre-key/v1", 48 B), mapped into the curve order
centre public key  = secp256k1, 33 B compressed, registered onchain

lock(question key, centre public key):
    ephemeral key pair e (fresh for every lock)
    shared  = ECDH(e.private, centre public)               x-coordinate
    k       = HKDF-SHA256(shared, salt = e.public ‖ centre public, info = "zerohour/locked-key/v1", 32 B)
    locked  = e.public (33) ‖ iv (12) ‖ AES-256-GCM(k, iv, question key)
```

This is ECIES on secp256k1, the curve Ethereum wallets already use. A fresh ephemeral
key per lock means two locked copies of the same key look unrelated. The contract
can't open locked keys, so **each centre checks what it opened against `keyHash`**
before trusting it, and flags it onchain if it doesn't match.

---

## 6. Randomness and the draw

### Why Chainlink VRF v2.5

The seed must be something nobody can choose or predict, the board included, and
anyone must be able to check it. VRF returns a random number with a cryptographic
proof that the coordinator contract checks onchain before delivering it.

### Why an adapter

ZeroHour only knows `IRandomnessProvider.requestRandomness()`, and accepts the answer
only from that provider. `ChainlinkRandomness` does the VRF-specific work. This keeps
the exam contract independent of Chainlink's library, lets the local chain use a mock,
and keeps the VRF callback tiny.

### Why the callback only stores the seed

Chainlink calls back with a fixed gas limit (100,000 in our settings). Picking the
paper costs more and grows with the bank. So `fulfillRandomness` only stores the seed,
and `drawPaper()` does the picking in a separate transaction that anyone can send. If
the callback ran out of gas, the random number would be lost.

### The selection algorithm

```solidity
// per box: m = pickCount + spareCount, pool = every question id in the box, n = pool length
for i in 0 .. m-1:
    j = i + uint256(keccak256(abi.encode(seed, box, i))) % (n - i)
    swap(pool[i], pool[j]); selected[i] = pool[i]
// selected[0 .. pickCount-1] go on the paper; the rest are spares, in order
```

- A **partial Fisher–Yates shuffle**: uniform, no repeats, stops after `m` picks.
- **Domain-separated per box and position**, so boxes are independent.
- **Fully deterministic from the public seed.** The contract re-runs it in `verifyDraw()`, and the browser re-runs the same algorithm in `selectFromSeed()` in `verify.ts`.
- The modulo bias is about n / 2²⁵⁶, which is negligible.

### Timing of the draw

`requestDraw()` is refused before `releaseTime` (`TooEarly`) and from `endTime` on
(`ExamEnded`). Anyone can call it, so the draw doesn't depend on the board turning up.
On Arbitrum Sepolia the random number arrived about 1 minute 20 seconds after the start.

---

## 7. Fair papers: the blueprint

A purely random draw across the whole bank could produce an all-hard paper. So the
board publishes a **blueprint** before any question is submitted: a list of boxes, each
a subject at a difficulty, with how many questions the paper takes from it, the expected
minutes per question, and how many spares to draw.

| Rule | Enforced where |
|---|---|
| Blueprint set once, before submissions, never changed | `setBlueprint` (`BlueprintAlreadySet`, Setup phase only) |
| Total expected solving time ≤ exam length | `setBlueprint` (`BlueprintExceedsDuration`) |
| Each box ≥ `bankMultiple` × its picks (10× in the demo) | `sealBank` (`BoxTooSmall`) |
| The draw happens inside each box, never across boxes | `_select`, per box |

Demo blueprint: Physics, 6 questions, 11.5 minutes of work in a 12-minute exam.

| Box | On the paper | Minutes each | Spares | Bank needs |
|---|---|---|---|---|
| Easy | 2 | 1 | 1 | 20 |
| Medium | 3 | 2 | 1 | 30 |
| Hard | 1 | 3.5 | 1 | 10 |

**Why 10×:** a setter who knows all of their own questions still can't say which will be
drawn. With 20 questions in a box and 2 drawn, any one question has a 1 in 10 chance.

---

## 8. Spares and failure handling

Spares are drawn **with the paper, from the same box, in a fixed order**. Because the
whole draw is fixed by the seed, nobody chooses which spare comes in.

### When a spare comes in

| Trigger | Function | Condition |
|---|---|---|
| A setter misses the key deadline | `replaceNoShow(box, slot)`, anyone | Keys not posted, `now > keyDeadline`, before end, a spare left |
| A centre finds the key doesn't match | `flagBadKey(id)`, a centre | Flags reach `flagThreshold` |

The spare gets a **fresh key window** (120 s from the moment it comes in), and its own
setter must post its keys. The replaced question is marked `Replaced` and leaves the paper.

### Late keys are still accepted

`postLockedKeys` checks only that the exam hasn't ended. **It doesn't check the
deadline.** The deadline only decides when a spare *may* be brought in. A late key is
better than a missing question, so a setter can post right up to the end.

### When a box runs out of spares

1. The contract refuses `replaceNoShow` (`NoSpareLeft`). The app hides the button and says which box ran out and which paper question its spare became.
2. The setter can still post the key until the end. Candidates get the question late.
3. If the key never arrives, candidates sit without that question. This is **visible to everyone**: the board's table marks it "Never reached the centres" with the setter's name, and the public check "Every question reached the centres" fails. The other six checks still pass.
4. After the exam, the setter can still publish the bare key (`revealKey` doesn't require locked keys to have been posted), so the public can confirm the question was the sealed one.

**Why there's no perfect fix:** making a missing key impossible means placing keys
somewhere before the exam. A key that exists before the exam can leak, and that's the
problem ZeroHour solves. ZeroHour trades a small, visible availability risk for secrecy,
and uses spares to make that risk small. A real exam would use several spares per box
and many setters per box, and the late setter is named on the public record.

---

## 9. Public verification: the seven checks

`app/src/lib/verify.ts` redoes every check **in the viewer's own browser, from public
data**. The contract's own `verifyDraw()` is used only as a second opinion. Each check is
*pending* until it can be decided, then *passed* or *failed*.

| # | Check | How it's computed | Fails if |
|---|---|---|---|
| 1 | The bank is the one that was sealed | Hash every logged ciphertext and compare with `cipherHash`; rebuild the `bankDigest` chain from the submissions in id order | Any text was altered, or the chain doesn't match what was fixed at sealing |
| 2 | The draw did not start early | `drawRequestedAt ≥ releaseTime` | It was requested before the start |
| 3 | The draw follows the random number | Re-run `selectFromSeed` per box and compare with `getDrawn(box)`; also ask `verifyDraw()` | Any pick or spare differs |
| 4 | The paper is that draw and nothing else | `paperFrom(drawn, picks, QuestionReplaced events)`: start from the picks and apply each replacement, checking it took the next unused spare | A replacement skipped a spare or used the wrong one, or the current paper differs |
| 5 | Every question reached the centres | Every paper slot has `keysPosted` | The exam ended with some question's keys never posted |
| 6 | No key was public during the exam | Block time of the first `KeyRevealed` ≥ `endTime` | A bare key appeared before the end |
| 7 | Every question matches the sealed bank | For each revealed key: `keccak256(key) == keyHash`, and it decrypts the logged ciphertext | A key doesn't match or doesn't open its question |

Check 5 was added after testing showed a gap: a paper with a missing question used to
pass all six original checks (see section 14).

---

## 10. The web app

### Stack

Vite 8, React 19, TypeScript, viem 2 for the chain, `@noble/curves` and `@noble/hashes`
for the cryptography. No backend, no wallet extension.

### Code layout

```text
app/
  src/lib/         logic, shared by the pages and the command-line scripts
    zerohour.ts    read the exam (loadExam), every role's actions, stages, refusal messages
    crypto.ts      question encryption, centre keys, key locking
    verify.ts      the seven public checks
    chain.ts       network clients, fee settings, explorer links, local clock skip
    demo.ts        built-in role accounts
    deployment.ts  picks the deployment file for the chosen network
  src/pages/       one per role: load state, wire actions to the views
  src/ui/          views, the four-pane desk, the status band, turn hints
  scripts/         seed, e2e, testnet-accounts, testnet-check, crypto-selftest
  src/deployments/ local.json, testnet.json (addresses, start block, adapter)
```

**The pages are thin.** Every action lives in `lib/`. `npm run e2e` runs a whole exam
with the same functions the browser uses, so the script tests what the demo shows.

### Reading the chain

`loadExam()` reads the contract's getters (batched with multicall on the testnet) and
the event logs from the deployment's start block: `QuestionSubmitted`, `LockedKeyPosted`,
`KeyRevealed`, `QuestionReplaced`. Every countdown runs on the chain's own clock (the
pending block's timestamp), never the laptop's.

### Demo accounts instead of MetaMask

The demo switches between roles in one window. Each role is an account derived from
one HD phrase: board, setter A, setter B, centre 1, centre 2, and a passer-by for public
actions.

| Network | Phrase | Guard |
|---|---|---|
| Local anvil | anvil's public test phrase | Refused on any other network, by the app and by the scripts |
| Arbitrum Sepolia | A private phrase in `app/.env.testnet.local` (git-ignored) | Never committed; an empty phrase and the anvil phrase are both refused |

**Demo-only trade-off:** in testnet mode the phrase is built into the app the person
runs locally. That's fine for a demo on test funds and never acceptable for a real exam,
where each person would use their own wallet. The code wouldn't change, because every
function already takes any account.

### The four-pane desk

The screen is a 2×2 desk: **Board** (gold), **Setters** (rose), **Centres** (green) and
**Public** (blue). Each pane says in one line what that role can and can't see. Above it,
a status band shows the stage headline, a countdown that turns red when the draw is due,
a track of the four stages, and the draw button.

- **Turn lines.** `ui/turns.ts` works out whose move it is from the state and the clock: who owes keys and how many are late, whether a spare just came in, how many late questions spares can still cover, and who still has keys to make public.
- **Sub-role pills** switch between setter A and B, or centre 1 and 2, inside a pane. Any pane can be enlarged; the focus is kept in the URL.
- **The wording names people and boxes.** For example, "Spare. Setter B's key due in 01:54", or "Physics, medium has only one spare, and it is already question 3".
- **Each pane has its own action state**, so a slow transaction in one pane doesn't freeze the others.

### Fees on Arbitrum

MetaMask's default fee ceiling sometimes fell below Arbitrum Sepolia's base fee, and
transactions got stuck. The app's testnet chain multiplies the estimated base fee by 3,
the deploy uses a fixed 0.5 gwei gas price, and the RPC transport retries.

---

## 11. Environments and deployment

| Environment | Chain | Randomness | Clock | Used for |
|---|---|---|---|---|
| Local | anvil, chain 31337 | `MockRandomness`; the app supplies the number | Can be skipped forward | Development, the demo video, rehearsals |
| Stand-in | anvil with chain id 421614 | Real adapter + mock coordinator | Real | Testing testnet mode without spending test funds |
| Testnet | Arbitrum Sepolia, chain 421614 | Chainlink VRF v2.5, LINK subscription | Real | The submitted deployment |

### Why Arbitrum Sepolia

VRF v2.5 is available there, fees are tiny, blocks come quickly, and Arbiscan makes the
whole record readable by anyone.

### The submitted deployment

| Contract | Address |
|---|---|
| ZeroHour | `0xD768Cb573D47eB473Db0Bd59FBB4d85f961fEaE2` |
| ChainlinkRandomness | `0xd906115F238481fB86f2FF92fF674a99382C0bd8` |

A full exam ran on it on 20 Dec 2026: 60 encrypted questions sealed, the paper drawn
1 min 22 s after the start with Chainlink's number, keys locked to two centres, every key
public after the end, every check passing.

### Deploying (summary; full steps in the README)

1. Create a deploy wallet in Foundry's encrypted keystore and fund it with test ETH.
2. Create a VRF v2.5 subscription on Arbitrum Sepolia and fund it with test LINK.
3. `npm run testnet:accounts` creates the demo accounts.
4. `forge script script/Deploy.s.sol …` deploys, links, approves the setters, publishes the blueprint, hands over the board role and tops up gas.
5. Add the adapter as a consumer on the subscription.
6. `npm run testnet:check`, `npm run seed:testnet`, `npm run dev:testnet`.

---

## 12. Decision log

Each entry gives what was decided, the alternatives, and why.

**D1. Assemble the paper at exam time instead of protecting a finished one.**
Alternatives: encrypted papers in transit, secure printing, digital locks on
question-paper boxes. All of these still protect a finished paper that exists for weeks
and passes through many hands. Removing the paper removes the target.

**D2. Many setters, one key per question.**
Alternative: one key for the whole bank, or one per setter. With one key per question,
revealing a key opens exactly one question, and no setter ever holds anyone else's
material.

**D3. Store fingerprints onchain; keep encrypted text in event logs.**
Alternatives: ciphertext in contract storage (far more gas), or on IPFS (another system
to trust for availability). Logs are permanent, public and cheap, and the contract needs
only the fingerprints to enforce its rules.

**D4. Derive secrets from wallet signatures.**
Alternative: generate keys and make people back them up. Deterministic signatures let a
setter rebuild every question key, and a centre its key pair, from the wallet alone.
Nothing secret is stored anywhere.

**D5. A blueprint per subject and difficulty, with a time cap.**
Alternative: a uniform draw over the whole bank. The blueprint guarantees every paper
has the same mix and fits the exam, and `setBlueprint` refuses one that doesn't fit.

**D6. The bank must hold 10× the paper per box.**
This dilutes what any one setter knows. It's configurable per exam (`bankMultiple`).

**D7. Chainlink VRF v2.5 through an adapter.**
Alternatives: the block hash (the sequencer can influence it), commit-reveal by the
board (the board could withhold), a drand beacon (needs offchain verification). VRF is
checked onchain. The adapter keeps ZeroHour testable with a mock and lets the
randomness source be swapped.

**D8. Store the seed in the callback; draw in a separate call.**
This keeps the VRF callback within its gas limit, whatever the bank size.

**D9. A partial Fisher–Yates shuffle keyed by (seed, box, position).**
Uniform, no repeats, deterministic, and cheap to recompute in the browser.

**D10. Anyone can trigger the draw, but only inside the exam window.**
The board can't block the exam by not turning up. Refusing a draw after the end (added
20 Dec) prevents a paper that could never be sat.

**D11. Keys locked per centre during the exam; bare keys only after it.**
Alternatives: publish bare keys at the start (anyone watching the chain could read the
paper during the exam), or route keys through a reviewer (the Round 1 deck had a
reviewer step; it added a person to trust and was dropped). ECIES to each registered
centre means only centres can read the paper during the exam, and anyone can verify it
afterwards.

**D12. Centres check keys themselves and can flag a bad one.**
The contract can't decrypt locked keys. The centre compares the opened key with
`keyHash` and, if they don't match, flags it to trigger a spare.

**D13. Spares drawn with the paper, taken in a fixed order per box.**
Alternatives: redraw on failure (a second random call, slower, and a chance to re-roll),
or the board choosing a replacement (trust). Fixed-order spares need no new randomness
and leave no choice to anyone. Check 4 verifies the order.

**D14. Late keys accepted until the end; the deadline only unlocks spares.**
A late question is better than a missing one.

**D15. A seventh public check, for delivery.**
A paper with a missing question used to pass every check. Now the record says plainly
that candidates sat an incomplete paper, and whose question it was.

**D16. Verification runs in the viewer's browser.**
Trusting the contract's own answer would only move the trust. The browser redoes each
check from raw public data, and uses the contract's `verifyDraw()` as a second opinion.

**D17. One contract per exam, with an immutable schedule.**
Simpler rules, no admin path to move a deadline, and every exam has its own address and
record.

**D18. The board role goes to the board account, and the deployer renounces it.**
Whoever deploys has no lasting power over the exam.

**D19. Arbitrum Sepolia as the testnet.**
VRF is available, and it's cheap and fast, with a good explorer.

**D20. Built-in role accounts instead of MetaMask for the demo.**
Five roles on one screen with no wallet pop-ups. Safe only because the funds are test
funds and the local phrase is refused on public networks.

**D21. A 2×2 desk with one colour per role.**
Judges see all four views at once, so it's obvious who can see what at every moment.
A single page with a role switcher hid that.

**D22. A 12-minute demo exam with a 120-second key window.**
Long enough to show a late setter, two spares and their fresh windows with minutes to
spare; short enough to rehearse. It matches the 11.5 minutes of work on the paper.

---

## 13. Threat model

| Attacker | Wants | Why it fails |
|---|---|---|
| Printing press, courier, strongroom staff | Steal the paper | No finished paper exists before the start |
| Exam board insider | Read questions or rig the paper | Never holds question keys; can't choose the seed; can't change the bank after sealing or the blueprint after publishing |
| A single setter | Leak the paper | Knows only their own questions; any one has a 1 in 10 chance of being drawn; doesn't know which until the start |
| Several colluding setters | Leak the paper | Each still knows only their own; their coverage of the paper grows only with the share of the bank they wrote |
| A chain watcher during the exam | Read the paper | Sees only keys locked to centres |
| Someone who wants a chosen paper | Pick favourable questions | The seed comes from VRF and the draw is recomputable; check 3 fails otherwise |
| A setter swapping a question after sealing | Change what's asked | `cipherHash` and `bankDigest` are fixed at sealing; checks 1 and 7 fail |
| A setter posting a wrong key | Sabotage a question | The centre's fingerprint check catches it and flags it; a spare comes in |
| Anyone revealing early | Make the paper public mid-exam | `revealKey` is refused before the end; check 6 fails if it ever happened |
| Someone choosing a convenient spare | Pick the replacement | Spares are fixed by the seed and taken in order; check 4 fails otherwise |

---

## 14. Problems found while building, and what changed

| Found | Effect | Change |
|---|---|---|
| A testnet rehearsal drew the paper after the exam had ended | Keys could never be posted, so the exam was dead | `requestDraw` refuses after the end (`ExamEnded`); a "missed" stage; a red countdown and a warning when the draw is due; two new contract tests |
| MetaMask transactions stuck on Arbitrum Sepolia | Its fee ceiling was below the base fee | A fee multiplier in the app, a fixed gas price for deploys, a retrying transport |
| The spare button showed when a box had no spare | Clicking it failed | The button appears only if that box still has a spare |
| Setters weren't prompted for late keys | Late setters didn't know they could still post | Turn lines include late keys and count them |
| A setter who never posted left the exam stuck after the end | No way to make that question checkable | Keys can be revealed even if locked keys were never posted; the seventh check was added |
| The skip button made a just-arrived spare late without saying so | Confusing in rehearsal | The button names the questions it will make late |
| Spares looked like "lost" questions | The person posting didn't own the spare | Spares are labelled with their setter; a fresh spare takes over that setter's turn line |
| "No spare left" didn't say why | Spares belong to a box, and that wasn't shown | The message names the box and the paper question its spare became |
| A 5-minute exam was too short to show the spare path | Rehearsals ran out of time | The exam now lasts 12 minutes, matching the paper |

---

## 15. Testing

| Suite | Command | Covers |
|---|---|---|
| Contract tests (53) | `forge test` | The full lifecycle; the draw through the Chainlink adapter with a mock coordinator; a fuzz test that any seed gives exactly the blueprint's mix with no repeats; every refusal (early or late draw, double draw, wrong provider or request, non-setter, duplicates, changes after sealing, wrong setter, wrong key count, early reveal, wrong key, repeat reveal); spares after a no-show and after a flag; no spare left |
| End to end | `npm run e2e` in `app` | A whole exam through the app's own library, including eight tampering cases that the public checks must catch |
| Crypto self-test | `npm run selftest` in `app` | The encryption and key-locking code on its own |
| Type check | `npx tsc --noEmit` in `app` | The whole app |
| Testnet check | `npm run testnet:check` in `app` | That a testnet deployment is reachable and wired up before an exam |
| Manual rehearsals | The desk in a browser | Happy path; all keys late; one setter missing; spares running out; late keys after a spare |

---

## 16. Limits and future work

| Limit | Why it exists | Way forward |
|---|---|---|
| A setter knows their own questions and sees if one was drawn | They wrote them | A larger bank and many setters per box dilute this; a review step that rewrites wording |
| Centre staff see the paper once it opens | Same as any exam | Unchanged: ZeroHour removes the weeks before, not the exam hall |
| Difficulty labels are the setter's own | No review step in this build | A reviewer, or statistics from past use |
| A missing key can leave a question out if spares run out | Keys can't exist before the exam without becoming leakable | More spares and setters per box; threshold key-sharing among several key-holders |
| Draw gas grows with the bank | The shuffle reads the whole box | Draw box by box across transactions for a national bank |
| One locked copy per centre doesn't scale to thousands of centres | Calldata grows with the number of centres | One more layer: lock to regional keys, or a group key per exam |
| Times come from block timestamps | Chain clocks are accurate to a few seconds | Fine at exam scale |
| Demo accounts live in the app | Demo convenience | Each person uses their own wallet; the code already takes any account |
| Multi-shift exams draw different papers | Each shift is its own draw | Normalisation, as today |
