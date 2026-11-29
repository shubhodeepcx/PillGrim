import React, { useEffect, useState } from "react";
import { readContract, actorInfo, fmtDate, friendlyError, STATUS, shortAddr, FROM_BLOCK } from "../lib/chain.js";
import { parseCode } from "../lib/seal.js";

/**
 * Public verification page. Works without a wallet.
 * Public QR  -> batch + unit: shows expiry, custody chain and whether the unit is already sold.
 * Hidden QR  -> also carries the one-time secret + Merkle proof: checks the seal itself.
 */
export default function Verify({ params, wallet, connect }) {
  const [input, setInput] = useState({ b: params.get("b") || "", u: params.get("u") || "" });
  const [code, setCode] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const b = params.get("b");
    const u = params.get("u");
    if (b != null && u != null) {
      const c = parseCode(window.location.hash);
      setInput({ b, u });
      setCode(c);
    }
  }, [params.toString()]);

  useEffect(() => {
    if (code) run(code);
  }, [code]);

  function submit(e) {
    e.preventDefault();
    const pasted = input.paste?.trim();
    const c = pasted ? parseCode(pasted) : { batchId: input.b, unitId: input.u, secret: null, proof: [] };
    if (!c || c.batchId === "" || c.unitId === "") return setResult({ error: "Enter a batch and unit number, or paste a scanned code." });
    window.location.hash = `#/verify?b=${c.batchId}&u=${c.unitId}` + (c.secret ? `&s=${c.secret.slice(2)}&p=${c.proof.map((h) => h.slice(2)).join("")}` : "");
  }

  async function run(c) {
    setLoading(true);
    setResult(null);
    try {
      setResult(await evaluate(c));
    } catch (e) {
      setResult({ error: "Could not reach the blockchain: " + friendlyError(e) });
    }
    setLoading(false);
  }

  return (
    <div className="verify">
      <section className="hero">
        <h1>Is this medicine genuine?</h1>
        <p>Scan the QR on the pack with your phone camera, or enter the code below. The hidden QR under the scratch panel proves the pack is real, and it works only once.</p>
        <form onSubmit={submit} className="verify-form">
          <input placeholder="Batch ID" value={input.b} onChange={(e) => setInput({ ...input, b: e.target.value })} />
          <input placeholder="Unit #" value={input.u} onChange={(e) => setInput({ ...input, u: e.target.value })} />
          <button type="submit">Verify</button>
          <input className="wide" placeholder="…or paste a scanned code / link" value={input.paste || ""} onChange={(e) => setInput({ ...input, paste: e.target.value })} />
        </form>
      </section>

      {loading && <div className="card">Checking the blockchain…</div>}
      {result?.error && <div className="card verdict red"><h2>{result.error}</h2></div>}
      {result && !result.error && <Result r={result} code={code} wallet={wallet} connect={connect} onReported={() => run(code)} />}
    </div>
  );
}

async function evaluate({ batchId, unitId, secret, proof }) {
  const b = await readContract.getBatch(batchId);
  const status = Number(b.status);
  if (status === 0) {
    return { tone: "red", title: "NOT REGISTERED — likely counterfeit", detail: `No manufacturer ever registered batch ${batchId}. Do not consume. Report it to the pharmacist or regulator.`, batchId, unitId };
  }
  const now = Math.floor(Date.now() / 1000);
  const [history, unit, recalls, flags, regLogs, manufacturer, custodian, pending] = await Promise.all([
    readContract.getHistory(batchId),
    Number(unitId) < Number(b.unitCount) ? readContract.getUnit(batchId, unitId) : null,
    readContract.queryFilter(readContract.filters.BatchRecalled(batchId), FROM_BLOCK),
    readContract.queryFilter(readContract.filters.BatchFlagged(batchId), FROM_BLOCK),
    readContract.queryFilter(readContract.filters.BatchRegistered(batchId), FROM_BLOCK),
    actorInfo(b.manufacturer),
    actorInfo(b.custodian),
    actorInfo(b.pendingCustodian),
  ]);
  const regBlock = regLogs[0] ? await regLogs[0].getBlock() : null;
  const hops = await Promise.all(history.map(async (h) => ({ from: await actorInfo(h.from), to: await actorInfo(h.to), initiatedAt: h.initiatedAt, acceptedAt: h.acceptedAt })));
  const sale = unit && unit.sold ? { pharmacy: await actorInfo(unit.pharmacy), time: unit.time } : null;
  const sealValid = secret ? await readContract.verifySeal(batchId, unitId, secret, proof) : null;

  const base = { batchId, unitId, b, manufacturer, custodian, pending, hops, sale, flags, regTime: regBlock?.timestamp, hasSeal: !!secret, sealValid };
  const expired = now > Number(b.expiryDate);

  if (unit === null) return { ...base, tone: "red", title: "INVALID UNIT NUMBER — counterfeit", detail: `Batch ${batchId} only has ${b.unitCount} units. This unit number was never produced.` };
  if (status === 3) return { ...base, tone: "red", title: "RECALLED — do not consume", detail: `The regulator recalled this batch${recalls[0] ? `: “${recalls[0].args.reason}”` : "."} Return it to the pharmacy.` };
  if (secret && !sealValid) return { ...base, tone: "red", title: "FORGED SEAL — counterfeit", detail: "The hidden code does not match anything the manufacturer committed on-chain. This pack is fake." };
  if (expired) return { ...base, tone: "red", title: `EXPIRED on ${fmtDate(b.expiryDate)}`, detail: "The expiry date is locked on the blockchain at manufacture. If the box shows a later date, the label has been altered." };
  if (status === 2) return { ...base, tone: "red", title: "QUARANTINED — under investigation", detail: `This batch was frozen after ${b.flagCount} counterfeit report(s). Do not consume until the regulator clears it.` };
  if (sale) {
    return {
      ...base,
      tone: secret ? "red" : "amber",
      title: secret ? "SEAL ALREADY USED — this pack is a clone" : "This pack was already sold",
      detail: `The one-time seal was consumed at ${sale.pharmacy.name} (${sale.pharmacy.region}) on ${fmtDate(sale.time, true)}. If that was your own purchase just now, you are fine. If you are being sold this pack now, it is a copy of a genuine one: report it.`,
    };
  }
  if (custodian.role !== "Pharmacy") {
    return { ...base, tone: "amber", title: "Genuine batch, but not released to any pharmacy", detail: `The chain says this batch is still with ${custodian.name} (${custodian.role}). If you found it on a shop shelf, it may have been diverted or stolen.` };
  }
  return {
    ...base,
    tone: "green",
    title: secret ? "GENUINE — seal valid and unused" : "GENUINE batch — seal not yet used",
    detail: secret
      ? `This exact pack was committed by ${manufacturer.name} and is in the custody of ${custodian.name}, ${custodian.region}. The pharmacist will burn the seal when it is sold to you.`
      : `Registered by ${manufacturer.name}, now with ${custodian.name}, ${custodian.region}. Scratch the panel after purchase and scan the hidden code to prove it is this exact pack.`,
  };
}

function Result({ r, code, wallet, connect, onReported }) {
  const { b } = r;
  const [sellMsg, setSellMsg] = useState("");
  const canSell = r.tone === "green" && r.hasSeal && wallet && b && wallet.address.toLowerCase() === b.custodian.toLowerCase();
  async function sell() {
    setSellMsg("Burning the seal…");
    try {
      await (await wallet.contract.markSold(code.batchId, code.unitId, code.secret, code.proof)).wait();
      setSellMsg("");
      onReported();
    } catch (e) {
      setSellMsg(friendlyError(e));
    }
  }
  const icon = { green: "✔", amber: "!", red: "✖" }[r.tone];
  return (
    <>
      <div className={`card verdict ${r.tone}`}>
        <div className="verdict-icon">{icon}</div>
        <div>
          <h2>{r.title}</h2>
          <p>{r.detail}</p>
          {r.hasSeal && r.sealValid && <p className="small">Seal check: the hidden code matches the manufacturer's Merkle commitment.</p>}
          {canSell && <p><button onClick={sell}>Sell this pack as {r.custodian?.name} (burn the seal)</button></p>}
          {sellMsg && <p className="small">{sellMsg}</p>}
        </div>
      </div>

      {b && (
        <div className="grid2">
          <div className="card">
            <h3>Pack details</h3>
            <dl>
              <dt>Medicine</dt><dd>{b.drugName}</dd>
              <dt>Batch / unit</dt><dd>#{r.batchId} / unit {r.unitId} of {b.unitCount.toString()}</dd>
              <dt>Manufactured</dt><dd>{fmtDate(b.mfgDate)}</dd>
              <dt>Expiry (on-chain)</dt><dd><b>{fmtDate(b.expiryDate)}</b> <span className="small">— compare with the box</span></dd>
              <dt>Batch status</dt><dd>{STATUS[Number(b.status)]}{Date.now() / 1000 > Number(b.expiryDate) ? " · expired" : ""}</dd>
              <dt>Sold so far</dt><dd>{b.soldCount.toString()} of {b.unitCount.toString()} units</dd>
              <dt>Lab certificate</dt><dd className="mono">{b.ipfsCid || "—"}</dd>
            </dl>
          </div>
          <div className="card">
            <h3>Chain of custody</h3>
            <ol className="timeline">
              <li>
                <b>{r.manufacturer?.name}</b> <span className="tag">Manufacturer</span>
                <div className="small">Registered batch {r.regTime ? fmtDate(r.regTime, true) : ""}</div>
              </li>
              {r.hops.map((h, i) => (
                <li key={i}>
                  <b>{h.to.name}</b> <span className="tag">{h.to.role}</span> <span className="small">{h.to.region}</span>
                  <div className="small">Sent by {h.from.name} {fmtDate(h.initiatedAt, true)} · receipt signed {fmtDate(h.acceptedAt, true)}</div>
                </li>
              ))}
              {r.pending && (
                <li className="pending">
                  <b>{r.pending.name}</b> <span className="tag">{r.pending.role}</span>
                  <div className="small">In transit, waiting for the receiver's signature</div>
                </li>
              )}
              {r.sale && (
                <li className="sold">
                  <b>Sold to patient</b> at {r.sale.pharmacy.name}
                  <div className="small">Seal burned {fmtDate(r.sale.time, true)}</div>
                </li>
              )}
            </ol>
          </div>
        </div>
      )}

      {b && <ReportBox batchId={r.batchId} flags={r.flags} wallet={wallet} connect={connect} onReported={onReported} />}
    </>
  );
}

function ReportBox({ batchId, flags, wallet, connect, onReported }) {
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState("");
  async function report(e) {
    e.preventDefault();
    if (!wallet) return connect();
    setMsg("Submitting report…");
    try {
      await (await wallet.contract.flagSuspicious(batchId, reason || "Suspicious pack", "")).wait();
      setMsg("Report recorded on-chain. Thank you. 3 independent reports quarantine the batch automatically.");
      onReported();
    } catch (e) {
      setMsg(friendlyError(e));
    }
  }
  return (
    <div className="card">
      <h3>Report a suspicious pack</h3>
      <p className="small">Reports are public and permanent. When 3 different people report the same batch, the contract freezes it until the regulator investigates.</p>
      <form onSubmit={report} className="row">
        <input className="wide" placeholder="What looks wrong? e.g. seal already used, spelling errors on box" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button type="submit">{wallet ? "Report" : "Connect wallet to report"}</button>
      </form>
      {msg && <p className="small">{msg}</p>}
      {flags?.length > 0 && (
        <ul className="flags">
          {flags.map((f, i) => (
            <li key={i}>⚑ {shortAddr(f.args.reporter)}: “{f.args.reason}”</li>
          ))}
        </ul>
      )}
    </div>
  );
}
