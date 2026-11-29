# PillGrim: one-time seals against counterfeit medicines

PillGrim is a blockchain prototype (Ethereum, Solidity, React) that lets anyone check in seconds that a medicine pack is genuine, came through licensed hands, has its real expiry date, and has never been sold before.

Built for the Idealabs FutureTech Ventures challenge "Counterfeit Medicines and Drugs".

**Live app:** https://shubhodeepcx.github.io/PillGrim/ (Ethereum Sepolia testnet)

- **Verify a pack:** open the app, or scan any PillGrim QR. No wallet needed.
- **Try every role (judge mode):** go to *Supply chain* and click **Act as Manufacturer / Distributor / Pharmacy / Regulator**. Each button signs with a built-in testnet wallet, so you don't need MetaMask or any crypto.
- **Demo batches:** `#/labels/1001` shows printable labels with the public QR and the scratch-off seal. Click a seal to "scratch" it, then **Open seal link**.

## Why most "QR + blockchain" ideas fail, and what PillGrim does differently

A QR code is just a picture. A counterfeiter can photocopy the QR from one genuine pack onto 10,000 fake packs, and each one will scan "genuine". Recording the supply chain on a blockchain does not fix that, because the clone points at a real record.

PillGrim fixes it with a **Commit-Reveal Seal**:

| | What it is | Who sees it |
|---|---|---|
| **Public QR** on the box | Batch ID + unit number | Anyone: shows the batch, the on-chain expiry and the full custody chain |
| **Hidden QR** under a scratch-off panel | A random 32-byte secret, unique to this one pack, plus a Merkle proof | Nobody until the pack is bought |

1. **Commit.** At the factory, the manufacturer's browser generates one secret per pack and builds a Merkle tree whose leaves are `hash(batchId, unitId, hash(secret))`. Only the **Merkle root** goes on-chain, so 10 or 100,000 packs cost one transaction. The secrets themselves never touch the chain.
2. **Reveal and burn.** At the counter, the pharmacist scratches the panel and scans the hidden QR. The contract checks the Merkle proof against the manufacturer's root and **burns that unit forever** (`markSold`).
3. **Result.** A guessed or forged secret fails the proof, so it scans red ("Forged seal"). A copied seal works at most once; every later scan shows "Seal already used at City Pharmacy on 28 Nov, 2:50 PM. This pack is a clone." A patient can also scan the public QR *before* paying: if it already says "sold", the pack in their hand is a copy.

### Supporting layers

- **Two-signature custody.** `transferOwnership` by the sender, then `acceptTransfer` by the receiver. Custody moves only when both sides sign, so nobody can inject "ghost" stock, and every hop has two timestamps.
- **Enforced route.** Manufacturer → Distributor(s) → Pharmacy. The contract rejects any other hop, and only licensed actors onboarded by the regulator can take part.
- **Locked expiry.** The expiry date is written once at registration. Expired batches cannot be shipped or sold, and a box with a relabelled expiry is exposed the moment anyone scans it, because the page shows the true date.
- **Crowd sentinel + auto-quarantine.** Anyone, including patients, can report a batch with `flagSuspicious` (one report per address). When **3 independent reporters** flag the same batch, the contract **freezes it automatically** (no more shipping or selling) until the regulator clears it.
- **Regulator kill switch.** `recallBatch` turns every unit of a batch red instantly, everywhere.
- **Diversion signal.** If a pack is found on a shop shelf while the chain says the batch is still with a distributor, the verify page warns that the stock may have been diverted or stolen.

### What the verify page can say

| Verdict | Colour | When |
|---|---|---|
| GENUINE: seal valid and unused | 🟢 | Real seal, at a pharmacy, not expired, not recalled |
| GENUINE batch, seal not yet used | 🟢 | Public QR only, everything fine |
| Already sold / Seal already used (clone) | 🟠 / 🔴 | Unit was burned before |
| Genuine batch, not released to any pharmacy | 🟠 | Possible diversion |
| FORGED SEAL | 🔴 | Hidden code fails the Merkle proof |
| EXPIRED on date | 🔴 | Past the locked expiry; a later date on the box means relabelling |
| QUARANTINED | 🔴 | 3+ reports or regulator action |
| RECALLED | 🔴 | Regulator kill switch |
| NOT REGISTERED / INVALID UNIT | 🔴 | The batch or unit number was never produced |

## Project layout

```
contracts/PillGrim.sol      Smart contract (OpenZeppelin AccessControl + MerkleProof)
test/PillGrim.test.js       14 tests: roles, custody, seals, clones, expiry, quarantine, recall
scripts/seal.js              Seal + Merkle tree generator (shared by tests and scripts)
scripts/deploy.js            Deploy, onboard demo actors locally, write ABI for the frontend
scripts/seed-demo.js         Create 3 demo batches and their printable seal sheets
frontend/                    React + Vite + ethers.js dApp
  src/pages/Verify.jsx       Public verify page (no wallet needed)
  src/pages/Dashboard.jsx    Role dashboards: Regulator, Manufacturer, Distributor, Pharmacy
  src/pages/Labels.jsx       Printable pack labels with public + scratch-off QR codes
  src/pages/Setup.jsx        One-click deployment to Sepolia from the browser (#/setup)
  public/config.json         Which chain + contract the app talks to (written by deploy/setup)
.github/workflows/pages.yml  Builds the app and publishes it on GitHub Pages
```

## Run it locally (about 5 minutes)

Requirements: Node.js 18+ and the MetaMask browser extension.

```bash
# 1. Install
npm install
npm --prefix frontend install

# 2. Test the contract
npm test

# 3. Start a local blockchain (leave this terminal open)
npm run chain

# 4. In a second terminal: deploy, onboard demo actors, create demo batches
npm run deploy:local
npm run seed

# 5. Start the app
npm run app          # opens on http://localhost:5173
```

> **Every time you restart `npm run chain`, run steps 4 again**, and in MetaMask use Settings → Advanced → "Clear activity tab data" so nonces reset.

### Signing in

The easiest way is judge mode: on *Supply chain*, click **Act as …**. Locally these buttons use Hardhat's test accounts. To use MetaMask instead:

### MetaMask setup (optional)

1. Add a network: RPC `http://127.0.0.1:8545`, chain ID `31337`, symbol `ETH` (the app also offers to add it when you click Connect).
2. Import these Hardhat test accounts (Account → Import account → paste the private key). **These keys are public test keys. Never send real funds to them.**

| Role | Account | Private key |
|---|---|---|
| Regulator | #0 `0xf39F…2266` | `0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80` |
| Manufacturer (Acme Pharma) | #1 `0x7099…79C8` | `0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d` |
| Distributor (MedLogistics) | #2 `0x3C44…93BC` | `0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a` |
| Pharmacy (City Pharmacy) | #3 `0x90F7…b906` | `0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6` |

Switch accounts in MetaMask to switch roles; the dashboard follows.

### Scanning with a real phone

The QR codes contain links to the app. For a phone on the same Wi-Fi to open them:

1. `npm run chain` already listens on all interfaces, and `npm run app` runs Vite with `--host`.
2. Open the app on your laptop using its **LAN address** (Vite prints it, e.g. `http://192.168.1.20:5173`), then open the Labels page from there, so the printed QR codes point to that address.
3. The verify page reads the chain from `http://<same host>:8545` automatically, so no wallet is needed on the phone.

## Demo script (2–3 minutes)

Run the setup above first. `npm run seed` creates:

- **Batch 1001** Paracetamol, 12 sealed packs, already at City Pharmacy (the genuine story)
- **Batch 1002** Amoxicillin with a 2-minute shelf life (expired by the time you present)
- **Batch 1003** Cough syrup still with the distributor (diversion story)

1. **The problem (talk).** "A QR can be photocopied. Watch."
2. **Manufacturer** (*Act as Manufacturer*, or MetaMask account #1) → Supply chain → *Register a new batch*. Type a medicine name and click **Generate seals & register**. Point out that one transaction commits every pack. Click **Print labels**, show the public QR and the scratch panel. Optionally print and stick labels on empty boxes.
3. **Custody.** In the custody table, ship the batch to MedLogistics. Switch to **Distributor** with the *Sign in as…* menu at the top right: the shipment waits until you click **Sign receipt**. Ship to City Pharmacy, switch to **Pharmacy** and sign. Open the public QR: the timeline shows every hop with both signatures.
4. **Genuine sale: GREEN.** Open `#/labels/1001`, click the scratch panel of unit 0 and scan it with a phone (or right-click → copy link). The page says **GENUINE: seal valid and unused**. Signed in as the Pharmacy, click **Sell this pack** right on that page (or paste the link into *Sell a pack* on the dashboard).
5. **Clone: RED.** Scan the same hidden QR again: **SEAL ALREADY USED: this pack is a clone, consumed at City Pharmacy at 2:50 PM.** Then scan the public QR of that unit: "already sold". "A counterfeiter who copied this pack 10,000 times got exactly zero extra sales."
6. **Forged seal: RED.** Edit one character of the secret in the hidden link (`&s=…`) and open it: **FORGED SEAL**.
7. **Relabelled expiry: RED.** Open `#/labels/1002`, tick *Print a counterfeiter's copy with a relabelled expiry date*: the label says a date 3 years later. Scan it: **EXPIRED on (real date)**. The chain cannot be relabelled.
8. **Diversion: AMBER.** Scan `#/verify?b=1003&u=0`: genuine, but the chain says it is still with the distributor, so a pack on a shop shelf is suspicious.
9. **Crowd + regulator.** Sign in as 3 different roles in turn (e.g. Manufacturer, Distributor, Pharmacy) and press **Report** on the same batch: the third report freezes it automatically. As the **Regulator** (#0), press **Recall** on any batch and re-scan: **RECALLED: do not consume**.

## Put it on Sepolia + GitHub Pages (how the live app was set up)

Every push to `main` builds the app and publishes it to the `gh-pages` branch, which GitHub Pages serves (`.github/workflows/pages.yml`). If Pages is ever off, set Settings → Pages → Source to "Deploy from a branch", branch `gh-pages`.

The contract is deployed from the browser, so no private key is ever pasted into a terminal:

1. Open the live app at `#/setup` (or `http://localhost:5173/#/setup`). It creates a **setup wallet** in your browser and shows its address.
2. Send it about **0.1 Sepolia ETH**, from a faucet (paste the address) or with **Send from MetaMask**. Optionally type your own MetaMask address as *Owner*, so it gets admin and regulator rights.
3. Click **Run setup**. The page deploys the contract, creates demo wallets for the manufacturer, distributor and pharmacy, funds and onboards them, and loads three demo batches (1001 genuine at the pharmacy, 1002 expiring 15 minutes later, 1003 still at the distributor). If anything fails, press **Resume setup**: finished steps are skipped.
4. Click **Copy config** and commit it as `frontend/public/config.sepolia.json`. The next Pages build uses it, so every visitor sees this deployment. (**Use it in this browser now** previews it immediately on your own browser.)

The demo wallet keys are in that public config by design, so anyone can try the roles. That is fine on a testnet, where the ETH has no value, but never do this on a real network. To start over, open `#/setup`, click *Start a fresh setup* and repeat.

### Command-line alternative

```bash
SEPOLIA_RPC_URL=https://... PRIVATE_KEY=0xyourkey npm run deploy:sepolia
```

This writes `frontend/public/config.sepolia.json` with the contract address but no demo wallets; onboard actors from the Regulator dashboard.

## Compiler note

`hardhat.config.js` compiles with the `solc` npm package (solc-js 0.8.24), so it works offline or on networks that block the Solidity binary download. To use Hardhat's native compiler instead, delete the `subtask(...)` block.

## Security notes and limits of the MVP

- **Secrets are revealed at sale.** After `markSold`, the secret is public on-chain, which is fine because the unit is already burned.
- **Who can burn a seal.** Only the pharmacy that currently holds the batch can sell from it, so a stolen seal cannot be "sold" by an outsider to poison a genuine pack.
- **Reports can be spammed by fake accounts.** Auto-quarantine needs 3 distinct addresses; in production, reports would need a phone-verified identity or a small stake, and the regulator can always clear a batch.
- **Location is not verified.** Regions are what the regulator registers for each actor, not GPS.
- **Seal sheets.** The manufacturer's browser keeps the secrets (localStorage + a downloadable JSON) to print labels. In production these go straight to the label printer and are deleted.

## Roadmap

- Scan anomaly score: log public pre-scans with coarse location; many scans of one unit across districts, or outside the custodian's district, raise an automatic flag.
- SMS / USSD fallback for feature phones: text the code to a short number, get GENUINE / FAKE back.
- Gasless patient reports via a relayer (meta-transactions), so patients don't need ETH.
- Lab certificates (COA) on IPFS, linked from each batch.
- Deploy on a low-fee network (Polygon PoS or an Ethereum L2) for production volumes.
- Integration with India's existing pharma track-and-trace (barcode on API/drug labels) so the public QR can sit next to the mandated code.
