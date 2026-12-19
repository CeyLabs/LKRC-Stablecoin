// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {AccessControlUpgradeable} from "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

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
/// @dev Deployed behind an ERC1967 proxy and upgraded through UUPS, like the token, so holders'
/// allowances (which point at the proxy) survive upgrades. All state lives in an ERC-7201 namespace.
contract LKRCSpender is Initializable, AccessControlUpgradeable, PausableUpgradeable, UUPSUpgradeable {
    using SafeERC20 for IERC20;

    /// @notice May trigger spends on delegations that leave `executor` unset (platform managed).
    bytes32 public constant EXECUTOR_ROLE = keccak256("EXECUTOR_ROLE");
    /// @notice Can pause and unpause all spending.
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @notice Can upgrade the implementation. Meant to be held by a multisig or timelock.
    bytes32 public constant UPGRADER_ROLE = keccak256("UPGRADER_ROLE");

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
        mapping(uint256 id => mapping(bytes32 paymentRef => bool)) usedPaymentRefs;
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

    error ZeroAddress();
    error ZeroAmount();
    error InvalidLimits();
    error InvalidExpiry();
    error DelegationNotFound(uint256 id);
    error NotDelegationOwner(uint256 id, address caller);
    error NotExecutor(uint256 id, address caller);
    error DelegationIsRevoked(uint256 id);
    error DelegationExpired(uint256 id);
    error PayeeNotAllowed(uint256 id, address to);
    error PerSpendLimitExceeded(uint256 id, uint256 amount, uint256 maxPerSpend);
    error PeriodLimitExceeded(uint256 id, uint256 amount, uint256 available);
    error PaymentRefAlreadyUsed(uint256 id, bytes32 paymentRef);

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
    /// asked for it: `createDelegation` passes the sender, later versions a verified signer.
    function _createDelegation(
        address owner,
        address executor,
        address payee,
        uint256 maxPerSpend,
        uint256 periodLimit,
        uint64 period,
        uint64 validUntil
    ) internal returns (uint256 id) {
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
    function _revokeDelegation(uint256 id, address caller) internal {
        Delegation storage d = _getExisting(id);
        if (d.owner != caller) revert NotDelegationOwner(id, caller);
        if (d.revoked) revert DelegationIsRevoked(id);
        d.revoked = true;
        emit DelegationRevoked(id, d.owner);
    }

    // ------------------------------------------------------------------
    // Executor actions
    // ------------------------------------------------------------------

    /// @notice Moves `amount` of the delegation owner's tokens to `to`, within the delegation's rules.
    /// @param paymentRef Optional id of the payment (an invoice or order id, for example). A non-zero
    /// paymentRef can be used only once per delegation, so a retried request cannot charge twice.
    function spend(uint256 id, address to, uint256 amount, bytes32 paymentRef) external whenNotPaused {
        LKRCSpenderStorage storage $ = _getStorage();
        Delegation storage d = _getExisting(id);
        address caller = _msgSender();

        if (d.revoked) revert DelegationIsRevoked(id);
        if (!_isExecutor(d.executor, caller)) revert NotExecutor(id, caller);
        // solhint-disable-next-line not-rely-on-time
        if (d.validUntil != 0 && block.timestamp > d.validUntil) revert DelegationExpired(id);
        if (to == address(0)) revert ZeroAddress();
        if (d.payee != address(0) && to != d.payee) revert PayeeNotAllowed(id, to);
        if (amount == 0) revert ZeroAmount();
        if (d.maxPerSpend != 0 && amount > d.maxPerSpend) revert PerSpendLimitExceeded(id, amount, d.maxPerSpend);

        if (paymentRef != bytes32(0)) {
            if ($.usedPaymentRefs[id][paymentRef]) revert PaymentRefAlreadyUsed(id, paymentRef);
            $.usedPaymentRefs[id][paymentRef] = true;
        }

        _rollPeriod(d);
        uint256 available = d.periodLimit - d.spentInPeriod;
        if (amount > available) revert PeriodLimitExceeded(id, amount, available);
        d.spentInPeriod += amount;

        address owner = d.owner;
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

    /// @notice Whether `paymentRef` was already used on delegation `id`.
    function isPaymentRefUsed(uint256 id, bytes32 paymentRef) external view returns (bool) {
        return _getStorage().usedPaymentRefs[id][paymentRef];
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

    function _getExisting(uint256 id) internal view returns (Delegation storage d) {
        d = _getStorage().delegations[id];
        if (d.owner == address(0)) revert DelegationNotFound(id);
    }

    function _getStorage() internal pure returns (LKRCSpenderStorage storage $) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            $.slot := LKRC_SPENDER_STORAGE_LOCATION
        }
    }
}
