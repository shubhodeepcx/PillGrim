import { ethers } from "ethers";
import artifact from "../contracts/PillGrim.artifact.json";

export const ABI = artifact.abi;
export const BYTECODE = artifact.bytecode;

// Runtime configuration, loaded from ./config.json before the app renders (see main.jsx).
// Live ES-module bindings: every importer sees the values set by initChain().
export let CONTRACT = null;
export let RPC_URL = "";
export let readProvider = null;
export let readContract = null;
export let FROM_BLOCK = 0;

export const LOCAL_CONFIG_KEY = "pillgrim:config";

export async function loadConfig() {
  try {
    const local = localStorage.getItem(LOCAL_CONFIG_KEY);
    if (local) return { ...JSON.parse(local), fromLocalStorage: true };
  } catch {}
  try {
    const res = await fetch(`./config.json?t=${Date.now()}`);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export function initChain(config) {
  CONTRACT = config;
  const isLocalChain = config.chainId === 31337;
  // On a local Hardhat chain, use port 8545 on whatever host served the page so phones on the
  // same Wi-Fi work too. On Sepolia use the configured public RPC.
  RPC_URL = import.meta.env.VITE_RPC_URL || config.rpcUrl || (isLocalChain ? `http://${window.location.hostname}:8545` : "");
  if (isLocalChain && config.rpcUrl?.includes("127.0.0.1")) RPC_URL = `http://${window.location.hostname}:8545`;
  readProvider = new ethers.JsonRpcProvider(RPC_URL, config.chainId, { staticNetwork: true, cacheTimeout: -1 });
  readProvider.pollingInterval = isLocalChain ? 500 : 3000;
  readContract = new ethers.Contract(config.address, ABI, readProvider);
  FROM_BLOCK = config.deployBlock || 0;
}

export function demoRoles() {
  return Object.keys(CONTRACT?.demoWallets || {});
}

/** Judge mode: sign with a built-in testnet wallet, no MetaMask needed. */
export function demoWallet(role) {
  const pk = CONTRACT.demoWallets[role];
  const signer = new ethers.Wallet(pk, readProvider);
  return { signer, address: signer.address, contract: new ethers.Contract(CONTRACT.address, ABI, signer), demo: role };
}

export function explorerTx(hash) {
  return CONTRACT?.explorer ? `${CONTRACT.explorer}/tx/${hash}` : null;
}

export const ROLE_NAMES = {
  [ethers.id("MANUFACTURER_ROLE")]: "Manufacturer",
  [ethers.id("DISTRIBUTOR_ROLE")]: "Distributor",
  [ethers.id("PHARMACY_ROLE")]: "Pharmacy",
  [ethers.id("REGULATOR_ROLE")]: "Regulator",
};
export const ROLE_IDS = {
  Manufacturer: ethers.id("MANUFACTURER_ROLE"),
  Distributor: ethers.id("DISTRIBUTOR_ROLE"),
  Pharmacy: ethers.id("PHARMACY_ROLE"),
  Regulator: ethers.id("REGULATOR_ROLE"),
};

export const STATUS = ["None", "Active", "Quarantined", "Recalled"];

export async function connectWallet() {
  if (!window.ethereum) throw new Error("MetaMask not found. Install it to use the dashboards.");
  const provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  const info = CONTRACT;
  const hexId = "0x" + info.chainId.toString(16);
  const net = await provider.getNetwork();
  if (Number(net.chainId) !== info.chainId) {
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
    } catch (e) {
      if (e.code === 4902) {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [{ chainId: hexId, chainName: info.chainId === 31337 ? "Hardhat Local" : "Sepolia", rpcUrls: [RPC_URL], nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 } }],
        });
      } else throw e;
    }
  }
  const p2 = new ethers.BrowserProvider(window.ethereum);
  const signer = await p2.getSigner();
  return { signer, address: await signer.getAddress(), contract: new ethers.Contract(info.address, ABI, signer) };
}

const ERRORS = {
  BatchExists: "A batch with this ID already exists.",
  UnknownBatch: "This batch is not registered on the blockchain.",
  InvalidDates: "Check the dates: expiry must be in the future and after manufacture, with at least 1 unit.",
  NotCustodian: "Only the current custodian can do this.",
  NotPendingCustodian: "This transfer is not addressed to your account.",
  InvalidRecipient: "Not allowed: custody must go Manufacturer → Distributor(s) → Pharmacy.",
  TransferPending: "A transfer is already pending for this batch.",
  NoPendingTransfer: "There is no pending transfer.",
  BatchNotActive: "Batch is quarantined or recalled, so it is frozen.",
  BatchExpired: "Batch is past its expiry date. It cannot be moved or sold.",
  UnitOutOfRange: "This unit number does not exist in the batch.",
  AlreadySold: "This seal was already used. The pack is a clone.",
  InvalidSeal: "Seal does not match the manufacturer's commitment. Counterfeit.",
  AlreadyFlagged: "You already reported this batch.",
  RoleNotAllowed: "Unknown role.",
  AccessControlUnauthorizedAccount: "Your account does not have the role for this action.",
};

export function friendlyError(e) {
  let name = e?.revert?.name;
  if (!name && e?.data) {
    try {
      name = new ethers.Interface(ABI).parseError(e.data)?.name;
    } catch {}
  }
  if (name && ERRORS[name]) return ERRORS[name];
  if (e?.code === "ACTION_REJECTED") return "Transaction rejected in wallet.";
  return e?.shortMessage || e?.reason || e?.message || String(e);
}

export function shortAddr(a) {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "";
}

export function fmtDate(ts, withTime = false) {
  if (!ts) return "—";
  const d = new Date(Number(ts) * 1000);
  return withTime
    ? d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : d.toLocaleDateString(undefined, { dateStyle: "medium" });
}

const actorCache = new Map();
export async function actorInfo(addr) {
  if (!addr || addr === ethers.ZeroAddress) return null;
  if (!actorCache.has(addr)) {
    const a = await readContract.actors(addr);
    actorCache.set(addr, { address: addr, name: a.name || shortAddr(addr), region: a.region, role: ROLE_NAMES[a.role] || "Unregistered" });
  }
  return actorCache.get(addr);
}

export async function listActors() {
  const logs = await readContract.queryFilter(readContract.filters.ActorRegistered(), FROM_BLOCK);
  const seen = new Map();
  for (const l of logs) seen.set(l.args.account, { address: l.args.account, role: ROLE_NAMES[l.args.role], name: l.args.name, region: l.args.region });
  return [...seen.values()];
}

export async function listBatches() {
  const n = Number(await readContract.batchCount());
  const ids = await Promise.all([...Array(n).keys()].map((i) => readContract.batchIds(i)));
  return Promise.all(ids.map((id) => readContract.getBatch(id)));
}
