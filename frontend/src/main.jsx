import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { loadConfig, initChain } from "./lib/chain.js";
import "./styles.css";

loadConfig().then((config) => {
  if (config) initChain(config);
  createRoot(document.getElementById("root")).render(<App configured={!!config} />);
});
