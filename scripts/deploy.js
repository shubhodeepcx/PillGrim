// Deploys PillGrim and writes the address + ABI for the frontend.
// Local network: also onboards demo actors using Hardhat's default accounts.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const { ethers, network } = hre;
  const signers = await ethers.getSigners();
  const regulator = signers[0];
  console.log(`Deploying to ${network.name} as regulator ${regulator.address}`);

  const dp = await ethers.deployContract("PillGrim", [regulator.address]);
  await dp.waitForDeployment();
  const address = await dp.getAddress();
  const deployBlock = (await dp.deploymentTransaction().wait()).blockNumber;
  console.log(`PillGrim deployed at ${address} (block ${deployBlock})`);

  const isLocal = network.name === "localhost" || network.name === "hardhat";
  if (isLocal) {
    const [, manufacturer, distributor, pharmacy, pharmacy2] = signers;
    const roles = {
      M: await dp.MANUFACTURER_ROLE(),
      D: await dp.DISTRIBUTOR_ROLE(),
      P: await dp.PHARMACY_ROLE(),
    };
    await (await dp.registerActor(manufacturer.address, roles.M, "Acme Pharma Ltd", "Baddi, HP")).wait();
    await (await dp.registerActor(distributor.address, roles.D, "MedLogistics Distributors", "Kolkata, WB")).wait();
    await (await dp.registerActor(pharmacy.address, roles.P, "City Pharmacy", "Kolkata, WB")).wait();
    await (await dp.registerActor(pharmacy2.address, roles.P, "Lake Road Chemists", "Kolkata, WB")).wait();
    console.log("Demo actors onboarded:");
    console.log(`  Regulator     #0 ${regulator.address}`);
    console.log(`  Manufacturer  #1 ${manufacturer.address}`);
    console.log(`  Distributor   #2 ${distributor.address}`);
    console.log(`  Pharmacy      #3 ${pharmacy.address}`);
    console.log(`  Pharmacy 2    #4 ${pharmacy2.address}`);
  }

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const config = { network: network.name, chainId, address, deployBlock, rpcUrl: isLocal ? "http://127.0.0.1:8545" : process.env.SEPOLIA_RPC_URL, explorer: chainId === 11155111 ? "https://sepolia.etherscan.io" : "" };
  if (isLocal) {
    // Judge mode on the local chain uses Hardhat's well-known test accounts (never use these on a real network).
    const keys = [
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
      "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
      "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
    ];
    config.demoWallets = { Regulator: keys[0], Manufacturer: keys[1], Distributor: keys[2], Pharmacy: keys[3] };
  }
  const file = path.join(__dirname, "..", "frontend", "public", chainId === 11155111 ? "config.sepolia.json" : "config.json");
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  console.log(`Wrote ${path.relative(path.join(__dirname, ".."), file)}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
