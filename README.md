# ZeroHour

**You can't leak a paper that doesn't exist yet.**

ZeroHour assembles an exam paper from a sealed, encrypted question bank at exam
time, by a public random draw that nobody controls. Before that moment there is
no finished paper to steal, and afterwards anyone can check that the paper was
drawn fairly.

Built for ChainShift 2026 (Hack4Hack), Open track (PS-06).

## The problem

In May 2026 a leaked paper forced NEET-UG to be cancelled, and about 23 lakh
students had to sit it again (Outlook India). The root cause is always the same:
a finished paper exists for weeks and passes through many hands, and any one of
them can leak it.

## How it works

| # | Step | Who | What happens |
|---|------|-----|--------------|
| 1 | Setup | Board | Registers question setters and exam centres. Each centre's public key goes onchain. |
| 2 | Blueprint | Board | Publishes how many questions the paper takes from each box (subject and difficulty). Set once, never changed. |
| 3 | Submission | Setters | Each setter encrypts a question in the browser and submits its fingerprints and labels. The encrypted text is kept in the event log. |
| 4 | Sealing | Board | Freezes the bank. The contract refuses if any box is too small. |
| 5 | Draw | Anyone | At release time, a verified random seed picks the paper box by box, plus spares. |
| 6 | Locked keys | Setters | Each picked question's key is posted locked for every centre, so only centres can read the paper. |
| 7 | Exam | Centres | Each centre opens its keys and checks them against the stored fingerprints. A missing or bad key is replaced by a spare. |
| 8 | Reveal | Anyone | After the end time, the bare keys are published and checked by the contract. |
| 9 | Verify | Anyone | Confirms the paper came from the sealed bank, matched the blueprint and followed the seed. |

```mermaid
stateDiagram-v2
    [*] --> Setup
    Setup --> Sealed: sealBank()
    Sealed --> DrawRequested: requestDraw(), between release and end time
    DrawRequested --> SeedReady: Chainlink VRF delivers the seed
    SeedReady --> Drawn: drawPaper()
    Drawn --> Drawn: postLockedKeys(), spares, revealKey() after end time
```

## Design decisions

The full architecture, the cryptography, the seven public checks and the reasoning behind
every decision are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

| Decision | Why |
|----------|-----|
| No finished paper exists before the exam | Nothing to steal from a press, a truck or an office |
| Many setters, each encrypting their own questions, one key per question | No setter sees anyone else's questions |
| Only fingerprints and labels are stored onchain | Questions stay hidden but cannot be swapped later |
| A blueprint fixes the count per box, and the contract checks the total solving time fits the exam | Every paper has the same mix and the same length; an all-hard paper cannot happen |
| The bank must be a set multiple of the paper (10x in the demo) | Dilutes what any one setter knows |
| The draw uses Chainlink VRF and is recomputable from the public seed | Nobody chooses the paper, and anyone can check it |
| Keys go out locked per centre, and bare keys only after the exam ends | The paper stays private during the exam and becomes verifiable afterwards |
| Spares are drawn with the paper | One absent setter or one bad key cannot break the exam |

## Fair papers

A purely random draw could produce a paper that is too hard. ZeroHour draws at
random inside each box of the blueprint, never across the whole bank. Example
for a 90-question, 180-minute paper:

| Level | Questions | Minutes each | Total |
|-------|-----------|--------------|-------|
| Easy | 27 | 1 | 27 |
| Medium | 45 | 2 | 90 |
| Hard | 18 | 3.5 | 63 |
| Paper | 90 | | 180 |

`setBlueprint` rejects any blueprint whose expected solving time exceeds the
exam's duration.

## Contracts

| File | Purpose |
|------|---------|
| `src/ZeroHour.sol` | The exam: roles, blueprint, bank, sealing, draw, locked keys, spares, reveal, verification |
| `src/ChainlinkRandomness.sol` | Adapter between Chainlink VRF v2.5 and ZeroHour |
| `script/Deploy.s.sol` | Deploys both and links them |

### Main functions

| Function | Caller | When |
|----------|--------|------|
| `setBlueprint(boxes)` | Board | Setup, once |
| `registerCentre(centre, publicKey)` | Board | Setup |
| `submitQuestion(box, keyHash, chapter, ciphertext)` | Setter | Setup |
| `sealBank()` | Board | Setup, before release time |
| `requestDraw()` | Anyone | Between release and end time, once |
| `drawPaper()` | Anyone | After the seed arrives |
| `postLockedKeys(id, lockedKeys)` | The question's setter | After the draw, before the end |
| `flagBadKey(id)` | A centre | After keys are posted |
| `replaceNoShow(box, slot)` | Anyone | After a setter misses the key deadline |
| `revealKey(id, key)` | Anyone | After the end time |
| `verifyDraw()`, `verifyQuestion(id, ciphertext, key)`, `getPaper()` | Anyone | Any time |

### Events the app reads

`BlueprintPublished`, `CentreRegistered`, `QuestionSubmitted` (carries the
encrypted question), `BankSealed`, `DrawRequested`, `SeedReceived`,
`PaperDrawn`, `LockedKeyPosted`, `KeyFlagged`, `QuestionReplaced`,
`KeyRevealed`, `PaperFullyRevealed`.

## Security

What each leak route runs into:

| Leak route | Why it fails |
|------------|--------------|
| Printing press or transport | No finished paper exists to steal |
| Insider at the board | Cannot see the questions or influence the draw |
| A question setter | Knows only their own questions, not which are picked |
| Someone watching the chain during the exam | Sees only keys locked for the centres |

The test suite (53 tests) covers:

- The full lifecycle, end to end, and the same draw running through the Chainlink adapter
- A fuzz test: for any seed, the paper has exactly the blueprint's mix with no repeats
- Drawing before release time, drawing twice, and a seed supplied by a stranger or for the wrong request
- A non-setter submitting, a duplicate question, and any change after sealing
- Keys posted by the wrong setter, for an unpicked question, or with the wrong count
- A bare key revealed before the exam ends, a wrong key, and a repeated reveal
- Spares: replacement after a no-show, after a centre's flag, and refusal when no spare is left

## Limits

- A setter knows their own questions and sees if one was picked.
- Staff inside a centre can see the paper once it is opened, as in any exam.
- Difficulty labels are the setter's own in this build; a reviewer check is future work.
- Multi-shift exams still need normalisation as a backstop.
- The contract cannot read locked keys, so each centre checks its key against the fingerprint.
- The draw's gas grows with the bank. It is fine at demo size; a national bank would draw box by box.
- Locking every key for thousands of centres needs one more layer of key delivery.
- Time checks use block timestamps, which are accurate to a few seconds.

## Run it

Requires [Foundry](https://getfoundry.sh/) and Node.js.

```bash
git clone --recurse-submodules https://github.com/RajasreePonnada/zerohour.git
cd zerohour
npm install
forge test
```

If `npm install` fails on a Git dependency, tell Git to fetch over HTTPS and try again:

```bash
git config --global url."https://github.com/".insteadOf "ssh://git@github.com/"
```

## Run the demo locally

The app runs against a local test chain with built-in accounts, so no wallet is needed.
Three Terminal tabs, all starting in the `zerohour` folder.

Tab 1, the local chain. Leave it running:

```bash
anvil
```

Tab 2, deploy the contracts and fill the bank with 59 sample questions:

```bash
forge script script/DeployLocal.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
cd app
npm install
npm run seed
```

Tab 3, the app:

```bash
cd app
npm run dev
```

Open the address it prints, usually http://localhost:5173. Switch between the exam board,
the two setters, the two centres and the public at the top of the page. The exam starts
an hour after deployment; once the bank is sealed, a button skips the local chain's clock
to the start.

`npm run e2e` in `app` runs a whole exam without the browser, using the same code as the
pages. It seals the bank, so restart `anvil` and repeat tab 2 before using the app again.

The local accounts are anvil's public test accounts. They are for this local chain only.

## Deployed on Arbitrum Sepolia

| Contract | Address |
|---|---|
| ZeroHour | [`0xD768Cb573D47eB473Db0Bd59FBB4d85f961fEaE2`](https://sepolia.arbiscan.io/address/0xD768Cb573D47eB473Db0Bd59FBB4d85f961fEaE2) |
| ChainlinkRandomness (VRF v2.5 adapter) | [`0xd906115F238481fB86f2FF92fF674a99382C0bd8`](https://sepolia.arbiscan.io/address/0xd906115F238481fB86f2FF92fF674a99382C0bd8) |

A complete demo exam has run on this deployment (20 Dec 2026): 60 encrypted questions
sealed, a 6-question paper drawn at the start time with Chainlink's random number, keys
locked to two centres and opened at one during the exam, every key made public after it,
and every public check passing. The whole record can be read on the explorer.

Each exam is one contract that runs once, so later rehearsals deploy new ones; this table
names the exam shown in the demo.

## Deploy to Arbitrum Sepolia

1. Create a deploy wallet in Foundry's keystore. The key is saved encrypted and never shown.

   ```bash
   mkdir -p ~/.foundry/keystores
   cast wallet new ~/.foundry/keystores deployer
   ```

2. Get test ETH on Arbitrum Sepolia into that wallet, and test LINK from the
   [Chainlink faucet](https://faucets.chain.link/arbitrum-sepolia).
3. Create a VRF v2.5 subscription at [vrf.chain.link](https://vrf.chain.link), fund it with
   test LINK and note its ID.
4. Create the demo accounts. Their phrase is saved in `app/.env.testnet.local`, which git
   ignores; their addresses are written to `.env`.

   ```bash
   cd app
   npm run testnet:accounts
   ```

   Then put the subscription ID in `.env` as `VRF_SUBSCRIPTION_ID`. No private key goes in that file.

5. Deploy from the `zerohour` folder. This also approves the demo setters, publishes the
   blueprint, hands the board role to the demo board account and gives each demo account
   a little test ETH for gas.

   ```bash
   forge script script/Deploy.s.sol --rpc-url arbitrum_sepolia --account deployer --sender <deploy wallet address> --broadcast
   ```

6. Add the printed `ChainlinkRandomness` address as a consumer on the VRF subscription.
7. Check the deployment, fill the bank and start the app:

   ```bash
   cd app
   npm run testnet:check
   npm run seed:testnet
   npm run dev:testnet
   ```

An exam runs once. Each rehearsal needs steps 5 to 7 again, and the start time
(`RELEASE_IN_SECONDS` in `.env`) must leave room to fill and seal the bank, because a
public chain's clock can't be skipped.

Demo settings: a 60-question bank, a 6-question paper (2 easy, 3 medium, 1 hard)
with one spare per box, and two centres.

## Status

- [x] Contracts and tests
- [x] Chainlink VRF adapter and deploy script
- [x] Testnet deployment
- [x] Web app on a local chain: exam board, setter, centre and public check pages
- [x] Web app testnet mode, checked on a local stand-in for the network
- [x] Web app on the testnet: a full demo exam, every public check passing

## Team

- Rajasree Ponnada, IIT Delhi, Computer Science and Engineering
- Karthik Rejeti, IIT Delhi, Mathematics and Computing

Source files are MIT-licensed (see the SPDX headers).
