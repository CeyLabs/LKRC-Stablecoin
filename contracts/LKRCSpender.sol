// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {AccessControlUpgradeable} from "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import {EIP712Upgradeable} from "@openzeppelin/contracts-upgradeable/utils/cryptography/EIP712Upgradeable.sol";
import {NoncesUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/NoncesUpgradeable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @notice The part of the LKRC token this contract reads besides ERC20: its blacklist.
interface ILKRCBlacklist {
    function isBlacklisted(address account) external view returns (bool);
}

/// @title LKRCSpender - delegated, rate limited spending of LKRC
/// @notice Lets a token holder delegate spending of their LKRC to an executor (for example a
/// payments backend), so that the executor can pull funds from the holder's wallet on demand,
/// without the holder signing each payment.
///
/// How it works:
/// 1. The holder calls `approve(spender, cap)` on the token, with this contract as the spender.
///    That allowance is the hard ceiling across all of the holder's delegations.
/// 2. The holder calls `createDelegation`, naming who may trigger spends, where the funds may go
///    and how much may be spent per call and per period.
/// 3. The executor calls `spend` whenever a payment is due. The contract checks the delegation's
///    rules and moves the tokens straight from the holder to the recipient. It never holds funds.
/// 4. The holder can stop a delegation at any time with `revokeDelegation`, or stop everything by
///    lowering their token allowance to zero.
///
/// The holder can also do steps 2 and 4 by signing a message (EIP-712) that anyone may submit,
/// so their account never needs gas: `createDelegationBySig` and `revokeDelegationBySig`.
/// Together with the token's `permit` a relayer can submit both the approval and the delegation.
/// For a single payment the holder can skip the delegation and sign the payment itself
/// (`spendBySig`). A signature names the holder's next nonce and a deadline, so it works once,
/// and the domain binds it to this proxy on this chain. Smart accounts sign through ERC-1271.
///
/// @dev Deployed behind an ERC1967 proxy and upgraded through UUPS, like the token, so holders'
/// allowances (which point at the proxy) survive upgrades. All state lives in an ERC-7201 namespace.
contract LKRCSpender is
    Initializable,
    AccessControlUpgradeable,
    PausableUpgradeable,
    EIP712Upgradeable,
    NoncesUpgradeable,
    UUPSUpgradeable
{
    using SafeERC20 for IERC20;

    /// @notice May trigger spends on delegations that leave `executor` unset (platform managed).
    bytes32 public constant EXECUTOR_ROLE = keccak256("EXECUTOR_ROLE");
    /// @notice Can pause and unpause all spending.
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @notice Can upgrade the implementation. Meant to be held by a multisig or timelock.
    bytes32 public constant UPGRADER_ROLE = keccak256("UPGRADER_ROLE");

    // The EIP-712 type strings are long by nature.
    // solhint-disable gas-small-strings, max-line-length
    bytes32 public constant CREATE_DELEGATION_TYPEHASH = keccak256(
        "CreateDelegation(address owner,address executor,address payee,uint256 maxPerSpend,uint256 periodLimit,uint64 period,uint64 validUntil,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant REVOKE_DELEGATION_TYPEHASH = keccak256(
        "RevokeDelegation(address owner,uint256 id,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant SPEND_TYPEHASH = keccak256(
        "Spend(address owner,address to,uint256 amount,bytes32 paymentRef,address submitter,uint256 nonce,uint256 deadline)"
    );
    // solhint-enable gas-small-strings, max-line-length

    /// @notice The rules a holder sets for one delegation.
    /// @param owner The holder whose tokens are spent.
    /// @param executor The only address that may trigger spends. `address(0)` means any holder of
    /// `EXECUTOR_ROLE`, so the platform can rotate its keys without holders delegating again.
    /// @param payee The only allowed recipient. `address(0)` lets the executor choose the recipient.
    /// @param validUntil Unix time after which the delegation can no longer be used. 0 means never.
    /// @param period Length of a spending window in seconds. 0 makes `periodLimit` a lifetime cap.
    /// @param periodStart Start of the current window. Windows are back to back from creation time.
    /// @param revoked Set once the owner revokes. Final.
    /// @param maxPerSpend Most a single `spend` may move. 0 means only `periodLimit` applies.
    /// @param periodLimit Most that may be spent within one window (or ever, if `period` is 0).
    /// @param spentInPeriod Spent so far in the current window.
    struct Delegation {
        address owner;
        address executor;
        address payee;
        uint64 validUntil;
        uint64 period;
        uint64 periodStart;
        bool revoked;
        uint256 maxPerSpend;
        uint256 periodLimit;
        uint256 spentInPeriod;
    }

    /// @custom:storage-location erc7201:lkrc.storage.LKRCSpender
    struct LKRCSpenderStorage {
        IERC20 token;
        uint256 nextDelegationId;
        mapping(uint256 id => Delegation) delegations;
        /// owner => paymentRef => already paid, through `spend` on any of the owner's delegations
        /// or through `spendBySig`.
        mapping(address owner => mapping(bytes32 paymentRef => bool)) usedPaymentRefs;
    }

    // keccak256(abi.encode(uint256(keccak256("lkrc.storage.LKRCSpender")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LKRC_SPENDER_STORAGE_LOCATION =
        0x82bcac1e1ba875191d896e671c4393cf09216314617a8aad3acc1b79ca6cab00;

    event DelegationCreated(
        uint256 indexed id,
        address indexed owner,
        address indexed executor,
        address payee,
        uint256 maxPerSpend,
        uint256 periodLimit,
        uint64 period,
        uint64 validUntil
    );
    event DelegationRevoked(uint256 indexed id, address indexed owner);
    /// @param paymentRef Caller supplied id, such as an invoice or order id. Zero if none was given.
    event Spent(
        uint256 indexed id,
        address indexed owner,
        address indexed to,
        address executor,
        uint256 amount,
        bytes32 paymentRef
    );

    /// @param submitter Who sent the transaction. The owner's signature is what allowed it.
    /// @param paymentRef Caller supplied id, such as an invoice or order id. Zero if none was given.
    event SpentBySig(address indexed owner, address indexed to, address submitter, uint256 amount, bytes32 paymentRef);

    /// @notice What a holder signs to create a delegation: the arguments of `createDelegation`
    /// and whose tokens it is over.
    struct DelegationRequest {
        address owner;
        address executor;
        address payee;
        uint256 maxPerSpend;
        uint256 periodLimit;
        uint64 period;
        uint64 validUntil;
    }

    error ZeroAddress();
    error ZeroAmount();
    error InvalidLimits();
    error InvalidExpiry();
    error DelegationNotFound(uint256 id);
    error NotDelegationOwner(uint256 id, address caller);
    error OwnerMismatch(uint256 id, address expected, address actual);
    error NotExecutor(uint256 id, address caller);
    error DelegationIsRevoked(uint256 id);
    error DelegationExpired(uint256 id);
    error PayeeNotAllowed(uint256 id, address to);
    error PerSpendLimitExceeded(uint256 id, uint256 amount, uint256 maxPerSpend);
    error PeriodLimitExceeded(uint256 id, uint256 amount, uint256 available);
    error PaymentRefAlreadyUsed(address owner, bytes32 paymentRef);
    error SignatureExpired(uint256 deadline);
    error InvalidSignature(address owner);
    error CallerBlacklisted(address caller);
    error NotSubmitter(address submitter, address caller);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initializes the proxy. Can only be called once.
    /// @param token_ The token this contract spends (the LKRC proxy address).
    /// @param admin Receives DEFAULT_ADMIN_ROLE, which grants and revokes every other role.
    /// @param pauser Receives PAUSER_ROLE.
    /// @param upgrader Receives UPGRADER_ROLE.
    /// @dev EXECUTOR_ROLE is not granted here. The admin grants it to the platform's executor
    /// accounts when platform managed delegations are wanted.
    function initialize(address token_, address admin, address pauser, address upgrader) external initializer {
        if (token_ == address(0) || admin == address(0) || pauser == address(0) || upgrader == address(0)) {
            revert ZeroAddress();
        }

        __AccessControl_init();
        __Pausable_init();
        __EIP712_init("LKRCSpender", "1");

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, pauser);
        _grantRole(UPGRADER_ROLE, upgrader);

        LKRCSpenderStorage storage $ = _getStorage();
        $.token = IERC20(token_);
        $.nextDelegationId = 1;
    }

    // ------------------------------------------------------------------
    // Holder actions
    // ------------------------------------------------------------------

    /// @notice Creates a delegation over the caller's tokens. The caller must also approve this
    /// contract on the token for at least the amounts they expect to be spent.
    /// @return id The new delegation's id. Ids start at 1.
    function createDelegation(
        address executor,
        address payee,
        uint256 maxPerSpend,
        uint256 periodLimit,
        uint64 period,
        uint64 validUntil
    ) external returns (uint256 id) {
        return _createDelegation(_msgSender(), executor, payee, maxPerSpend, periodLimit, period, validUntil);
    }

    /// @dev Creates a delegation over `owner`'s tokens. The caller has established that `owner`
    /// asked for it: `createDelegation` passes the sender, `createDelegationBySig` a verified signer.
    function _createDelegation(
        address owner,
        address executor,
        address payee,
        uint256 maxPerSpend,
        uint256 periodLimit,
        uint64 period,
        uint64 validUntil
    ) private returns (uint256 id) {
        if (periodLimit == 0 || maxPerSpend > periodLimit) revert InvalidLimits();
        // solhint-disable-next-line not-rely-on-time, gas-strict-inequalities
        if (validUntil != 0 && validUntil <= block.timestamp) revert InvalidExpiry();

        LKRCSpenderStorage storage $ = _getStorage();
        id = $.nextDelegationId;
        $.nextDelegationId = id + 1;
        $.delegations[id] = Delegation({
            owner: owner,
            executor: executor,
            payee: payee,
            validUntil: validUntil,
            period: period,
            // solhint-disable-next-line not-rely-on-time
            periodStart: uint64(block.timestamp),
            revoked: false,
            maxPerSpend: maxPerSpend,
            periodLimit: periodLimit,
            spentInPeriod: 0
        });

        emit DelegationCreated(id, owner, executor, payee, maxPerSpend, periodLimit, period, validUntil);
    }

    /// @notice Permanently stops a delegation. Only its owner can revoke it. Works while paused.
    function revokeDelegation(uint256 id) external {
        _revokeDelegation(id, _msgSender());
    }

    /// @dev Revokes delegation `id` for `caller`, who must be its owner. The caller of this
    /// function has established who `caller` is: the sender, or a verified signer.
    function _revokeDelegation(uint256 id, address caller) private {
        Delegation storage d = _getExisting(id);
        if (d.owner != caller) revert NotDelegationOwner(id, caller);
        if (d.revoked) revert DelegationIsRevoked(id);
        d.revoked = true;
        emit DelegationRevoked(id, d.owner);
    }

    // ------------------------------------------------------------------
    // Holder actions by signature
    // ------------------------------------------------------------------

    /// @notice Creates a delegation from a message its owner signed. Anyone may submit it. The
    /// rules are those of `createDelegation`.
    /// @param request The delegation, as its owner signed it.
    /// @param deadline Unix time after which the signature is no longer accepted.
    /// @param signature The owner's signature over `request`, their current nonce and `deadline`.
    /// @return id The new delegation's id.
    function createDelegationBySig(
        DelegationRequest calldata request,
        uint256 deadline,
        bytes calldata signature
    ) external returns (uint256 id) {
        if (request.owner == address(0)) revert ZeroAddress();
        _checkSignature(request.owner, _createHash(request, deadline), deadline, signature);
        return
            _createDelegation(
                request.owner,
                request.executor,
                request.payee,
                request.maxPerSpend,
                request.periodLimit,
                request.period,
                request.validUntil
            );
    }

    /// @notice Permanently stops delegation `id` from a message its owner signed. Anyone may
    /// submit it. Works while paused, like `revokeDelegation`.
    /// @param owner The delegation's owner, who signed.
    function revokeDelegationBySig(uint256 id, address owner, uint256 deadline, bytes calldata signature) external {
        bytes32 structHash = keccak256(abi.encode(REVOKE_DELEGATION_TYPEHASH, owner, id, _useNonce(owner), deadline));
        _checkSignature(owner, structHash, deadline, signature);
        _revokeDelegation(id, owner);
    }

    /// @notice Moves `amount` of `owner`'s tokens to `to` once, from a message `owner` signed for
    /// exactly this payment. No delegation is involved: the signature is the permission. Anyone
    /// may submit it, unless the owner named a `submitter`. The owner must have approved this contract on the token.
    /// @param paymentRef Optional id of the payment (an invoice or order id, for example). It is
    /// part of what the owner signs, and a non-zero paymentRef can be paid only once per owner,
    /// counting `spend` on the owner's delegations as well,
    /// so a payment signed a second time by mistake cannot be paid twice.
    /// @param submitter Optional. The only account that may submit this signature, or the zero
    /// address to let anyone submit it. It is part of what the owner signs. A contract that takes
    /// the payment as one step of its own call should be named here, so that nobody can submit
    /// the signature on its own first and make that call revert.
    /// @param deadline Unix time after which the signature is no longer accepted.
    function spendBySig(
        address owner,
        address to,
        uint256 amount,
        bytes32 paymentRef,
        address submitter,
        uint256 deadline,
        bytes calldata signature
    ) external whenNotPaused {
        if (owner == address(0) || to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        _checkSubmitter(submitter, _msgSender());
        bytes32 structHash = keccak256(
            abi.encode(SPEND_TYPEHASH, owner, to, amount, paymentRef, submitter, _useNonce(owner), deadline)
        );
        _checkSignature(owner, structHash, deadline, signature);

        _usePaymentRef(owner, paymentRef);

        emit SpentBySig(owner, to, _msgSender(), amount, paymentRef);
        _getStorage().token.safeTransferFrom(owner, to, amount);
    }

    // ------------------------------------------------------------------
    // Executor actions
    // ------------------------------------------------------------------

    /// @notice Moves `amount` of the delegation owner's tokens to `to`, within the delegation's rules.
    /// @param owner The holder the caller means to charge. It must be the owner of delegation `id`.
    /// Ids are handed out in the order delegations are created, so an id recorded before its
    /// transaction was final can end up naming another holder's delegation. Naming the owner makes
    /// such a spend revert instead of charging the wrong holder. Pass the holder from the caller's
    /// own records, not the one read back from `getDelegation(id)`.
    /// @param paymentRef Optional id of the payment (an invoice or order id, for example). A non-zero
    /// paymentRef can be paid only once per owner, across all of the owner's delegations and
    /// `spendBySig`, so a retried request cannot charge twice.
    function spend(uint256 id, address owner, address to, uint256 amount, bytes32 paymentRef) external whenNotPaused {
        LKRCSpenderStorage storage $ = _getStorage();
        Delegation storage d = _getExisting(id);
        address caller = _msgSender();

        if (d.owner != owner) revert OwnerMismatch(id, owner, d.owner);
        if (d.revoked) revert DelegationIsRevoked(id);
        if (!_isExecutor(d.executor, caller)) revert NotExecutor(id, caller);
        _checkCallerNotBlacklisted(caller);
        // solhint-disable-next-line not-rely-on-time
        if (d.validUntil != 0 && block.timestamp > d.validUntil) revert DelegationExpired(id);
        if (to == address(0)) revert ZeroAddress();
        if (d.payee != address(0) && to != d.payee) revert PayeeNotAllowed(id, to);
        if (amount == 0) revert ZeroAmount();
        if (d.maxPerSpend != 0 && amount > d.maxPerSpend) revert PerSpendLimitExceeded(id, amount, d.maxPerSpend);

        _usePaymentRef(owner, paymentRef);

        _rollPeriod(d);
        uint256 available = d.periodLimit - d.spentInPeriod;
        if (amount > available) revert PeriodLimitExceeded(id, amount, available);
        d.spentInPeriod += amount;

        emit Spent(id, owner, to, caller, amount, paymentRef);
        $.token.safeTransferFrom(owner, to, amount);
    }

    // ------------------------------------------------------------------
    // Admin
    // ------------------------------------------------------------------

    /// @notice Stops every spend. Creating and revoking delegations still work.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    function token() external view returns (address) {
        return address(_getStorage().token);
    }

    /// @notice The id the next delegation will get. Ids below it exist.
    function nextDelegationId() external view returns (uint256) {
        return _getStorage().nextDelegationId;
    }

    /// @notice A delegation as stored. `spentInPeriod` and `periodStart` are as of the last spend:
    /// use `spendable` for what can be spent now.
    function getDelegation(uint256 id) external view returns (Delegation memory) {
        return _getExisting(id);
    }

    /// @notice True when `owner` has already paid `paymentRef`, through `spend` on any of their
    /// delegations or through `spendBySig`.
    function isPaymentRefUsed(address owner, bytes32 paymentRef) external view returns (bool) {
        return _getStorage().usedPaymentRefs[owner][paymentRef];
    }

    /// @notice The EIP-712 domain separator signatures must be made for.
    // solhint-disable-next-line func-name-mixedcase
    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice Whether `account` may trigger spends on delegation `id`.
    function isExecutor(uint256 id, address account) external view returns (bool) {
        return _isExecutor(_getExisting(id).executor, account);
    }

    /// @notice The most a single `spend` could move right now: the smallest of what the
    /// delegation's limits leave, the owner's allowance to this contract and the owner's balance.
    /// Returns 0 for a revoked or expired delegation, or while paused. Token side restrictions
    /// (the token's own pause and blacklist) are not checked.
    function spendable(uint256 id) external view returns (uint256) {
        LKRCSpenderStorage storage $ = _getStorage();
        Delegation memory d = _getExisting(id);
        // solhint-disable-next-line not-rely-on-time
        if (paused() || d.revoked || (d.validUntil != 0 && block.timestamp > d.validUntil)) return 0;

        uint256 spent = _currentWindowSpent(d);
        uint256 amount = d.periodLimit - spent;
        if (d.maxPerSpend != 0 && d.maxPerSpend < amount) amount = d.maxPerSpend;

        uint256 allowance = $.token.allowance(d.owner, address(this));
        if (allowance < amount) amount = allowance;
        uint256 balance = $.token.balanceOf(d.owner);
        if (balance < amount) amount = balance;
        return amount;
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    /// @dev Only UPGRADER_ROLE may point the proxy at a new implementation.
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(UPGRADER_ROLE) {}

    /// @dev Uses up the owner's nonce.
    function _createHash(DelegationRequest calldata request, uint256 deadline) private returns (bytes32) {
        return
            keccak256(
                abi.encode(
                    CREATE_DELEGATION_TYPEHASH,
                    request.owner,
                    request.executor,
                    request.payee,
                    request.maxPerSpend,
                    request.periodLimit,
                    request.period,
                    request.validUntil,
                    _useNonce(request.owner),
                    deadline
                )
            );
    }

    function _checkSignature(
        address owner,
        bytes32 structHash,
        uint256 deadline,
        bytes calldata signature
    ) private view {
        // solhint-disable-next-line not-rely-on-time
        if (block.timestamp > deadline) revert SignatureExpired(deadline);
        if (!SignatureChecker.isValidSignatureNow(owner, _hashTypedDataV4(structHash), signature)) {
            revert InvalidSignature(owner);
        }
    }

    /// @dev Records a non-zero `paymentRef` as paid by `owner`, and reverts when it already was.
    /// One record per owner is shared by `spend` and `spendBySig`.
    function _usePaymentRef(address owner, bytes32 paymentRef) private {
        if (paymentRef == bytes32(0)) return;
        LKRCSpenderStorage storage $ = _getStorage();
        if ($.usedPaymentRefs[owner][paymentRef]) revert PaymentRefAlreadyUsed(owner, paymentRef);
        $.usedPaymentRefs[owner][paymentRef] = true;
    }

    /// @dev Checks who may submit a `Spend` signature: the submitter the owner named, if any, and
    /// never an account on the token's blacklist.
    function _checkSubmitter(address submitter, address caller) private view {
        if (submitter != address(0) && submitter != caller) revert NotSubmitter(submitter, caller);
        _checkCallerNotBlacklisted(caller);
    }

    /// @dev The token's blacklist stops a listed account from calling `transferFrom` itself, but
    /// here the token sees this contract as the caller. Without this check a listed executor or
    /// relayer could keep moving holders' funds through the spender.
    function _checkCallerNotBlacklisted(address caller) private view {
        if (ILKRCBlacklist(address(_getStorage().token)).isBlacklisted(caller)) revert CallerBlacklisted(caller);
    }

    function _isExecutor(address executor, address account) private view returns (bool) {
        if (executor == address(0)) return hasRole(EXECUTOR_ROLE, account);
        return executor == account;
    }

    /// @dev Moves the window forward by whole periods once the current one has ended.
    function _rollPeriod(Delegation storage d) private {
        if (d.period == 0) return;
        // solhint-disable-next-line not-rely-on-time
        uint256 elapsed = block.timestamp - d.periodStart;
        if (elapsed < d.period) return;
        d.periodStart += uint64(elapsed - (elapsed % d.period));
        d.spentInPeriod = 0;
    }

    function _currentWindowSpent(Delegation memory d) private view returns (uint256) {
        // solhint-disable-next-line not-rely-on-time
        if (d.period == 0 || block.timestamp - d.periodStart < d.period) return d.spentInPeriod;
        return 0;
    }

    function _getExisting(uint256 id) private view returns (Delegation storage d) {
        d = _getStorage().delegations[id];
        if (d.owner == address(0)) revert DelegationNotFound(id);
    }

    function _getStorage() private pure returns (LKRCSpenderStorage storage $) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            $.slot := LKRC_SPENDER_STORAGE_LOCATION
        }
    }
}
