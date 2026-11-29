import React, { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { loadSheet, publicUrl, sealUrl } from "../lib/seal.js";
import { fmtDate } from "../lib/chain.js";

/** Printable pack labels: public QR + hidden one-time seal QR under a "scratch" panel. */
export default function Labels({ batchId }) {
  const [sheet, setSheet] = useState(null);
  const [err, setErr] = useState("");
  const [revealed, setRevealed] = useState({});
  const [relabel, setRelabel] = useState(false);

  useEffect(() => {
    loadSheet(batchId).then(setSheet).catch((e) => setErr(e.message));
  }, [batchId]);

  if (err) return <div className="card">{err}</div>;
  if (!sheet) return <div className="card">Loading seal sheet…</div>;

  // A counterfeiter's relabel adds 3 years to the printed expiry.
  const printedExpiry = relabel ? sheet.expiryDate + 3 * 365 * 86400 : sheet.expiryDate;

  return (
    <div>
      <div className="card no-print">
        <h2>Pack labels · Batch #{sheet.batchId}</h2>
        <p className="small">Each label has a PUBLIC QR (anyone can check the batch and custody) and a HIDDEN QR under a scratch-off panel holding the one-time secret. Click a panel to "scratch" it. Print this page to stick on demo packs.</p>
        <label className="row">
          <input type="checkbox" checked={relabel} onChange={(e) => setRelabel(e.target.checked)} /> Print a counterfeiter's copy with a <b>&nbsp;relabelled expiry date&nbsp;</b> (for the demo)
        </label>
        <button onClick={() => window.print()}>Print labels</button>
      </div>
      <div className="labels">
        {sheet.units.map((u) => (
          <div className={`label ${relabel ? "relabel" : ""}`} key={u.unitId}>
            <div className="label-head">
              <b>{sheet.drugName}</b>
              <span>Batch {sheet.batchId} · Unit {u.unitId}</span>
              <span>MFG {fmtDate(sheet.mfgDate)} · EXP {fmtDate(printedExpiry)}</span>
            </div>
            <div className="label-body">
              <div className="qr">
                <QRCodeSVG value={publicUrl(sheet.batchId, u.unitId)} size={96} level="M" />
                <a href={publicUrl(sheet.batchId, u.unitId)}>Scan to verify</a>
              </div>
              <div className="qr scratch" onClick={() => setRevealed({ ...revealed, [u.unitId]: !revealed[u.unitId] })}>
                <QRCodeSVG value={sealUrl(sheet.batchId, u.unitId, u.secret, u.proof)} size={96} level="L" />
                {!revealed[u.unitId] && <div className="foil">SCRATCH<br />after purchase</div>}
                {revealed[u.unitId] ? (
                  <a className="no-print" href={sealUrl(sheet.batchId, u.unitId, u.secret, u.proof)} onClick={(e) => e.stopPropagation()}>Open seal link</a>
                ) : (
                  <span>One-time seal</span>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
