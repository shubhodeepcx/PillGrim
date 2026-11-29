// Copies the compiled ABI + bytecode into the frontend (used by the in-browser Setup page).
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  await hre.run("compile");
  const a = await hre.artifacts.readArtifact("PillGrim");
  const out = path.join(__dirname, "..", "frontend", "src", "contracts", "PillGrim.artifact.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ contractName: a.contractName, abi: a.abi, bytecode: a.bytecode }, null, 2));
  console.log("Wrote frontend/src/contracts/PillGrim.artifact.json");
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
