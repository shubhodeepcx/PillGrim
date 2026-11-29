import React, { useEffect, useMemo, useRef, useState } from "react";
import { ethers } from "ethers";
import { ABI, BYTECODE, CONTRACT, LOCAL_CONFIG_KEY, friendlyError, ROLE_IDS } from "../lib/chain.js";
import { createSealBatch } from "../lib/seal.js";

/**
 * One-time setup for a public testnet (Sepolia) or any EVM chain.
 * A "setup wallet" is created in this browser. Fund it (faucet or MetaMask), then it:
 * deploys PillGrim, creates and funds demo wallets for each role, onboards the actors,
 * and creates three demo batches. The result is a config.json for hosting.
 */
const STATE_KEY = "pillgrim:setup";
const SEPOLIA = { rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com", explorer: "https://sepolia.etherscan.io" };
const SETUP_GAS = 7_000_000n; // deploy + onboarding + three demo batches, with headroom
const DAY = 86400;

function loadState() {
  try {
    return JSON.parse(localStorage.getItem(STATE_KEY)) || {};
  } catch {
    return {};
  }
}

export default function Setup() {
  const [st, setSt] = useState(() => {
    const s = loadState();
    if (!s.setupKey) s.setupKey = ethers.Wallet.createRandom().privateKey;
    if (!s.rpcUrl) s.rpcUrl = SEPOLIA.rpcUrl;
    if (s.explorer === undefined) s.explorer = SEPOLIA.explorer;
    return s;
  });
  const stRef = useRef(st);
  const save = (patch) => {
    stRef.current = { ...stRef.current, ...patch };
    localStorage.setItem(STATE_KEY, JSON.stringify(stRef.current));
    setSt(stRef.current);
  };
  useEffect(() => save({}), []);

  const [bal, setBal] = useState(null);
  const [gasPrice, setGasPrice] = useState(null);
  const [chainId, setChainId] = useState(null);
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [fundAmt, setFundAmt] = useState("0.1");

  const provider = useMemo(() => {
    const p = new ethers.JsonRpcProvider(st.rpcUrl, undefined, { cacheTimeout: -1 });
    p.pollingInterval = 2000;
    return p;
  }, [st.rpcUrl]);
  const setupWallet = useMemo(() => new ethers.Wallet(st.setupKey, provider), [st.setupKey, provider]);
  // NonceManager keeps nonces in order when we fire transactions back to back.
  const nm = (w) => new ethers.NonceManager(w);

  useEffect(() => {
    let stop = false;
    async function poll() {
      try {
        const p = new ethers.JsonRpcProvider(st.rpcUrl);
        const [b, fee, net] = await Promise.all([p.getBalance(setupWallet.address), p.getFeeData(), p.getNetwork()]);
        if (stop) return;
        setBal(b);
        setGasPrice(fee.maxFeePerGas || fee.gasPrice);
        setChainId(Number(net.chainId));
        p.destroy();
      } catch (e) {
        if (!stop) setErr("Cannot reach RPC: " + (e.shortMessage || e.message));
      }
    }
    poll();
    const t = setInterval(poll, 6000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [st.rpcUrl]);

  const setupCost = gasPrice ? gasPrice * SETUP_GAS : null;
  const minNeeded = setupCost ? setupCost * 2n : null; // half for setup, half shared among demo wallets
  const enough = bal != null && minNeeded != null && bal >= minNeeded;
  const add = (line, hash) => setLog((l) => [...l, { line, hash }]);
  const txLink = (h) => (st.explorer && h ? `${st.explorer}/tx/${h}` : null);

  async function fundFromMetaMask() {
    setErr("");
    try {
      if (!window.ethereum) throw new Error("MetaMask not found. Send test ETH from a faucet to the address above instead.");
      const mm = new ethers.BrowserProvider(window.ethereum);
      await mm.send("eth_requestAccounts", []);
      const hex = "0x" + chainId.toString(16);
      if (Number((await mm.getNetwork()).chainId) !== chainId) {
        await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
      }
      const signer = await new ethers.BrowserProvider(window.ethereum).getSigner();
      if (!st.owner) save({ owner: await signer.getAddress() });
      const tx = await signer.sendTransaction({ to: setupWallet.address, value: ethers.parseEther(fundAmt) });
      add(`Funding setup wallet with ${fundAmt} ETH from MetaMask`, tx.hash);
      await tx.wait();
      add("✔ Funded");
    } catch (e) {
      setErr(friendlyError(e));
    }
  }

  // Public RPCs sometimes drop a request; never hang forever on one step.
  const withTimeout = (promise, ms = 120000) =>
    Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error("The network did not answer in time. Reload the page")), ms))]);

  async function step(label, fn) {
    add(`${label}…`);
    const tx = await withTimeout(fn());
    const rcpt = await withTimeout(tx.wait());
    setLog((l) => [...l.slice(0, -1), { line: `✔ ${label}`, hash: tx.hash }]);
    return rcpt;
  }

  async function run() {
    setBusy(true);
    setErr("");
    try {
      let s = stRef.current;
      const setupSigner = nm(setupWallet);
      const net = await provider.getNetwork();
      const cid = Number(net.chainId);

      // 1. Deploy (resumable: skipped if already done for this setup wallet)
      if (!s.address) {
        const factory = new ethers.ContractFactory(ABI, BYTECODE, setupSigner);
        add("Deploying PillGrim contract…");
        const c = await factory.deploy(setupWallet.address);
        const rcpt = await c.deploymentTransaction().wait();
        setLog((l) => [...l.slice(0, -1), { line: `✔ Contract deployed at ${rcpt.contractAddress}`, hash: rcpt.hash }]);
        save({ address: rcpt.contractAddress, deployBlock: rcpt.blockNumber, chainId: cid, done: {} });
        s = stRef.current;
      }
      const dp = new ethers.Contract(s.address, ABI, setupSigner);

      // 2. Demo wallets for each role
      if (!s.wallets) {
        save({
          wallets: {
            Manufacturer: ethers.Wallet.createRandom().privateKey,
            Distributor: ethers.Wallet.createRandom().privateKey,
            Pharmacy: ethers.Wallet.createRandom().privateKey,
          },
        });
        s = stRef.current;
      }
      const w = Object.fromEntries(Object.entries(s.wallets).map(([k, pk]) => [k, nm(new ethers.Wallet(pk, provider))]));
      const addr = Object.fromEntries(Object.entries(s.wallets).map(([k, pk]) => [k, new ethers.Wallet(pk).address]));
      const done = { ...(s.done || {}) };
      const mark = (k) => {
        done[k] = true;
        save({ done: { ...done } });
      };

      // Share the remaining balance: each role wallet gets 1/4, the setup (demo regulator) wallet keeps the rest.
      if (!done.fund) {
        const fee = await provider.getFeeData();
        const reserve = (fee.maxFeePerGas || fee.gasPrice) * 1_500_000n;
        const balNow = await provider.getBalance(setupWallet.address);
        const each = (balNow - reserve) / 4n;
        if (each <= 0n) throw new Error("Not enough ETH left to fund the demo wallets.");
        for (const role of ["Manufacturer", "Distributor", "Pharmacy"]) {
          await step(`Funding demo ${role} wallet with ${Number(ethers.formatEther(each)).toFixed(4)} ETH`, () =>
            setupSigner.sendTransaction({ to: addr[role], value: each })
          );
        }
        mark("fund");
      }

      // 3. Onboard actors
      const actors = [
        ["Manufacturer", "Acme Pharma Ltd", "Baddi, HP"],
        ["Distributor", "MedLogistics Distributors", "Kolkata, WB"],
        ["Pharmacy", "City Pharmacy", "Kolkata, WB"],
      ];
      for (const [role, name, region] of actors) {
        if (done[`actor-${role}`]) continue;
        await step(`Onboarding ${name} as ${role}`, () => dp.registerActor(addr[role], ROLE_IDS[role], name, region));
        mark(`actor-${role}`);
      }
      if (s.owner && ethers.isAddress(s.owner) && !done.owner) {
        await step(`Making ${s.owner.slice(0, 8)}… the owner regulator`, () => dp.registerActor(s.owner, ROLE_IDS.Regulator, "Drug Regulator (owner)", ""));
        await step("Giving the owner admin rights", () => dp.grantRole(ethers.ZeroHash, s.owner));
        mark("owner");
      }

      // 4. Demo batches
      const now = Math.floor(Date.now() / 1000);
      const batches = [
        { id: 1001, drug: "Paracetamol 500mg (10 tablets)", mfg: now - 30 * DAY, exp: now + 730 * DAY, units: 12, to: "Pharmacy" },
        { id: 1002, drug: "Amoxicillin 250mg (10 capsules)", mfg: now - 700 * DAY, exp: now + 15 * 60, units: 6, to: "Pharmacy" },
        { id: 1003, drug: "Dextromethorphan Cough Syrup 100ml", mfg: now - 10 * DAY, exp: now + 365 * DAY, units: 6, to: "Distributor" },
      ];
      const sheets = { ...(s.sheets || {}) };
      const as = (role) => dp.connect(w[role]);
      for (const b of batches) {
        if (!sheets[b.id]) {
          const seals = createSealBatch(BigInt(b.id), b.units);
          sheets[b.id] = { batchId: b.id, drugName: b.drug, mfgDate: b.mfg, expiryDate: b.exp, root: seals.root, units: seals.units, contract: s.address };
          save({ sheets: { ...sheets } });
        }
        const sh = sheets[b.id];
        const k = (x) => `b${b.id}-${x}`;
        if (!done[k("reg")]) {
          await step(`Registering batch ${b.id} (${b.drug}, ${b.units} sealed packs)`, () =>
            as("Manufacturer").registerBatch(b.id, sh.drugName, sh.mfgDate, sh.expiryDate, sh.root, b.units, `ipfs://demo-coa-${b.id}`)
          );
          mark(k("reg"));
        }
        if (!done[k("t1")]) {
          await step(`Batch ${b.id}: Manufacturer ships to Distributor`, () => as("Manufacturer").transferOwnership(b.id, addr.Distributor));
          mark(k("t1"));
        }
        if (!done[k("a1")]) {
          await step(`Batch ${b.id}: Distributor signs receipt`, () => as("Distributor").acceptTransfer(b.id));
          mark(k("a1"));
        }
        if (b.to === "Pharmacy") {
          if (!done[k("t2")]) {
            await step(`Batch ${b.id}: Distributor ships to City Pharmacy`, () => as("Distributor").transferOwnership(b.id, addr.Pharmacy));
            mark(k("t2"));
          }
          if (!done[k("a2")]) {
            await step(`Batch ${b.id}: City Pharmacy signs receipt`, () => as("Pharmacy").acceptTransfer(b.id));
            mark(k("a2"));
          }
        }
      }
      const config = {
        network: cid === 11155111 ? "sepolia" : cid === 31337 ? "localhost" : `chain ${cid}`,
        chainId: cid,
        address: s.address,
        deployBlock: s.deployBlock,
        rpcUrl: s.rpcUrl,
        explorer: s.explorer,
        demoWallets: { ...s.wallets, Regulator: s.setupKey },
        demoSheets: sheets,
      };
      save({ config });
      add("✔ Setup complete. Copy the config below.");
    } catch (e) {
      setErr(friendlyError(e) + " — fix the issue and press Run setup again; finished steps are skipped.");
    }
    setBusy(false);
  }

  function useHere() {
    localStorage.setItem(LOCAL_CONFIG_KEY, JSON.stringify(st.config));
    window.location.hash = "#/dashboard";
    window.location.reload();
  }

  function reset() {
    localStorage.removeItem(STATE_KEY);
    window.location.reload();
  }

  const configText = st.config ? JSON.stringify(st.config, null, 2) : "";

  return (
    <div>
      <div className="card">
        <h2>Set up PillGrim on a blockchain</h2>
        <p className="small">
          This creates a setup wallet in this browser. Once it has test ETH, one click deploys the contract, creates demo wallets for the manufacturer, distributor and pharmacy, onboards them, and loads three demo batches. Use test networks only: the demo wallet keys end up in the public config.
        </p>
        <div className="form-grid">
          <label>RPC URL<input value={st.rpcUrl} onChange={(e) => save({ rpcUrl: e.target.value })} disabled={!!st.address} /></label>
          <label>Block explorer (optional)<input value={st.explorer} onChange={(e) => save({ explorer: e.target.value })} /></label>
          <label>Owner address (gets admin + regulator)<input value={st.owner || ""} placeholder="0x… your MetaMask address" onChange={(e) => save({ owner: e.target.value })} /></label>
        </div>
        <p className="small">Network: {chainId === 11155111 ? "Sepolia testnet" : chainId === 31337 ? "Local Hardhat" : chainId ? `chain ${chainId}` : "…"} {gasPrice != null && `· gas ≈ ${Number(ethers.formatUnits(gasPrice, "gwei")).toFixed(2)} gwei`}</p>
      </div>

      <div className="card">
        <h3>1. Fund the setup wallet</h3>
        <p>Send test ETH to <b className="mono">{setupWallet.address}</b></p>
        <p className="small">
          Balance: <b>{bal == null ? "…" : `${Number(ethers.formatEther(bal)).toFixed(4)} ETH`}</b>
          {minNeeded != null && ` · needs at least ${Number(ethers.formatEther(minNeeded)).toFixed(4)} ETH at today's gas price (0.1 recommended)`}
        </p>
        <p className="small">Paste the address into a Sepolia faucet, or send from MetaMask:</p>
        <div className="row">
          <input value={fundAmt} onChange={(e) => setFundAmt(e.target.value)} style={{ width: 90 }} /> ETH
          <button className="secondary" onClick={fundFromMetaMask} disabled={!chainId}>Send from MetaMask</button>
        </div>
      </div>

      <div className="card">
        <h3>2. Run setup</h3>
        <button onClick={run} disabled={busy || (!enough && !st.address)}>{busy ? "Working…" : st.config ? "Run again (already complete)" : st.address ? "Resume setup" : "Run setup"}</button>
        {!enough && !st.address && bal != null && <span className="small"> Waiting for funds…</span>}
        {err && <p className="banner error">{err}</p>}
        <ul className="log">
          {log.map((l, i) => (
            <li key={i}>
              {l.line} {txLink(l.hash) && <a href={txLink(l.hash)} target="_blank" rel="noreferrer">tx</a>}
            </li>
          ))}
        </ul>
      </div>

      {st.config && (
        <div className="card">
          <h3>3. Publish the config</h3>
          <p className="small">Save this as <code>frontend/public/config.sepolia.json</code> in the repo (or send it to whoever hosts the site). The hosted app reads it so every visitor sees this deployment.</p>
          <textarea className="config" readOnly value={configText} id="setup-config" />
          <div className="row">
            <button onClick={() => navigator.clipboard?.writeText(configText)}>Copy config</button>
            <button className="secondary" onClick={useHere}>Use it in this browser now</button>
          </div>
        </div>
      )}
      <p className="small">
        Contract on this page: {st.address || "not deployed yet"}. <button className="link" onClick={reset}>Start a fresh setup</button> (forgets this setup wallet; withdraw any ETH first).
      </p>
      {CONTRACT && <p className="small">The app is currently configured for {CONTRACT.network} at {CONTRACT.address}.</p>}
    </div>
  );
}
