// Creates demo batches on the local chain and saves their seal sheets for label printing.
//   Batch 1001: genuine Paracetamol, moved Manufacturer -> Distributor -> City Pharmacy.
//   Batch 1002: Amoxicillin with a very short shelf life (expires 2 minutes after seeding),
//               used to demo "expired / relabelled expiry date".
//   Batch 1003: Cough syrup still sitting with the distributor (diversion demo).
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { createSealBatch } = require("./seal");

const DAY = 86400;

async function main() {
  const { ethers } = hre;
  const configPath = path.join(__dirname, "..", "frontend", "public", "config.json");
  const info = JSON.parse(fs.readFileSync(configPath, "utf8"));
  info.demoSheets = {};
  const [, manufacturer, distributor, pharmacy] = await ethers.getSigners();
  const dp = await ethers.getContractAt("PillGrim", info.address);
  const now = Math.floor(Date.now() / 1000);
  const outDir = path.join(__dirname, "..", "frontend", "public", "demo");
  fs.mkdirSync(outDir, { recursive: true });

  const batches = [
    { id: 1001, drug: "Paracetamol 500mg (10 tablets)", mfg: now - 30 * DAY, exp: now + 2 * 365 * DAY, units: 12, to: "pharmacy" },
    { id: 1002, drug: "Amoxicillin 250mg (10 capsules)", mfg: now - 700 * DAY, exp: now + 120, units: 6, to: "pharmacy" },
    { id: 1003, drug: "Dextromethorphan Cough Syrup 100ml", mfg: now - 10 * DAY, exp: now + 365 * DAY, units: 6, to: "distributor" },
  ];

  for (const b of batches) {
    const seals = createSealBatch(BigInt(b.id), b.units);
    await (await dp.connect(manufacturer).registerBatch(b.id, b.drug, b.mfg, b.exp, seals.root, b.units, "ipfs://bafy-demo-coa-" + b.id)).wait();
    await (await dp.connect(manufacturer).transferOwnership(b.id, distributor.address)).wait();
    await (await dp.connect(distributor).acceptTransfer(b.id)).wait();
    if (b.to === "pharmacy") {
      await (await dp.connect(distributor).transferOwnership(b.id, pharmacy.address)).wait();
      await (await dp.connect(pharmacy).acceptTransfer(b.id)).wait();
    }
    const sheet = {
      batchId: b.id,
      drugName: b.drug,
      mfgDate: b.mfg,
      expiryDate: b.exp,
      root: seals.root,
      units: seals.units.map(({ unitId, secret, proof }) => ({ unitId, secret, proof })),
    };
    fs.writeFileSync(path.join(outDir, `batch-${b.id}.json`), JSON.stringify(sheet, null, 2));
    info.demoSheets[b.id] = sheet;
    console.log(`Batch ${b.id} (${b.drug}) registered with ${b.units} sealed units -> ${b.to}`);
  }
  fs.writeFileSync(configPath, JSON.stringify(info, null, 2));
  console.log("Seal sheets written to frontend/public/demo/. Open #/labels/1001 in the app to print labels.");
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
