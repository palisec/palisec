// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {PolicyEnforcedRegistry} from "../src/peaa/PolicyEnforcedRegistry.sol";
import {IPolicyEnforcedAccount} from "../src/peaa/IPolicyEnforcedAccount.sol";
import {PolicyDecisionReceipt as R} from "../src/peaa/PolicyDecisionReceipt.sol";
import {IERC20} from "../src/interfaces.sol";

/// @dev Department of Jazz Standard No. 1 (Control Epochs) read interface.
interface IControlEpoch {
    struct Control {
        address root;
        bytes32 fingerprint;
        uint8 depth;
        bool guarded;
    }

    function controlOf(address token, uint256 tokenId) external view returns (Control memory);
    function rootOf(address account) external view returns (address);
    function independent(address evaluator, address token, uint256 tokenId) external view returns (bool);
    function epochSource(address token) external view returns (bool);
}

interface IERC721 {
    function ownerOf(uint256 tokenId) external view returns (address);
    function transferFrom(address from, address to, uint256 tokenId) external;
    function setApprovalForAll(address operator, bool approved) external;
    function isApprovedForAll(address owner, address operator) external view returns (bool);
}

interface IERC6551Registry {
    function account(address implementation, bytes32 salt, uint256 chainId, address tokenContract, uint256 tokenId)
        external
        view
        returns (address);
}

interface IAccountV3 {
    function execute(address to, uint256 value, bytes calldata data, uint8 operation) external payable returns (bytes memory);
}

interface ISafe {
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
    function isOwner(address owner) external view returns (bool);
    function swapOwner(address prevOwner, address oldOwner, address newOwner) external;
    function enableModule(address module) external;
    function isModuleEnabled(address module) external view returns (bool);
    function getModulesPaginated(address start, uint256 pageSize) external view returns (address[] memory array, address next);
    function execTransactionFromModule(address to, uint256 value, bytes calldata data, uint8 operation) external returns (bool);
    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes calldata signatures
    ) external payable returns (bool);
}

/// @dev Minimal module to prove what standing Safe module authority can do outside threshold-2 signing.
contract StandingTestModule {
    function pullViaSafe(address safe, address token, address to, uint256 amount) external returns (bool) {
        return ISafe(safe).execTransactionFromModule(token, 0, abi.encodeCall(IERC20.transfer, (to, amount)), 0);
    }
}

/// @dev Minimal ERC-20 allowance helper (not in interfaces.sol).
interface IERC20Allowance {
    function allowance(address owner, address spender) external view returns (uint256);
}

/// Shared fork cases (1, 3, and 5) running Standard No. 1 (Control Epochs) and ERC-8511 / Palisec
/// against live Robinhood Chain mainnet state (4663).
///
/// Live contracts on mainnet:
/// - JazzCats Genesis: 0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2 (Cat #1)
/// - Cat #1 ERC-6551 account (AccountV3): 0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e
/// - Standard No. 1 resolver v1.2 A (AccountV3): 0x7b9F2Ef16eAEa276eE9f2884A22A1b33A470c959
/// - Standard No. 1 resolver v1.2 B (AccountV3 + IndenturedAccount): 0x72f131f6dBF783e8ff002D4a27Db15f6a9133f28
/// - ERC-8511 registry v3: 0x4d37D0aD95593b2C65A0c2A98D5676D51DF3FDAB
/// - Palisec demo Safes: 0x9aEC761B2F0FdA08C683e8388478C9A2F7C9170c (mandates), 0x42ed29379374567c3b540cC8f1C01E4FaE422522 (treasury)
///
/// FORK=1 forge test --match-contract SharedFork -vv  (runs every case against both resolver instances)
abstract contract SharedForkBase is Test {
    IERC721 constant GENESIS = IERC721(0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2);
    uint256 constant CAT = 1;
    IERC6551Registry constant REG6551 = IERC6551Registry(0x000000006551c19487814612e58FE06813775758);
    address constant ACCOUNT_V3 = 0x41C8f39463A868d3A88af00cd0fe7102F30E44eC;
    address constant TBA = 0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e;

    IControlEpoch RESOLVER;

    function _resolver() internal pure virtual returns (address);
    PolicyEnforcedRegistry constant REG8511 = PolicyEnforcedRegistry(0x4d37D0aD95593b2C65A0c2A98D5676D51DF3FDAB);

    address constant SAFE = 0x9aEC761B2F0FdA08C683e8388478C9A2F7C9170c;
    address constant TREASURY_SAFE = 0x42ed29379374567c3b540cC8f1C01E4FaE422522;
    address constant PAL_COSIGNER = 0x628FdA166280b9E2C5E5FBD89fDDDaCe626d8ec7;
    address constant SAFE_4337_MODULE = 0x75cf11467937ce3F2f357CE24ffc3DBF8fD5c226;
    address constant SENTINEL = address(0x1);
    bytes32 constant GUARD_SLOT = 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8;
    IERC20 constant USDG = IERC20(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    string constant POLICY_URI = "https://palisec.tech/api/v1/public/policies/demo";
    string constant SCHEMA_URI = "https://palisec.tech/schemas/palisec-policy.json";
    bytes32 constant H_V1 = keccak256("shared-fork-policy-v1");
    bytes32 constant H_V2 = keccak256("shared-fork-policy-v2");
    uint32 constant DELAY = 900;

    /// Robinhood Chain (L2) block the fork is pinned to.
    uint256 constant FORK_BLOCK = 126561700;

    bool skipFork;

    address seller;
    uint256 sellerPk;
    address buyer;
    uint256 buyerPk;
    address receiptSigner;
    uint256 receiptSignerPk;
    address policySigner = makeAddr("policySigner");
    address sellerPublisher = makeAddr("sellerPublisher");
    address buyerPublisher = makeAddr("buyerPublisher");
    address buyerCosigner = makeAddr("buyerCosigner");
    address buyerReceipt = makeAddr("buyerReceipt");

    function setUp() public {
        if (vm.envOr("FORK", uint256(0)) != 1) {
            skipFork = true;
            return;
        }
        // Pinned to one Robinhood Chain block. Robinhood Chain is an Arbitrum chain: inside the EVM, block.number is
        // the Ethereum (L1) block number, so the run is identified by this L2 block number and its hash
        // (0xb98dce65c892d71bf73ad788efeb6e7b32db609ee57fb641e5cb95ef15ffcd79, 2026-11-30 13:45:10 UTC), read from the RPC.
        vm.createSelectFork("mainnet", FORK_BLOCK);
        RESOLVER = IControlEpoch(_resolver());
        assertGt(address(RESOLVER).code.length, 0, "resolver v1.2 deployed");
        assertEq(block.chainid, 4663, "not Robinhood Chain mainnet");
        assertEq(REG6551.account(ACCOUNT_V3, bytes32(0), 4663, address(GENESIS), CAT), TBA, "Cat #1 TBA mismatch");
        assertTrue(RESOLVER.epochSource(address(GENESIS)), "Genesis must be a named epoch source");
        assertTrue(REG8511.supportsInterface(type(IPolicyEnforcedAccount).interfaceId), "Registry v3 ERC-165");

        (seller, sellerPk) = makeAddrAndKey("seller");
        (buyer, buyerPk) = makeAddrAndKey("buyer");
        (receiptSigner, receiptSignerPk) = makeAddrAndKey("receiptSigner");
    }

    function _transferCatTo(address to) internal {
        address holder = GENESIS.ownerOf(CAT);
        vm.prank(holder);
        GENESIS.transferFrom(holder, to, CAT);
    }

    function _checkRuleG(address grantor, bytes32 expectedFingerprint, bytes32 grantDigest, bytes memory sig)
        internal
        view
        returns (bool ok, string memory reason)
    {
        IControlEpoch.Control memory ctl = RESOLVER.controlOf(address(GENESIS), CAT);
        if (!ctl.guarded) return (false, "Unguarded");
        if (ctl.root != grantor) return (false, "NotCurrentHolder");
        if (ctl.fingerprint != expectedFingerprint) return (false, "ControlChanged");
        if (R.recover(grantDigest, sig) != grantor) return (false, "BadHolderSignature");
        return (true, "OK");
    }

    function _verify8511Use(address account, R.Decision memory d, bytes memory sig) internal view returns (bool ok, string memory reason) {
        IPolicyEnforcedAccount.Signers memory s = REG8511.policySigner(account);
        if (s.receiptSigner == address(0)) return (false, "NoReceiptSigner");
        bytes32 digest = R.digest(d, block.chainid, address(REG8511));
        if (R.recover(digest, sig) != s.receiptSigner) return (false, "BadReceiptSigner");
        IPolicyEnforcedAccount.PolicyCommitment memory pc = REG8511.policyOf(account);
        if (pc.policyHash != d.policyHash || pc.version != d.policyVersion) return (false, "PolicyMismatch");
        if (REG8511.isStopped(account)) return (false, "Stopped");
        return (true, "OK");
    }

    function _signDigest(uint256 pk, bytes32 d) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, d);
        return abi.encodePacked(r, s, v);
    }

    function _buildAllowDecision(address account, bytes32 policyHash, uint64 version, bytes32 id)
        internal
        view
        returns (R.Decision memory)
    {
        bytes32 ih = R.intentHash(block.chainid, account, address(USDG), 0, "", R.CALL);
        return R.Decision({
            account: account,
            intentHash: ih,
            decision: R.ALLOW,
            reasonCode: bytes32("NONE"),
            detailCode: bytes32("NONE"),
            policyHash: policyHash,
            policyVersion: version,
            issuedAt: uint64(block.timestamp),
            expiresAt: uint64(block.timestamp + 300),
            decisionId: id
        });
    }

    function _findRotatableOwner(address safe) internal view returns (address prevOwner, address oldOwner) {
        address[] memory owners = ISafe(safe).getOwners();
        assertEq(ISafe(safe).getThreshold(), 2, "Palisec Safe threshold is 2");
        assertEq(owners.length, 3, "Palisec Safe has 3 owners");
        assertTrue(ISafe(safe).isOwner(PAL_COSIGNER), "Palisec co-signer is a Safe owner");
        oldOwner = owners[0] == PAL_COSIGNER ? owners[1] : owners[0];
        prevOwner = owners[0] == oldOwner ? SENTINEL : (owners[1] == oldOwner ? owners[0] : owners[1]);
    }

    function _assertDetectRule(address safe) internal view {
        (address[] memory mods,) = ISafe(safe).getModulesPaginated(SENTINEL, 10);
        assertEq(mods.length, 1, "only Safe 4337 module is enabled");
        assertEq(mods[0], SAFE_4337_MODULE, "enabled module must be Safe4337Module");
        assertEq(address(uint160(uint256(vm.load(safe, GUARD_SLOT)))), address(0), "no fallback guard");
        assertEq(ISafe(safe).getThreshold(), 2, "threshold is 2");
        assertTrue(ISafe(safe).isOwner(PAL_COSIGNER), "Palisec co-signer is owner");
    }

    // ==================================================================================
    // Case 1: A JazzCat's ERC-6551 account is sold — limits stay, grants are refused.
    // ==================================================================================

    function test_fork_case1_catSold_limitsStay_grantsRefused() public {
        if (skipFork) return;

        _transferCatTo(seller);
        bytes32 fp0;
        {
            IControlEpoch.Control memory c0 = RESOLVER.controlOf(address(GENESIS), CAT);
            assertEq(c0.root, seller);
            assertTrue(c0.guarded);
            assertEq(c0.depth, 0);
            fp0 = c0.fingerprint;
        }

        vm.startPrank(seller);
        IAccountV3(TBA).execute(
            address(REG8511), 0, abi.encodeCall(REG8511.declare, (policySigner, sellerPublisher, receiptSigner, DELAY, 1)), 0
        );
        IAccountV3(TBA).execute(address(REG8511), 0, abi.encodeCall(REG8511.activate, (TBA, H_V1, 1, POLICY_URI, SCHEMA_URI)), 0);
        vm.stopPrank();

        bytes32 grantDigest = keccak256(abi.encode("grant", TBA, fp0, uint256(1)));
        bytes memory grantSig = _signDigest(sellerPk, grantDigest);
        {
            (bool gOk0,) = _checkRuleG(seller, fp0, grantDigest, grantSig);
            assertTrue(gOk0, "Rule-G grant valid before sale");
        }

        R.Decision memory d0 = _buildAllowDecision(TBA, H_V1, 1, keccak256("case1-op-1"));
        bytes memory rSig0 = _signDigest(receiptSignerPk, R.digest(d0, block.chainid, address(REG8511)));
        {
            (bool rOk0,) = _verify8511Use(TBA, d0, rSig0);
            assertTrue(rOk0, "ERC-8511 receipt valid before sale");
        }

        // Sale: seller -> buyer.
        vm.prank(seller);
        GENESIS.transferFrom(seller, buyer, CAT);

        bytes32 fp1;
        {
            IControlEpoch.Control memory c1 = RESOLVER.controlOf(address(GENESIS), CAT);
            assertEq(c1.root, buyer);
            assertTrue(c1.guarded);
            assertTrue(c1.fingerprint != fp0, "fingerprint must change at sale");
            fp1 = c1.fingerprint;
        }

        {
            (bool gOk1, string memory gReason1) = _checkRuleG(seller, fp0, grantDigest, grantSig);
            assertFalse(gOk1, "Rule-G grant refused after sale");
            assertEq(gReason1, "NotCurrentHolder");
        }

        // Round trip: seller buys back -> old grant stays dead (ControlChanged).
        vm.prank(buyer);
        GENESIS.transferFrom(buyer, seller, CAT);
        {
            (bool gOkRT, string memory gReasonRT) = _checkRuleG(seller, fp0, grantDigest, grantSig);
            assertFalse(gOkRT, "Rule-G grant stays dead after round trip");
            assertEq(gReasonRT, "ControlChanged");
        }

        vm.prank(seller);
        GENESIS.transferFrom(seller, buyer, CAT);
        bytes32 fp2 = RESOLVER.controlOf(address(GENESIS), CAT).fingerprint;
        assertTrue(fp2 != fp1 && fp2 != fp0);

        // Limits stay on ERC-8511 v3.
        assertEq(REG8511.policyOf(TBA).policyHash, H_V1, "limits survive sale");
        assertEq(REG8511.policyOf(TBA).version, 1, "version survives sale");
        assertEq(REG8511.policySigner(TBA).policySigner, policySigner, "policy signer unchanged");

        // On the registry itself an earlier publisher key can still queue a pending policy until it is rotated
        // (Palisec's own publisher refuses once control changed: schema 1.7 control binding). The buyer cancels
        // it through the TBA and rotates the signers.
        vm.prank(sellerPublisher);
        REG8511.setPending(TBA, H_V2, 2, uint64(block.timestamp) + DELAY, POLICY_URI, SCHEMA_URI);
        (bool hasPending,) = REG8511.pendingPolicyOf(TBA);
        assertTrue(hasPending, "gap observed: un-bound publisher queued pending change");

        vm.startPrank(buyer);
        IAccountV3(TBA).execute(address(REG8511), 0, abi.encodeCall(REG8511.cancelPending, (TBA, "sold")), 0);
        IAccountV3(TBA).execute(
            address(REG8511), 0, abi.encodeCall(REG8511.declare, (buyerCosigner, buyerPublisher, buyerReceipt, DELAY, 1)), 0
        );
        vm.stopPrank();
        vm.warp(block.timestamp + DELAY);

        vm.prank(sellerPublisher);
        vm.expectRevert(PolicyEnforcedRegistry.NotPublisher.selector);
        REG8511.setPending(TBA, H_V2, 2, uint64(block.timestamp) + DELAY, POLICY_URI, SCHEMA_URI);
        {
            (bool rOkAfter, string memory rReason) = _verify8511Use(TBA, d0, rSig0);
            assertFalse(rOkAfter);
            assertEq(rReason, "BadReceiptSigner");
        }

        bytes32 buyerGrant = keccak256(abi.encode("grant", TBA, fp2, uint256(2)));
        (bool gOkBuyer,) = _checkRuleG(buyer, fp2, buyerGrant, _signDigest(buyerPk, buyerGrant));
        assertTrue(gOkBuyer, "buyer's fresh grant under new fingerprint succeeds");

        console2.log("case 1 fork block (Robinhood Chain)", FORK_BLOCK);
        console2.logBytes32(fp0);
        console2.logBytes32(fp1);
    }

    // ==================================================================================
    // Case 3: A Safe root rotates its signers — control fingerprint changes, grants die,
    //         Palisec limits stay and rotated publisher/receipt signer lose authority.
    // ==================================================================================

    function test_fork_case3_safeRoot_rotatesSigners() public {
        if (skipFork) return;

        (address prevOwner, address oldAgentOwner) = _findRotatableOwner(SAFE);
        address newAgentOwner = makeAddr("newAgentOwner");
        address outsider = makeAddr("outsider");

        IPolicyEnforcedAccount.Signers memory s0 = REG8511.policySigner(SAFE);
        IPolicyEnforcedAccount.PolicyCommitment memory pc0 = REG8511.policyOf(SAFE);
        assertEq(s0.policySigner, PAL_COSIGNER, "Safe declared Palisec co-signer on v3");
        assertTrue(pc0.policyHash != bytes32(0), "Safe has an active live policy on v3");

        _transferCatTo(SAFE);
        bytes32 fp0;
        {
            IControlEpoch.Control memory c0 = RESOLVER.controlOf(address(GENESIS), CAT);
            assertEq(c0.root, SAFE);
            assertTrue(c0.guarded);
            fp0 = c0.fingerprint;
            assertFalse(RESOLVER.independent(PAL_COSIGNER, address(GENESIS), CAT), "co-signer is a Safe owner");
            assertFalse(RESOLVER.independent(oldAgentOwner, address(GENESIS), CAT), "old agent owner is not independent");
            assertTrue(RESOLVER.independent(outsider, address(GENESIS), CAT));
        }

        // Rotate the Safe's owner on the live Safe contract.
        vm.prank(SAFE);
        ISafe(SAFE).swapOwner(prevOwner, oldAgentOwner, newAgentOwner);
        assertFalse(ISafe(SAFE).isOwner(oldAgentOwner), "old owner removed");
        assertTrue(ISafe(SAFE).isOwner(newAgentOwner), "new owner added");
        assertTrue(ISafe(SAFE).isOwner(PAL_COSIGNER), "co-signer remains");
        assertEq(ISafe(SAFE).getThreshold(), 2, "threshold stays 2");

        bytes32 fp1;
        {
            IControlEpoch.Control memory c1 = RESOLVER.controlOf(address(GENESIS), CAT);
            assertEq(c1.root, SAFE, "root is still the same Safe");
            assertTrue(c1.guarded);
            assertTrue(c1.fingerprint != fp0, "Safe signer rotation changes control fingerprint");
            fp1 = c1.fingerprint;
            assertTrue(RESOLVER.independent(oldAgentOwner, address(GENESIS), CAT), "removed owner is independent");
            assertFalse(RESOLVER.independent(newAgentOwner, address(GENESIS), CAT), "new owner is a Safe controller");
        }

        {
            bytes32 staleGrant = keccak256(abi.encode("safe-grant", SAFE, fp0));
            (bool gOk,) = _checkRuleG(SAFE, fp0, staleGrant, "");
            assertFalse(gOk, "grant bound to pre-rotation fingerprint refused");
        }

        // Live policy commitment stays across the Safe rotation.
        assertEq(REG8511.policyOf(SAFE).policyHash, pc0.policyHash, "live policy hash stays");
        assertEq(REG8511.policyOf(SAFE).version, pc0.version, "live policy version stays");

        // Rotating the ERC-8511 publisher/receipt signer waits minDelay, then locks out the old publisher.
        vm.prank(SAFE);
        REG8511.declare(PAL_COSIGNER, buyerPublisher, buyerReceipt, s0.minDelay, s0.signerType);
        assertEq(REG8511.policySigner(SAFE).publisher, s0.publisher, "old publisher still active during delay");
        vm.warp(block.timestamp + s0.minDelay);
        assertEq(REG8511.policySigner(SAFE).publisher, buyerPublisher, "new publisher active after delay");

        vm.prank(s0.publisher);
        vm.expectRevert(PolicyEnforcedRegistry.NotPublisher.selector);
        REG8511.setPending(SAFE, H_V2, pc0.version + 1, uint64(block.timestamp) + s0.minDelay, POLICY_URI, SCHEMA_URI);

        console2.logBytes32(fp0);
        console2.logBytes32(fp1);
    }

    // ==================================================================================
    // Case 5: Standing authority left open at a sale (allowance, setApprovalForAll, module)
    // ==================================================================================

    function test_fork_case5_standingAuthorityAtSale() public {
        if (skipFork) return;

        address oldSpender = makeAddr("oldSpender");
        address oldOperator = makeAddr("oldOperator");
        address attacker = makeAddr("attacker");

        // --- Part A: Bare ERC-6551 TBA — standing ERC-20 allowance and ERC-721 setApprovalForAll ---
        _transferCatTo(seller);
        deal(address(USDG), TBA, 50e6);
        bytes32 fp0 = RESOLVER.controlOf(address(GENESIS), CAT).fingerprint;

        vm.startPrank(seller);
        IAccountV3(TBA).execute(address(USDG), 0, abi.encodeCall(IERC20.approve, (oldSpender, type(uint256).max)), 0);
        IAccountV3(TBA).execute(address(GENESIS), 0, abi.encodeCall(IERC721.setApprovalForAll, (oldOperator, true)), 0);
        vm.stopPrank();

        vm.prank(seller);
        GENESIS.transferFrom(seller, buyer, CAT);
        assertTrue(RESOLVER.controlOf(address(GENESIS), CAT).fingerprint != fp0, "fingerprint changed on sale");

        // Observed gap on bare TBA: standing allowance and operator approval survive the sale.
        assertEq(IERC20Allowance(address(USDG)).allowance(TBA, oldSpender), type(uint256).max);
        assertTrue(GENESIS.isApprovedForAll(TBA, oldOperator));
        vm.prank(oldSpender);
        assertTrue(USDG.transferFrom(TBA, attacker, 10e6));
        assertEq(USDG.balanceOf(attacker), 10e6, "bare TBA standing allowance drained after sale");

        // --- Part B: Palisec live Safes — detect check, threshold-2 block, module risk, stop hold ---
        _assertDetectRule(SAFE);
        _assertDetectRule(TREASURY_SAFE);

        // Single owner cannot execute approve, setApprovalForAll, or enableModule on threshold-2 Safe.
        bytes memory oneSig = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), uint8(27));
        vm.expectRevert();
        ISafe(SAFE).execTransaction(
            address(USDG), 0, abi.encodeCall(IERC20.approve, (oldSpender, type(uint256).max)), 0, 0, 0, 0, address(0), payable(0), oneSig
        );
        vm.expectRevert();
        ISafe(SAFE).execTransaction(
            address(GENESIS), 0, abi.encodeCall(IERC721.setApprovalForAll, (oldOperator, true)), 0, 0, 0, 0, address(0), payable(0), oneSig
        );

        // v1.2: enabling a Safe module is a control change. Grants bound to the old fingerprint are refused.
        deal(address(USDG), SAFE, 25e6);
        _transferCatTo(SAFE);
        IControlEpoch.Control memory cBefore = RESOLVER.controlOf(address(GENESIS), CAT);
        assertTrue(cBefore.guarded, "allowlisted Safe root is guarded under v1.2");
        bytes32 safeGrant = keccak256(abi.encode("safe-grant", SAFE, cBefore.fingerprint));
        StandingTestModule rogue = new StandingTestModule();
        vm.prank(SAFE);
        ISafe(SAFE).enableModule(address(rogue));
        IControlEpoch.Control memory cAfter = RESOLVER.controlOf(address(GENESIS), CAT);
        assertEq(cAfter.root, SAFE, "root is still the Safe");
        assertTrue(cAfter.fingerprint != cBefore.fingerprint, "module enable changes the control fingerprint");
        assertFalse(RESOLVER.independent(address(rogue), address(GENESIS), CAT), "enabled module is a controller");
        {
            (bool gOk, string memory gReason) = _checkRuleG(SAFE, cBefore.fingerprint, safeGrant, "");
            assertFalse(gOk, "grant from before the module is refused");
            assertEq(gReason, "ControlChanged");
        }
        (address[] memory modsAfter,) = ISafe(SAFE).getModulesPaginated(SENTINEL, 10);
        assertEq(modsAfter.length, 2, "detect check flags extra module");
        // On chain an enabled module can still move funds outside threshold-2 signing.
        assertTrue(rogue.pullViaSafe(SAFE, address(USDG), attacker, 5e6), "enabled module bypasses threshold-2");
        assertEq(USDG.balanceOf(attacker), 15e6);

        // ERC-8511 stop hold survives publisher rotation and blocks receipt verifiers.
        _assertStopHoldOnSafe();
    }

    // ==================================================================================
    // Case 4: An EIP-7702 holder is re-delegated: the root's code hash changes, so v1.2 reports a control change
    //         and grants bound to the earlier delegation are refused.
    // ==================================================================================

    function test_fork_case4_eip7702Holder_redelegated() public {
        if (skipFork) return;

        address implA = address(new StandingTestModule());
        address implB = address(new StandingTestModule());
        _transferCatTo(seller);
        // The holder's EOA delegates to implA (EIP-7702 designator 0xef0100 || implementation).
        vm.etch(seller, abi.encodePacked(hex"ef0100", implA));
        IControlEpoch.Control memory c0 = RESOLVER.controlOf(address(GENESIS), CAT);
        assertEq(c0.root, seller, "the delegated EOA is the root");
        assertTrue(c0.guarded, "a delegated EOA root stays guarded");
        bytes32 grantDigest = keccak256(abi.encode("grant-7702", TBA, c0.fingerprint));
        bytes memory grantSig = _signDigest(sellerPk, grantDigest);
        {
            (bool ok0,) = _checkRuleG(seller, c0.fingerprint, grantDigest, grantSig);
            assertTrue(ok0, "grant valid under the first delegation");
        }

        // Re-delegation to implB: same holder, same key, new code hash.
        vm.etch(seller, abi.encodePacked(hex"ef0100", implB));
        IControlEpoch.Control memory c1 = RESOLVER.controlOf(address(GENESIS), CAT);
        assertEq(c1.root, seller, "root unchanged");
        assertTrue(c1.fingerprint != c0.fingerprint, "re-delegation changes the control fingerprint");
        {
            (bool ok1, string memory why) = _checkRuleG(seller, c0.fingerprint, grantDigest, grantSig);
            assertFalse(ok1, "grant from the earlier delegation is refused");
            assertEq(why, "ControlChanged");
        }

        // Back to implA restores the configuration, and with it the fingerprint (Standard No. 1: restoring a
        // configuration restores its fingerprint), so revocation must come from the grant's own epoch, not Rule G alone.
        vm.etch(seller, abi.encodePacked(hex"ef0100", implA));
        assertEq(RESOLVER.controlOf(address(GENESIS), CAT).fingerprint, c0.fingerprint, "restored delegation, restored fingerprint");

        // Clearing the delegation (no code) is another control change.
        vm.etch(seller, "");
        assertTrue(RESOLVER.controlOf(address(GENESIS), CAT).fingerprint != c0.fingerprint, "removing the delegation changes control");
        console2.logBytes32(c0.fingerprint);
        console2.logBytes32(c1.fingerprint);
    }

    // ==================================================================================
    // Case 6: A module is enabled on a Safe root: v1.2 reports a control change and the old grants are refused.
    // ==================================================================================

    function test_fork_case6_moduleEnabled_grantsRefused() public {
        if (skipFork) return;

        _transferCatTo(SAFE);
        IControlEpoch.Control memory c0 = RESOLVER.controlOf(address(GENESIS), CAT);
        assertEq(c0.root, SAFE);
        assertTrue(c0.guarded, "allowlisted Safe root is guarded under v1.2");
        bytes32 grant = keccak256(abi.encode("safe-grant", SAFE, c0.fingerprint));
        StandingTestModule module = new StandingTestModule();
        assertTrue(RESOLVER.independent(address(module), address(GENESIS), CAT), "module is independent before it is enabled");
        vm.prank(SAFE);
        ISafe(SAFE).enableModule(address(module));
        IControlEpoch.Control memory c1 = RESOLVER.controlOf(address(GENESIS), CAT);
        assertEq(c1.root, SAFE, "root is still the Safe");
        assertTrue(c1.guarded, "still guarded: the module is part of the read configuration");
        assertTrue(c1.fingerprint != c0.fingerprint, "enabling a module changes the control fingerprint");
        assertFalse(RESOLVER.independent(address(module), address(GENESIS), CAT), "an enabled module is a controller");
        {
            (bool ok1, string memory why) = _checkRuleG(SAFE, c0.fingerprint, grant, "");
            assertFalse(ok1, "grant bound to the pre-module fingerprint is refused");
            assertEq(why, "ControlChanged");
        }
        // Palisec's matching decision (PS_CONTROL_001 on a bound policy) is the same comparison: bound fingerprint
        // c0 against the resolver's c1. The co-signer never signs the enableModule itself (PS_SAFE_001).
        console2.log("case 6 fork block (Robinhood Chain)", FORK_BLOCK);
        console2.logBytes32(c0.fingerprint);
        console2.logBytes32(c1.fingerprint);
    }

    function _assertStopHoldOnSafe() internal {
        IPolicyEnforcedAccount.Signers memory s0 = REG8511.policySigner(SAFE);
        IPolicyEnforcedAccount.PolicyCommitment memory pc0 = REG8511.policyOf(SAFE);
        vm.prank(SAFE);
        REG8511.setStopped(SAFE, true, "standing authority check");
        assertTrue(REG8511.isStopped(SAFE));
        assertTrue(REG8511.stopHeldByAccount(SAFE));

        vm.prank(s0.publisher);
        vm.expectRevert(PolicyEnforcedRegistry.StopHeldByAccount.selector);
        REG8511.setStopped(SAFE, false, "");

        vm.prank(SAFE);
        REG8511.declare(PAL_COSIGNER, buyerPublisher, receiptSigner, s0.minDelay, s0.signerType);
        vm.warp(block.timestamp + s0.minDelay);

        vm.prank(buyerPublisher);
        vm.expectRevert(PolicyEnforcedRegistry.StopHeldByAccount.selector);
        REG8511.setStopped(SAFE, false, "");

        R.Decision memory d = _buildAllowDecision(SAFE, pc0.policyHash, pc0.version, keccak256("case5-stopped"));
        bytes memory rSig = _signDigest(receiptSignerPk, R.digest(d, block.chainid, address(REG8511)));
        (bool rOk, string memory rReason) = _verify8511Use(SAFE, d, rSig);
        assertFalse(rOk, "verifier refuses receipt while stopped");
        assertEq(rReason, "Stopped");
    }
}

contract SharedForkV12ATest is SharedForkBase {
    function _resolver() internal pure override returns (address) {
        return 0x7b9F2Ef16eAEa276eE9f2884A22A1b33A470c959; // v1.2 A: AccountV3
    }
}

contract SharedForkV12BTest is SharedForkBase {
    function _resolver() internal pure override returns (address) {
        return 0x72f131f6dBF783e8ff002D4a27Db15f6a9133f28; // v1.2 B: AccountV3 + IndenturedAccount
    }
}
