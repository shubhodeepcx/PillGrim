import React, { useEffect, useState, useCallback } from "react";
import { ethers } from "ethers";
import { listActors, listBatches, actorInfo, friendlyError, fmtDate, shortAddr, STATUS, ROLE_IDS, readContract, demoRoles, explorerTx } from "../lib/chain.js";
import { createSealBatch, saveSheet, parseCode } from "../lib/seal.js";

export default function Dashboard({ wallet, me, connect }) {
  const [batches, setBatches] = useState([]);
  const [actors, setActors] = useState([]);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    (async () => {
      const [bs, as] = await Promise.all([listBatches(), listActors()]);
      setBatches(bs);
      setActors(as);
    })().catch(console.error);
  }, [tick]);

  if (!wallet) {
    return (
      <div className="card center">
        <h2>Supply-chain dashboard</h2>
        <p>Manufacturers, distributors, pharmacies and the regulator sign in with a wallet. Your on-chain role decides what you can do.</p>
        {demoRoles().length > 0 && (
          <>
            <p className="small">Judges and visitors: try any role instantly with a built-in test wallet.</p>
            <div className="row center-row">
              {demoRoles().map((r) => (
                <button key={r} onClick={() => connect(r)}>Act as {r}</button>
              ))}
            </div>
          </>
        )}
        <p><button className="secondary" onClick={() => connect("metamask")}>Use my MetaMask wallet</button></p>
      </div>
    );
  }

  const role = me?.role;
  return (
    <div className="dashboard">
      <div className="card">
        <h2>{me?.name} <span className="tag">{role}</span></h2>
        <p className="small">{me?.region ? `${me.region} · ` : ""}{wallet.address}</p>
        {role === "Unregistered" && <p>This account has no supply-chain role. Ask the regulator to onboard it, or use the public Verify page.</p>}
      </div>

      {role === "Regulator" && <RegulatorPanel wallet={wallet} batches={batches} actors={actors} refresh={refresh} />}
      {role === "Manufacturer" && <CreateBatch wallet={wallet} refresh={refresh} />}
      {["Manufacturer", "Distributor", "Pharmacy"].includes(role) && (
        <CustodyPanel wallet={wallet} role={role} batches={batches} actors={actors} refresh={refresh} />
      )}
      {role === "Pharmacy" && <SellPanel wallet={wallet} refresh={refresh} />}
    </div>
  );
}

function useTx(refresh) {
  const [msg, setMsg] = useState("");
  const send = async (label, fn) => {
    setMsg(`${label}… confirm in MetaMask`);
    try {
      const tx = await fn();
      setMsg(`${label}… waiting for block`);
      await tx.wait();
      const link = explorerTx(tx.hash);
      setMsg(link ? <>✔ {label} done · <a href={link} target="_blank" rel="noreferrer">view transaction</a></> : `✔ ${label} done`);
      refresh?.();
      return true;
    } catch (e) {
      setMsg(`✖ ${friendlyError(e)}`);
      return false;
    }
  };
  return [msg, send, setMsg];
}

// ---------------------------------------------------------------- manufacturer

function CreateBatch({ wallet, refresh }) {
  const today = new Date().toISOString().slice(0, 10);
  const inTwoYears = new Date(Date.now() + 730 * 864e5).toISOString().slice(0, 10);
  const [f, setF] = useState({ batchId: String(2000 + Math.floor(Math.random() * 8000)), drug: "", mfg: today, exp: inTwoYears, units: 10, cid: "" });
  const [created, setCreated] = useState(null);
  const [msg, send] = useTx(refresh);

  async function submit(e) {
    e.preventDefault();
    const units = Number(f.units);
    const seals = createSealBatch(BigInt(f.batchId), units);
    const mfg = Math.floor(new Date(f.mfg).getTime() / 1000);
    const exp = Math.floor(new Date(f.exp).getTime() / 1000);
    const ok = await send("Registering batch", () => wallet.contract.registerBatch(f.batchId, f.drug, mfg, exp, seals.root, units, f.cid));
    if (ok) {
      const sheet = { batchId: Number(f.batchId), drugName: f.drug, mfgDate: mfg, expiryDate: exp, root: seals.root, units: seals.units };
      saveSheet(sheet);
      setCreated(sheet);
    }
  }

  function download() {
    const blob = new Blob([JSON.stringify(created, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `seal-sheet-batch-${created.batchId}.json`;
    a.click();
  }

  return (
    <div className="card">
      <h3>Register a new batch</h3>
      <p className="small">Your browser generates a random secret for every unit and commits only the Merkle root on-chain, so thousands of units cost one transaction. Secrets are printed under the scratch panels and never published until the pack is sold.</p>
      <form onSubmit={submit} className="form-grid">
        <label>Batch ID<input value={f.batchId} onChange={(e) => setF({ ...f, batchId: e.target.value })} required /></label>
        <label>Medicine<input value={f.drug} placeholder="e.g. Metformin 500mg" onChange={(e) => setF({ ...f, drug: e.target.value })} required /></label>
        <label>Manufactured<input type="date" value={f.mfg} onChange={(e) => setF({ ...f, mfg: e.target.value })} /></label>
        <label>Expiry (locked forever)<input type="date" value={f.exp} onChange={(e) => setF({ ...f, exp: e.target.value })} /></label>
        <label>Units<input type="number" min="1" max="5000" value={f.units} onChange={(e) => setF({ ...f, units: e.target.value })} /></label>
        <label>Lab certificate (IPFS CID)<input value={f.cid} placeholder="ipfs://…" onChange={(e) => setF({ ...f, cid: e.target.value })} /></label>
        <button type="submit">Generate seals & register</button>
      </form>
      {msg && <p className="small">{msg}</p>}
      {created && (
        <div className="banner ok">
          Batch #{created.batchId} registered with {created.units.length} sealed units. <a href={`#/labels/${created.batchId}`}>Print labels</a> · <button className="link" onClick={download}>Download seal sheet</button>
        </div>
      )}
    </div>
  );
}

// --------------------------------------------------------------------- custody

function CustodyPanel({ wallet, role, batches, actors, refresh }) {
  const me = wallet.address.toLowerCase();
  const incoming = batches.filter((b) => b.pendingCustodian.toLowerCase() === me);
  const mine = batches.filter((b) => b.custodian.toLowerCase() === me);
  const nextRoles = role === "Manufacturer" ? ["Distributor"] : role === "Distributor" ? ["Distributor", "Pharmacy"] : [];
  const recipients = actors.filter((a) => nextRoles.includes(a.role) && a.address.toLowerCase() !== me);
  const [msg, send] = useTx(refresh);
  const [to, setTo] = useState({});

  return (
    <div className="card">
      <h3>Custody</h3>
      {msg && <p className="small">{msg}</p>}
      <h4>Incoming shipments ({incoming.length})</h4>
      {incoming.length === 0 && <p className="small">Nothing waiting for your signature.</p>}
      {incoming.map((b) => (
        <div className="row item" key={b.id}>
          <span><b>#{b.id.toString()}</b> {b.drugName}</span>
          <BatchFrom addr={b.custodian} />
          <button onClick={() => send(`Accepting #${b.id}`, () => wallet.contract.acceptTransfer(b.id))}>Sign receipt</button>
        </div>
      ))}

      <h4>Batches in your custody ({mine.length})</h4>
      {mine.length === 0 && <p className="small">None.</p>}
      <table>
        <thead>
          <tr><th>Batch</th><th>Medicine</th><th>Expiry</th><th>Status</th><th>Sold</th><th></th></tr>
        </thead>
        <tbody>
          {mine.map((b) => (
            <tr key={b.id}>
              <td><a href={`#/verify?b=${b.id}&u=0`}>#{b.id.toString()}</a></td>
              <td>{b.drugName}</td>
              <td>{fmtDate(b.expiryDate)}</td>
              <td><StatusTag s={b.status} exp={b.expiryDate} /></td>
              <td>{b.soldCount.toString()}/{b.unitCount.toString()}</td>
              <td className="actions">
                {role === "Manufacturer" && <a href={`#/labels/${b.id}`}>Labels</a>}
                {nextRoles.length > 0 && b.pendingCustodian === ethers.ZeroAddress && (
                  <>
                    <select value={to[b.id] || ""} onChange={(e) => setTo({ ...to, [b.id]: e.target.value })}>
                      <option value="">Send to…</option>
                      {recipients.map((a) => (
                        <option key={a.address} value={a.address}>{a.name} ({a.role}, {a.region})</option>
                      ))}
                    </select>
                    <button disabled={!to[b.id]} onClick={() => send(`Shipping #${b.id}`, () => wallet.contract.transferOwnership(b.id, to[b.id]))}>Ship</button>
                  </>
                )}
                {b.pendingCustodian !== ethers.ZeroAddress && (
                  <>
                    <span className="small">awaiting <BatchFrom addr={b.pendingCustodian} plain /></span>
                    <button className="secondary" onClick={() => send(`Cancelling #${b.id}`, () => wallet.contract.cancelTransfer(b.id))}>Cancel</button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BatchFrom({ addr, plain }) {
  const [a, setA] = useState(null);
  useEffect(() => {
    actorInfo(addr).then(setA);
  }, [addr]);
  if (!a) return <span>{shortAddr(addr)}</span>;
  return plain ? <span>{a.name}</span> : <span className="small">from {a.name} ({a.role})</span>;
}

function StatusTag({ s, exp }) {
  const expired = Date.now() / 1000 > Number(exp);
  const label = expired && Number(s) === 1 ? "Expired" : STATUS[Number(s)];
  const cls = { Active: "ok", Expired: "bad", Quarantined: "warn", Recalled: "bad" }[label] || "";
  return <span className={`tag ${cls}`}>{label}</span>;
}

// -------------------------------------------------------------------- pharmacy

function SellPanel({ wallet, refresh }) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState(null);
  const [msg, send, setMsg] = useTx(refresh);

  async function check(e) {
    e.preventDefault();
    setMsg("");
    const c = parseCode(text.trim());
    if (!c || !c.secret) return setPreview({ bad: "Scan the HIDDEN code from under the scratch panel (it contains the seal secret)." });
    const valid = await readContract.verifySeal(c.batchId, c.unitId, c.secret, c.proof);
    const unit = valid ? await readContract.getUnit(c.batchId, c.unitId) : null;
    setPreview({ c, valid, sold: unit?.sold });
  }

  async function sell() {
    const { c } = preview;
    const ok = await send(`Selling batch ${c.batchId} unit ${c.unitId}`, () => wallet.contract.markSold(c.batchId, c.unitId, c.secret, c.proof));
    if (ok) setPreview({ ...preview, sold: true });
  }

  return (
    <div className="card">
      <h3>Sell a pack (burn its seal)</h3>
      <p className="small">At the counter, scratch the panel, scan the hidden QR and paste the link here. The contract checks the seal against the manufacturer's commitment and burns it, so a copied pack can never be sold again.</p>
      <form onSubmit={check} className="row">
        <input className="wide" placeholder="Paste scanned hidden-code link" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit">Check seal</button>
      </form>
      {preview?.bad && <p className="banner error">{preview.bad}</p>}
      {preview?.c && (
        <div className={`banner ${preview.valid && !preview.sold ? "ok" : "error"}`}>
          Batch {preview.c.batchId}, unit {preview.c.unitId}:{" "}
          {!preview.valid ? "FORGED SEAL. Do not sell; report the supplier." : preview.sold ? "seal already used. This pack is a clone." : "genuine and unused."}
          {preview.valid && !preview.sold && <button onClick={sell}>Confirm sale</button>}
        </div>
      )}
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}

// ------------------------------------------------------------------- regulator

function RegulatorPanel({ wallet, batches, actors, refresh }) {
  const [msg, send] = useTx(refresh);
  const [a, setA] = useState({ address: "", role: "Pharmacy", name: "", region: "" });
  const [reason, setReason] = useState({});

  return (
    <>
      <div className="card">
        <h3>Onboard a licensed actor</h3>
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            send(`Onboarding ${a.name}`, () => wallet.contract.registerActor(a.address, ROLE_IDS[a.role], a.name, a.region));
          }}
        >
          <label>Wallet address<input value={a.address} onChange={(e) => setA({ ...a, address: e.target.value })} required /></label>
          <label>Role
            <select value={a.role} onChange={(e) => setA({ ...a, role: e.target.value })}>
              {["Manufacturer", "Distributor", "Pharmacy", "Regulator"].map((r) => <option key={r}>{r}</option>)}
            </select>
          </label>
          <label>Name<input value={a.name} onChange={(e) => setA({ ...a, name: e.target.value })} required /></label>
          <label>Region / district<input value={a.region} onChange={(e) => setA({ ...a, region: e.target.value })} /></label>
          <button type="submit">Grant role</button>
        </form>
        {msg && <p className="small">{msg}</p>}
        <h4>Registered actors ({actors.length})</h4>
        <ul className="actors">
          {actors.map((x) => (
            <li key={x.address}><span className="tag">{x.role}</span> {x.name} <span className="small">{x.region} · {shortAddr(x.address)}</span></li>
          ))}
        </ul>
      </div>

      <div className="card">
        <h3>All batches</h3>
        <table>
          <thead>
            <tr><th>Batch</th><th>Medicine</th><th>Custodian</th><th>Expiry</th><th>Status</th><th>Reports</th><th>Sold</th><th>Action</th></tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.id}>
                <td><a href={`#/verify?b=${b.id}&u=0`}>#{b.id.toString()}</a></td>
                <td>{b.drugName}</td>
                <td><BatchFrom addr={b.custodian} plain /></td>
                <td>{fmtDate(b.expiryDate)}</td>
                <td><StatusTag s={b.status} exp={b.expiryDate} /></td>
                <td>{b.flagCount.toString()}</td>
                <td>{b.soldCount.toString()}/{b.unitCount.toString()}</td>
                <td className="actions">
                  {Number(b.status) !== 3 && (
                    <>
                      <input placeholder="reason" value={reason[b.id] || ""} onChange={(e) => setReason({ ...reason, [b.id]: e.target.value })} />
                      {Number(b.status) === 1 && (
                        <button className="secondary" onClick={() => send(`Quarantining #${b.id}`, () => wallet.contract.flagSuspicious(b.id, reason[b.id] || "Regulator quarantine", ""))}>Quarantine</button>
                      )}
                      {Number(b.status) === 2 && (
                        <button className="secondary" onClick={() => send(`Clearing #${b.id}`, () => wallet.contract.clearBatch(b.id))}>Clear</button>
                      )}
                      <button className="danger" onClick={() => send(`Recalling #${b.id}`, () => wallet.contract.recallBatch(b.id, reason[b.id] || "Regulatory recall"))}>Recall</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
