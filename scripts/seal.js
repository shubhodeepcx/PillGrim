// Helpers to create a batch of one-time seals (shared by tests and scripts).
const { StandardMerkleTree } = require("@openzeppelin/merkle-tree");
const { ethers } = require("ethers");

const LEAF_TYPES = ["uint256", "uint256", "bytes32"];

/** Generate `count` random unit secrets and the batch Merkle tree. */
function createSealBatch(batchId, count) {
  const units = [];
  for (let unitId = 0; unitId < count; unitId++) {
    const secret = ethers.hexlify(ethers.randomBytes(32));
    units.push({ unitId, secret, secretHash: ethers.keccak256(secret) });
  }
  const tree = StandardMerkleTree.of(
    units.map((u) => [batchId.toString(), u.unitId.toString(), u.secretHash]),
    LEAF_TYPES
  );
  for (const [i, v] of tree.entries()) units[Number(v[1])].proof = tree.getProof(i);
  return { batchId, root: tree.root, tree, units };
}

module.exports = { createSealBatch, LEAF_TYPES };
