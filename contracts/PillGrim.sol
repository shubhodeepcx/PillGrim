// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/**
 * @title PillGrim
 * @notice Anti-counterfeit drug tracking with a "Commit-Reveal Seal".
 *
 *  - Every unit pack carries a PUBLIC QR (batchId + unitId) and a HIDDEN one-time
 *    secret under a scratch-off panel.
 *  - The manufacturer commits ONE Merkle root per batch. Each leaf is
 *    keccak256(bytes.concat(keccak256(abi.encode(batchId, unitId, keccak256(secret)))))
 *    (OpenZeppelin StandardMerkleTree format). Secrets never touch the chain until sale.
 *  - Custody moves with a two-signature handshake (sender initiates, receiver accepts)
 *    in a fixed order: Manufacturer -> Distributor(s) -> Pharmacy.
 *  - At sale the custodian pharmacy reveals the secret; the contract checks the proof and
 *    burns the unit forever. A cloned pack can never be sold twice and its public QR
 *    already shows "SOLD".
 *  - Expiry is fixed at registration and enforced on every transfer and sale.
 *  - Anyone can flag a batch; flags from QUARANTINE_THRESHOLD distinct addresses
 *    auto-quarantine it. The regulator can clear, quarantine or recall (kill switch).
 */
contract PillGrim is AccessControl {
    bytes32 public constant MANUFACTURER_ROLE = keccak256("MANUFACTURER_ROLE");
    bytes32 public constant DISTRIBUTOR_ROLE = keccak256("DISTRIBUTOR_ROLE");
    bytes32 public constant PHARMACY_ROLE = keccak256("PHARMACY_ROLE");
    bytes32 public constant REGULATOR_ROLE = keccak256("REGULATOR_ROLE");

    uint256 public constant QUARANTINE_THRESHOLD = 3;

    enum Status {
        None,
        Active,
        Suspicious,
        Recalled
    }

    struct Batch {
        uint256 id;
        string drugName;
        uint64 mfgDate;
        uint64 expiryDate;
        bytes32 merkleRoot;
        uint32 unitCount;
        string ipfsCid; // certificate of analysis / lab report
        address manufacturer;
        address custodian;
        address pendingCustodian;
        Status status;
        uint32 soldCount;
        uint32 flagCount;
        uint32 flagsAtLastClear;
    }

    struct Hop {
        address from;
        address to;
        uint64 initiatedAt;
        uint64 acceptedAt;
    }

    struct Sale {
        address pharmacy;
        uint64 time;
    }

    struct Actor {
        string name;
        string region;
        bytes32 role;
    }

    mapping(uint256 => Batch) private _batches;
    mapping(uint256 => Hop[]) private _history;
    mapping(uint256 => uint64) private _pendingSince;
    mapping(uint256 => mapping(uint256 => Sale)) private _sales;
    mapping(uint256 => mapping(address => bool)) public hasFlagged;
    mapping(address => Actor) public actors;
    uint256[] public batchIds;

    event ActorRegistered(address indexed account, bytes32 indexed role, string name, string region);
    event BatchRegistered(uint256 indexed batchId, address indexed manufacturer, string drugName, uint64 expiryDate, uint32 unitCount, bytes32 merkleRoot);
    event TransferInitiated(uint256 indexed batchId, address indexed from, address indexed to);
    event TransferCancelled(uint256 indexed batchId, address indexed from, address indexed to);
    event TransferAccepted(uint256 indexed batchId, address indexed from, address indexed to);
    event UnitSold(uint256 indexed batchId, uint256 indexed unitId, address indexed pharmacy);
    event BatchFlagged(uint256 indexed batchId, address indexed reporter, string reason, string evidenceCid);
    event BatchQuarantined(uint256 indexed batchId, uint32 flagCount);
    event BatchCleared(uint256 indexed batchId, address indexed regulator);
    event BatchRecalled(uint256 indexed batchId, address indexed regulator, string reason);

    error BatchExists();
    error UnknownBatch();
    error InvalidDates();
    error NotCustodian();
    error NotPendingCustodian();
    error InvalidRecipient();
    error TransferPending();
    error NoPendingTransfer();
    error BatchNotActive();
    error BatchExpired();
    error UnitOutOfRange();
    error AlreadySold();
    error InvalidSeal();
    error AlreadyFlagged();
    error RoleNotAllowed();

    constructor(address regulator) {
        _grantRole(DEFAULT_ADMIN_ROLE, regulator);
        _grantRole(REGULATOR_ROLE, regulator);
        actors[regulator] = Actor("Drug Regulator", "", REGULATOR_ROLE);
    }

    // ------------------------------------------------------------------ actors

    /// @notice Regulator onboards a licensed supply-chain actor.
    function registerActor(address account, bytes32 role, string calldata name, string calldata region)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (role != MANUFACTURER_ROLE && role != DISTRIBUTOR_ROLE && role != PHARMACY_ROLE && role != REGULATOR_ROLE) {
            revert RoleNotAllowed();
        }
        _grantRole(role, account);
        actors[account] = Actor(name, region, role);
        emit ActorRegistered(account, role, name, region);
    }

    // ----------------------------------------------------------------- batches

    function registerBatch(
        uint256 batchId,
        string calldata drugName,
        uint64 mfgDate,
        uint64 expiryDate,
        bytes32 merkleRoot,
        uint32 unitCount,
        string calldata ipfsCid
    ) external onlyRole(MANUFACTURER_ROLE) {
        if (_batches[batchId].status != Status.None) revert BatchExists();
        if (expiryDate <= mfgDate || expiryDate <= block.timestamp || unitCount == 0 || merkleRoot == bytes32(0)) {
            revert InvalidDates();
        }
        Batch storage b = _batches[batchId];
        b.id = batchId;
        b.drugName = drugName;
        b.mfgDate = mfgDate;
        b.expiryDate = expiryDate; // immutable from here on
        b.merkleRoot = merkleRoot;
        b.unitCount = unitCount;
        b.ipfsCid = ipfsCid;
        b.manufacturer = msg.sender;
        b.custodian = msg.sender;
        b.status = Status.Active;
        batchIds.push(batchId);
        emit BatchRegistered(batchId, msg.sender, drugName, expiryDate, unitCount, merkleRoot);
    }

    // ----------------------------------------------------------------- custody

    /// @notice Step 1 of the two-signature handshake: the current custodian proposes a recipient.
    function transferOwnership(uint256 batchId, address to) external {
        Batch storage b = _activeBatch(batchId);
        if (b.custodian != msg.sender) revert NotCustodian();
        if (b.pendingCustodian != address(0)) revert TransferPending();
        if (!_validNextHop(msg.sender, to)) revert InvalidRecipient();
        b.pendingCustodian = to;
        _pendingSince[batchId] = uint64(block.timestamp);
        emit TransferInitiated(batchId, msg.sender, to);
    }

    function cancelTransfer(uint256 batchId) external {
        Batch storage b = _batches[batchId];
        if (b.status == Status.None) revert UnknownBatch();
        if (b.custodian != msg.sender) revert NotCustodian();
        address to = b.pendingCustodian;
        if (to == address(0)) revert NoPendingTransfer();
        b.pendingCustodian = address(0);
        emit TransferCancelled(batchId, msg.sender, to);
    }

    /// @notice Step 2: the recipient confirms physical receipt. Only now does custody move.
    function acceptTransfer(uint256 batchId) external {
        Batch storage b = _activeBatch(batchId);
        if (b.pendingCustodian != msg.sender) revert NotPendingCustodian();
        address from = b.custodian;
        _history[batchId].push(Hop(from, msg.sender, _pendingSince[batchId], uint64(block.timestamp)));
        b.custodian = msg.sender;
        b.pendingCustodian = address(0);
        emit TransferAccepted(batchId, from, msg.sender);
    }

    // -------------------------------------------------------------------- sale

    /// @notice Verify-and-consume. The custodian pharmacy reveals the hidden secret at sale.
    function markSold(uint256 batchId, uint256 unitId, bytes32 secret, bytes32[] calldata proof) external {
        Batch storage b = _activeBatch(batchId);
        if (b.custodian != msg.sender || !hasRole(PHARMACY_ROLE, msg.sender)) revert NotCustodian();
        if (unitId >= b.unitCount) revert UnitOutOfRange();
        if (_sales[batchId][unitId].time != 0) revert AlreadySold();
        if (!MerkleProof.verifyCalldata(proof, b.merkleRoot, _leaf(batchId, unitId, secret))) revert InvalidSeal();
        _sales[batchId][unitId] = Sale(msg.sender, uint64(block.timestamp));
        b.soldCount += 1;
        emit UnitSold(batchId, unitId, msg.sender);
    }

    // --------------------------------------------------------- flags & recall

    /// @notice Anyone (patients included) can flag a batch, once per address.
    function flagSuspicious(uint256 batchId, string calldata reason, string calldata evidenceCid) external {
        Batch storage b = _batches[batchId];
        if (b.status == Status.None) revert UnknownBatch();
        if (hasFlagged[batchId][msg.sender]) revert AlreadyFlagged();
        hasFlagged[batchId][msg.sender] = true;
        b.flagCount += 1;
        emit BatchFlagged(batchId, msg.sender, reason, evidenceCid);
        if (
            b.status == Status.Active
                && (hasRole(REGULATOR_ROLE, msg.sender) || b.flagCount - b.flagsAtLastClear >= QUARANTINE_THRESHOLD)
        ) {
            b.status = Status.Suspicious;
            emit BatchQuarantined(batchId, b.flagCount);
        }
    }

    function clearBatch(uint256 batchId) external onlyRole(REGULATOR_ROLE) {
        Batch storage b = _batches[batchId];
        if (b.status != Status.Suspicious) revert BatchNotActive();
        b.status = Status.Active;
        b.flagsAtLastClear = b.flagCount;
        emit BatchCleared(batchId, msg.sender);
    }

    /// @notice Kill switch: every unit of the batch scans red from this block on.
    function recallBatch(uint256 batchId, string calldata reason) external onlyRole(REGULATOR_ROLE) {
        Batch storage b = _batches[batchId];
        if (b.status == Status.None) revert UnknownBatch();
        b.status = Status.Recalled;
        b.pendingCustodian = address(0);
        emit BatchRecalled(batchId, msg.sender, reason);
    }

    // ------------------------------------------------------------------- views

    function getBatch(uint256 batchId) external view returns (Batch memory) {
        return _batches[batchId];
    }

    function getHistory(uint256 batchId) external view returns (Hop[] memory) {
        return _history[batchId];
    }

    function getUnit(uint256 batchId, uint256 unitId) external view returns (bool sold, address pharmacy, uint64 time) {
        Sale memory s = _sales[batchId][unitId];
        return (s.time != 0, s.pharmacy, s.time);
    }

    function batchCount() external view returns (uint256) {
        return batchIds.length;
    }

    /// @notice Free, read-only seal check used by the verify page (nothing is consumed).
    function verifySeal(uint256 batchId, uint256 unitId, bytes32 secret, bytes32[] calldata proof)
        external
        view
        returns (bool)
    {
        Batch storage b = _batches[batchId];
        if (b.status == Status.None || unitId >= b.unitCount) return false;
        return MerkleProof.verifyCalldata(proof, b.merkleRoot, _leaf(batchId, unitId, secret));
    }

    function isExpired(uint256 batchId) public view returns (bool) {
        return block.timestamp > _batches[batchId].expiryDate;
    }

    // ---------------------------------------------------------------- internal

    function _leaf(uint256 batchId, uint256 unitId, bytes32 secret) internal pure returns (bytes32) {
        bytes32 secretHash = keccak256(abi.encodePacked(secret));
        return keccak256(bytes.concat(keccak256(abi.encode(batchId, unitId, secretHash))));
    }

    function _activeBatch(uint256 batchId) internal view returns (Batch storage b) {
        b = _batches[batchId];
        if (b.status == Status.None) revert UnknownBatch();
        if (b.status != Status.Active) revert BatchNotActive();
        if (block.timestamp > b.expiryDate) revert BatchExpired();
    }

    function _validNextHop(address from, address to) internal view returns (bool) {
        if (to == from || to == address(0)) return false;
        if (hasRole(MANUFACTURER_ROLE, from)) return hasRole(DISTRIBUTOR_ROLE, to);
        if (hasRole(DISTRIBUTOR_ROLE, from)) return hasRole(DISTRIBUTOR_ROLE, to) || hasRole(PHARMACY_ROLE, to);
        return false; // pharmacies are the last hop
    }
}
