import React, { useEffect, useState } from "react";
import Verify from "./pages/Verify.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Labels from "./pages/Labels.jsx";
import Setup from "./pages/Setup.jsx";
import { connectWallet, demoWallet, demoRoles, friendlyError, shortAddr, actorInfo, CONTRACT, LOCAL_CONFIG_KEY } from "./lib/chain.js";

function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash || "#/verify");
  useEffect(() => {
    const on = () => setHash(window.location.hash || "#/verify");
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const [path, query = ""] = hash.slice(1).split("?");
  return { path, params: new URLSearchParams(query) };
}

export default function App({ configured }) {
  const { path, params } = useHashRoute();
  const [wallet, setWallet] = useState(null);
  const [me, setMe] = useState(null);
  const [err, setErr] = useState("");

  async function connect(choice = "metamask") {
    setErr("");
    try {
      const w = typeof choice !== "string" || choice === "metamask" ? await connectWallet() : demoWallet(choice);
      setWallet(w);
      setMe(await actorInfo(w.address));
    } catch (e) {
      setErr(friendlyError(e));
    }
  }

  useEffect(() => {
    if (!window.ethereum) return;
    const reset = () => {
      setWallet(null);
      setMe(null);
    };
    window.ethereum.on?.("accountsChanged", reset);
    window.ethereum.on?.("chainChanged", reset);
    return () => {
      window.ethereum.removeListener?.("accountsChanged", reset);
      window.ethereum.removeListener?.("chainChanged", reset);
    };
  }, []);

  const isLabels = path.startsWith("/labels");

  return (
    <div className={isLabels ? "app labels-mode" : "app"}>
      <header className="topbar no-print">
        <a href="#/verify" className="brand">
          <span className="logo">✚</span> PillGrim
        </a>
        <nav>
          <a href="#/verify" className={path === "/verify" ? "active" : ""}>Verify a pack</a>
          <a href="#/dashboard" className={path === "/dashboard" ? "active" : ""}>Supply chain</a>
        </nav>
        <div className="wallet">
          {wallet && (
            <span className="pill">
              {wallet.demo && <span className="tag warn">Demo</span>} {me?.role !== "Unregistered" && <b>{me?.role}</b>} {me?.name !== shortAddr(wallet.address) ? me?.name : ""} · {shortAddr(wallet.address)}
            </span>
          )}
          {configured && (
            <select
              className="who"
              aria-label="Sign in as"
              value={wallet ? wallet.demo || "metamask" : ""}
              onChange={(e) => (e.target.value ? connect(e.target.value) : (setWallet(null), setMe(null)))}
            >
              <option value="">{wallet ? "Sign out" : "Sign in as…"}</option>
              {demoRoles().map((r) => (
                <option key={r} value={r}>Demo {r} (no wallet needed)</option>
              ))}
              <option value="metamask">My MetaMask wallet</option>
            </select>
          )}
        </div>
      </header>
      {err && <div className="banner error no-print">{err}</div>}
      <main>
        {path === "/setup" ? (
          <Setup />
        ) : !configured ? (
          <div className="card center">
            <h2>PillGrim is not set up on a blockchain yet</h2>
            <p>The owner runs a one-time setup that deploys the contract and creates demo batches.</p>
            <a href="#/setup"><button>Open setup</button></a>
          </div>
        ) : path === "/dashboard" ? (
          <Dashboard wallet={wallet} me={me} connect={connect} />
        ) : isLabels ? (
          <Labels batchId={path.split("/")[2]} />
        ) : (
          <Verify params={params} wallet={wallet} connect={connect} />
        )}
      </main>
      <footer className="no-print">
        {configured ? (
          <>
            Contract{" "}
            {CONTRACT.explorer ? (
              <a href={`${CONTRACT.explorer}/address/${CONTRACT.address}`} target="_blank" rel="noreferrer">{shortAddr(CONTRACT.address)}</a>
            ) : (
              shortAddr(CONTRACT.address)
            )}{" "}
            on {CONTRACT.network} · One-time seals committed by Merkle root
            {CONTRACT.fromLocalStorage && (
              <>
                {" "}· using this browser's setup config{" "}
                <button className="link" onClick={() => { localStorage.removeItem(LOCAL_CONFIG_KEY); location.reload(); }}>clear</button>
              </>
            )}
          </>
        ) : (
          "Not configured"
        )}
      </footer>
    </div>
  );
}
