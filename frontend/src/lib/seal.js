import { ethers } from "ethers";
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { CONTRACT } from "./chain.js";

/** Generate per-unit secrets in the browser and build the batch Merkle tree. */
export function createSealBatch(batchId, count) {
  const units = [];
  for (let unitId = 0; unitId < count; unitId++) {
    const secret = ethers.hexlify(ethers.randomBytes(32));
    units.push({ unitId, secret, secretHash: ethers.keccak256(secret) });
  }
  const tree = StandardMerkleTree.of(
    units.map((u) => [batchId.toString(), u.unitId.toString(), u.secretHash]),
    ["uint256", "uint256", "bytes32"]
  );
  for (const [i, v] of tree.entries()) units[Number(v[1])].proof = tree.getProof(i);
  return { root: tree.root, units: units.map(({ unitId, secret, proof }) => ({ unitId, secret, proof })) };
}

const appBase = () => window.location.origin + window.location.pathname;

/** URL printed as the PUBLIC QR on the pack. */
export function publicUrl(batchId, unitId) {
  return `${appBase()}#/verify?b=${batchId}&u=${unitId}`;
}

/** URL printed as the HIDDEN QR under the scratch-off panel. */
export function sealUrl(batchId, unitId, secret, proof) {
  const p = proof.map((h) => h.slice(2)).join("");
  return `${appBase()}#/verify?b=${batchId}&u=${unitId}&s=${secret.slice(2)}&p=${p}`;
}

/** Parse a scanned code (URL or bare query string) into its fields. */
export function parseCode(text) {
  const q = text.includes("?") ? text.slice(text.indexOf("?") + 1) : text;
  const params = new URLSearchParams(q);
  const b = params.get("b");
  const u = params.get("u");
  const s = params.get("s");
  const p = params.get("p") || "";
  if (b == null || u == null) return null;
  return {
    batchId: b,
    unitId: u,
    secret: s ? "0x" + s.replace(/^0x/, "") : null,
    proof: p ? p.match(/.{64}/g).map((h) => "0x" + h) : [],
  };
}

export function saveSheet(sheet) {
  sheet.contract = CONTRACT?.address;
  localStorage.setItem(`pillgrim:batch:${sheet.batchId}`, JSON.stringify(sheet));
}

export async function loadSheet(batchId) {
  const local = localStorage.getItem(`pillgrim:batch:${batchId}`);
  if (local) {
    const sheet = JSON.parse(local);
    // ignore sheets left over from a different deployment
    if (!sheet.contract || sheet.contract === CONTRACT?.address) return sheet;
  }
  const shipped = CONTRACT?.demoSheets?.[batchId];
  if (shipped) return shipped;
  const res = await fetch(`./demo/batch-${batchId}.json`);
  if (!res.ok) throw new Error("No seal sheet found for this batch on this device.");
  return res.json();
}
