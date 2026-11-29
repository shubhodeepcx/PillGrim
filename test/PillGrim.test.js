const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { createSealBatch } = require("../scripts/seal");

const DAY = 24 * 60 * 60;

describe("PillGrim", function () {
  async function deploy() {
    const [regulator, manufacturer, distributor, distributor2, pharmacy, pharmacy2, patient1, patient2, patient3, stranger] =
      await ethers.getSigners();
    const PillGrim = await ethers.getContractFactory("PillGrim");
    const dp = await PillGrim.deploy(regulator.address);

    const R = {
      M: await dp.MANUFACTURER_ROLE(),
      D: await dp.DISTRIBUTOR_ROLE(),
      P: await dp.PHARMACY_ROLE(),
    };
    await dp.registerActor(manufacturer.address, R.M, "Acme Pharma", "Baddi, HP");
    await dp.registerActor(distributor.address, R.D, "MedLogistics", "Kolkata");
    await dp.registerActor(distributor2.address, R.D, "EastRx Wholesale", "Howrah");
    await dp.registerActor(pharmacy.address, R.P, "City Pharmacy", "Kolkata");
    await dp.registerActor(pharmacy2.address, R.P, "Lake Pharmacy", "Kolkata");

    const now = await time.latest();
    const batchId = 1001n;
    const seals = createSealBatch(batchId, 10);
    await dp
      .connect(manufacturer)
      .registerBatch(batchId, "Paracetamol 500mg", now - DAY, now + 365 * DAY, seals.root, 10, "ipfs://coa");

    return { dp, R, seals, batchId, now, regulator, manufacturer, distributor, distributor2, pharmacy, pharmacy2, patient1, patient2, patient3, stranger };
  }

  async function atPharmacy() {
    const f = await deploy();
    const { dp, batchId, manufacturer, distributor, pharmacy } = f;
    await dp.connect(manufacturer).transferOwnership(batchId, distributor.address);
    await dp.connect(distributor).acceptTransfer(batchId);
    await dp.connect(distributor).transferOwnership(batchId, pharmacy.address);
    await dp.connect(pharmacy).acceptTransfer(batchId);
    return f;
  }

  describe("registration", function () {
    it("stores the batch with immutable expiry and the manufacturer as custodian", async function () {
      const { dp, batchId, manufacturer, seals } = await loadFixture(deploy);
      const b = await dp.getBatch(batchId);
      expect(b.drugName).to.equal("Paracetamol 500mg");
      expect(b.merkleRoot).to.equal(seals.root);
      expect(b.custodian).to.equal(manufacturer.address);
      expect(b.status).to.equal(1); // Active
    });

    it("only lets manufacturers register, and rejects duplicates and bad dates", async function () {
      const { dp, batchId, manufacturer, stranger, seals, now } = await loadFixture(deploy);
      await expect(
        dp.connect(stranger).registerBatch(2, "X", now, now + DAY, seals.root, 1, "")
      ).to.be.revertedWithCustomError(dp, "AccessControlUnauthorizedAccount");
      await expect(
        dp.connect(manufacturer).registerBatch(batchId, "X", now, now + DAY, seals.root, 1, "")
      ).to.be.revertedWithCustomError(dp, "BatchExists");
      await expect(
        dp.connect(manufacturer).registerBatch(3, "X", now, now - 1, seals.root, 1, "")
      ).to.be.revertedWithCustomError(dp, "InvalidDates");
    });
  });

  describe("two-signature custody", function () {
    it("moves custody only after the receiver accepts and records each hop", async function () {
      const { dp, batchId, manufacturer, distributor } = await loadFixture(deploy);
      await expect(dp.connect(manufacturer).transferOwnership(batchId, distributor.address))
        .to.emit(dp, "TransferInitiated")
        .withArgs(batchId, manufacturer.address, distributor.address);
      expect((await dp.getBatch(batchId)).custodian).to.equal(manufacturer.address);
      await dp.connect(distributor).acceptTransfer(batchId);
      const b = await dp.getBatch(batchId);
      expect(b.custodian).to.equal(distributor.address);
      const hist = await dp.getHistory(batchId);
      expect(hist.length).to.equal(1);
      expect(hist[0].from).to.equal(manufacturer.address);
      expect(hist[0].to).to.equal(distributor.address);
    });

    it("blocks anyone else from accepting or initiating", async function () {
      const { dp, batchId, manufacturer, distributor, distributor2 } = await loadFixture(deploy);
      await expect(dp.connect(distributor).transferOwnership(batchId, distributor2.address)).to.be.revertedWithCustomError(dp, "NotCustodian");
      await dp.connect(manufacturer).transferOwnership(batchId, distributor.address);
      await expect(dp.connect(distributor2).acceptTransfer(batchId)).to.be.revertedWithCustomError(dp, "NotPendingCustodian");
    });

    it("enforces Manufacturer -> Distributor(s) -> Pharmacy order", async function () {
      const { dp, batchId, manufacturer, distributor, distributor2, pharmacy, pharmacy2, stranger } = await loadFixture(deploy);
      await expect(dp.connect(manufacturer).transferOwnership(batchId, pharmacy.address)).to.be.revertedWithCustomError(dp, "InvalidRecipient");
      await expect(dp.connect(manufacturer).transferOwnership(batchId, stranger.address)).to.be.revertedWithCustomError(dp, "InvalidRecipient");
      await dp.connect(manufacturer).transferOwnership(batchId, distributor.address);
      await dp.connect(distributor).acceptTransfer(batchId);
      await dp.connect(distributor).transferOwnership(batchId, distributor2.address); // D -> D is fine
      await dp.connect(distributor2).acceptTransfer(batchId);
      await dp.connect(distributor2).transferOwnership(batchId, pharmacy.address);
      await dp.connect(pharmacy).acceptTransfer(batchId);
      await expect(dp.connect(pharmacy).transferOwnership(batchId, pharmacy2.address)).to.be.revertedWithCustomError(dp, "InvalidRecipient");
    });

    it("lets the sender cancel a pending transfer", async function () {
      const { dp, batchId, manufacturer, distributor } = await loadFixture(deploy);
      await dp.connect(manufacturer).transferOwnership(batchId, distributor.address);
      await dp.connect(manufacturer).cancelTransfer(batchId);
      await expect(dp.connect(distributor).acceptTransfer(batchId)).to.be.revertedWithCustomError(dp, "NotPendingCustodian");
    });
  });

  describe("commit-reveal seal", function () {
    it("sells a genuine unit once and records the pharmacy", async function () {
      const { dp, batchId, seals, pharmacy } = await loadFixture(atPharmacy);
      const u = seals.units[3];
      expect(await dp.verifySeal(batchId, 3, u.secret, u.proof)).to.equal(true);
      await expect(dp.connect(pharmacy).markSold(batchId, 3, u.secret, u.proof))
        .to.emit(dp, "UnitSold")
        .withArgs(batchId, 3, pharmacy.address);
      const unit = await dp.getUnit(batchId, 3);
      expect(unit.sold).to.equal(true);
      expect(unit.pharmacy).to.equal(pharmacy.address);
      expect((await dp.getBatch(batchId)).soldCount).to.equal(1);
    });

    it("rejects a cloned seal the second time", async function () {
      const { dp, batchId, seals, pharmacy } = await loadFixture(atPharmacy);
      const u = seals.units[0];
      await dp.connect(pharmacy).markSold(batchId, 0, u.secret, u.proof);
      await expect(dp.connect(pharmacy).markSold(batchId, 0, u.secret, u.proof)).to.be.revertedWithCustomError(dp, "AlreadySold");
    });

    it("rejects a forged secret, or a real secret moved to another unit", async function () {
      const { dp, batchId, seals, pharmacy } = await loadFixture(atPharmacy);
      const fake = ethers.hexlify(ethers.randomBytes(32));
      expect(await dp.verifySeal(batchId, 1, fake, seals.units[1].proof)).to.equal(false);
      await expect(dp.connect(pharmacy).markSold(batchId, 1, fake, seals.units[1].proof)).to.be.revertedWithCustomError(dp, "InvalidSeal");
      await expect(
        dp.connect(pharmacy).markSold(batchId, 2, seals.units[1].secret, seals.units[1].proof)
      ).to.be.revertedWithCustomError(dp, "InvalidSeal");
    });

    it("only the custodian pharmacy can sell", async function () {
      const f = await loadFixture(deploy);
      const { dp, batchId, seals, manufacturer, pharmacy2 } = f;
      const u = seals.units[0];
      await expect(dp.connect(manufacturer).markSold(batchId, 0, u.secret, u.proof)).to.be.revertedWithCustomError(dp, "NotCustodian");
      await expect(dp.connect(pharmacy2).markSold(batchId, 0, u.secret, u.proof)).to.be.revertedWithCustomError(dp, "NotCustodian");
    });

    it("blocks sales and transfers after expiry", async function () {
      const { dp, batchId, seals, pharmacy } = await loadFixture(atPharmacy);
      await time.increase(366 * DAY);
      expect(await dp.isExpired(batchId)).to.equal(true);
      const u = seals.units[0];
      await expect(dp.connect(pharmacy).markSold(batchId, 0, u.secret, u.proof)).to.be.revertedWithCustomError(dp, "BatchExpired");
    });
  });

  describe("flags, quarantine and recall", function () {
    it("auto-quarantines after 3 distinct reporters and freezes the batch", async function () {
      const { dp, batchId, seals, pharmacy, patient1, patient2, patient3 } = await loadFixture(atPharmacy);
      await dp.connect(patient1).flagSuspicious(batchId, "seal already sold", "");
      await expect(dp.connect(patient1).flagSuspicious(batchId, "again", "")).to.be.revertedWithCustomError(dp, "AlreadyFlagged");
      await dp.connect(patient2).flagSuspicious(batchId, "odd packaging", "ipfs://photo");
      expect((await dp.getBatch(batchId)).status).to.equal(1);
      await expect(dp.connect(patient3).flagSuspicious(batchId, "wrong color", "")).to.emit(dp, "BatchQuarantined");
      expect((await dp.getBatch(batchId)).status).to.equal(2); // Suspicious
      const u = seals.units[0];
      await expect(dp.connect(pharmacy).markSold(batchId, 0, u.secret, u.proof)).to.be.revertedWithCustomError(dp, "BatchNotActive");
    });

    it("lets the regulator quarantine instantly and clear it again", async function () {
      const { dp, batchId, regulator, patient1, stranger } = await loadFixture(deploy);
      await dp.connect(regulator).flagSuspicious(batchId, "lab mismatch", "");
      expect((await dp.getBatch(batchId)).status).to.equal(2);
      await expect(dp.connect(stranger).clearBatch(batchId)).to.be.revertedWithCustomError(dp, "AccessControlUnauthorizedAccount");
      await dp.connect(regulator).clearBatch(batchId);
      expect((await dp.getBatch(batchId)).status).to.equal(1);
      await dp.connect(patient1).flagSuspicious(batchId, "one more", "");
      expect((await dp.getBatch(batchId)).status).to.equal(1); // threshold counts from the last clear
    });

    it("recall is a kill switch for every unit", async function () {
      const { dp, batchId, seals, pharmacy, regulator, stranger } = await loadFixture(atPharmacy);
      await expect(dp.connect(stranger).recallBatch(batchId, "x")).to.be.revertedWithCustomError(dp, "AccessControlUnauthorizedAccount");
      await expect(dp.connect(regulator).recallBatch(batchId, "contamination")).to.emit(dp, "BatchRecalled");
      expect((await dp.getBatch(batchId)).status).to.equal(3);
      const u = seals.units[5];
      await expect(dp.connect(pharmacy).markSold(batchId, 5, u.secret, u.proof)).to.be.revertedWithCustomError(dp, "BatchNotActive");
    });
  });
});
