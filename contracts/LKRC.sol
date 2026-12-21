// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
// solhint-disable-next-line max-line-length
import {AccessControlDefaultAdminRulesUpgradeable} from "@openzeppelin/contracts-upgradeable/access/extensions/AccessControlDefaultAdminRulesUpgradeable.sol";
import {ERC20Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
// solhint-disable-next-line max-line-length
import {ERC20PermitUpgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/extensions/ERC20PermitUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title LKRC - Sri Lankan Rupee stablecoin
/// @notice ERC20 token with:
/// - minting capped per minter by an allowance the master minter sets (as with USDC);
/// - pause, blacklist (with `destroyBlackFunds`) and a transfer whitelist the admin can switch off;
/// - EIP-2612 `permit` and EIP-3009 transfer authorizations, so holders can approve and pay by
///   signature without gas in their wallet.
/// It is deployed behind an ERC1967 proxy and upgraded through UUPS, so this contract is only
/// ever used as the implementation and all state lives in the proxy.
/// @dev Every storage variable, including the ones inherited from OpenZeppelin, lives in an
/// ERC-7201 namespace. New variables must be appended to `LKRCStorage` (or to a new namespace)
/// and never reordered.
contract LKRC is
    Initializable,
    ERC20Upgradeable,
    ERC20PermitUpgradeable,
    PausableUpgradeable,
    AccessControlDefaultAdminRulesUpgradeable,
    UUPSUpgradeable
{
    /// @notice Can mint up to its allowance, and burn its own balance.
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    /// @notice Adds and removes minters and sets how much each one may mint. Admin of MINTER_ROLE.
    bytes32 public constant MASTER_MINTER_ROLE = keccak256("MASTER_MINTER_ROLE");
    /// @notice Can pause and unpause token movements.
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @notice Can manage the blacklist and destroy blacklisted funds.
    bytes32 public constant BLACKLISTER_ROLE = keccak256("BLACKLISTER_ROLE");
    /// @notice Can add and remove accounts from the transfer whitelist.
    bytes32 public constant WHITELISTER_ROLE = keccak256("WHITELISTER_ROLE");
    /// @notice Can upgrade the implementation. Meant to be held by a timelock. The role is its own
    /// admin: only a holder can grant or revoke it, so DEFAULT_ADMIN_ROLE cannot hand itself the
    /// role and skip the timelock's delay.
    bytes32 public constant UPGRADER_ROLE = keccak256("UPGRADER_ROLE");

    // The EIP-712 type strings are long by nature.
    // solhint-disable gas-small-strings, max-line-length
    /// @dev The EIP-2612 type, as in OpenZeppelin's ERC20Permit, where it is private.
    bytes32 public constant PERMIT_TYPEHASH = keccak256(
        "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant TRANSFER_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 public constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 public constant CANCEL_AUTHORIZATION_TYPEHASH = keccak256(
        "CancelAuthorization(address authorizer,bytes32 nonce)"
    );
    // solhint-enable gas-small-strings, max-line-length

    /// @custom:storage-location erc7201:lkrc.storage.LKRC
    struct LKRCStorage {
        mapping(address account => bool) blacklisted;
        mapping(address account => bool) whitelisted;
        /// Stored as "disabled" so that the zero value keeps the whitelist on.
        bool whitelistDisabled;
        mapping(address minter => uint256) minterAllowance;
        mapping(address authorizer => mapping(bytes32 nonce => bool)) authorizationUsed;
    }

    // keccak256(abi.encode(uint256(keccak256("lkrc.storage.LKRC")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LKRC_STORAGE_LOCATION = 0xcd411569f4f486b6e16c418f81f610d886bd51793826c9525dc0d60085bca100;

    event AddedToBlacklist(address indexed account);
    event RemovedFromBlacklist(address indexed account);
    event DestroyedBlackFunds(address indexed blackListedUser, uint256 balance);
    event AddedToWhitelist(address indexed account);
    event RemovedFromWhitelist(address indexed account);
    /// @notice Emitted when DEFAULT_ADMIN_ROLE switches the transfer whitelist on or off.
    event WhitelistEnabledUpdated(bool enabled);
    /// @notice Emitted when the master minter adds a minter or sets its allowance.
    event MinterConfigured(address indexed minter, uint256 minterAllowedAmount);
    /// @notice Emitted when a minter loses MINTER_ROLE, by `removeMinter` or any other route.
    event MinterRemoved(address indexed oldMinter);
    /// @param increment Wei added. @param newAllowance Wei the minter may mint afterwards.
    event MinterAllowanceIncremented(address indexed minter, uint256 increment, uint256 newAllowance);
    /// @param decrement Wei actually taken off, which is less than asked when the allowance was
    /// smaller. @param newAllowance Wei the minter may mint afterwards.
    event MinterAllowanceDecremented(address indexed minter, uint256 decrement, uint256 newAllowance);
    /// @notice Emitted when an EIP-3009 authorization is used for a transfer.
    event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce);
    /// @notice Emitted when the holder cancels an EIP-3009 authorization before it is used.
    event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce);

    error ZeroAddress();
    error AccountBlacklisted(address account);
    error AccountAlreadyBlacklisted(address account);
    error AccountNotBlacklisted(address account);
    error AccountNotWhitelisted(address account);
    error AccountAlreadyWhitelisted(address account);
    error WhitelistEnabledUnchanged(bool enabled);
    error MinterAllowanceExceeded(address minter, uint256 allowance, uint256 amount);
    error NotMinter(address account);
    error ZeroAllowanceChange();
    error AuthorizationNotYetValid(uint256 validAfter);
    error AuthorizationExpired(uint256 validBefore);
    error AuthorizationAlreadyUsed(address authorizer, bytes32 nonce);
    error InvalidAuthorizationSignature();
    error InvalidPermitSignature(address owner);
    error CallerNotPayee(address caller, address payee);
    error ZeroValueTransferByThirdParty(address caller, address from);

    modifier notBlacklisted(address account) {
        _checkNotBlacklisted(account);
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initializes the proxy. Can only be called once. The transfer whitelist starts on
    /// and empty, and there are no minters until the master minter configures them.
    /// @param initialSupply Whole tokens (not wei) minted to `admin`. The admin has to be
    /// whitelisted before it can move them.
    /// @param admin Receives DEFAULT_ADMIN_ROLE, which grants and revokes every role but MINTER_ROLE
    /// and UPGRADER_ROLE. There is exactly one admin. Handing the role over takes two steps,
    /// `beginDefaultAdminTransfer` and, after `adminDelay`, `acceptDefaultAdminTransfer` by the
    /// new admin, so it cannot be lost to a mistyped address.
    /// @param adminDelay Seconds between starting an admin handover and accepting it.
    /// @param masterMinter Receives MASTER_MINTER_ROLE, which manages minters and their allowances.
    /// @param pauser Receives PAUSER_ROLE.
    /// @param blacklister Receives BLACKLISTER_ROLE.
    /// @param whitelister Receives WHITELISTER_ROLE.
    /// @param upgrader Receives UPGRADER_ROLE.
    function initialize(
        uint256 initialSupply,
        uint48 adminDelay,
        address admin,
        address masterMinter,
        address pauser,
        address blacklister,
        address whitelister,
        address upgrader
    ) external initializer {
        if (
            admin == address(0) ||
            masterMinter == address(0) ||
            pauser == address(0) ||
            blacklister == address(0) ||
            whitelister == address(0) ||
            upgrader == address(0)
        ) {
            revert ZeroAddress();
        }

        __ERC20_init("LKRC Token", "LKRC");
        __ERC20Permit_init("LKRC Token");
        __Pausable_init();
        __AccessControlDefaultAdminRules_init(adminDelay, admin);

        _grantRole(MASTER_MINTER_ROLE, masterMinter);
        _grantRole(PAUSER_ROLE, pauser);
        _grantRole(BLACKLISTER_ROLE, blacklister);
        _grantRole(WHITELISTER_ROLE, whitelister);
        _grantRole(UPGRADER_ROLE, upgrader);
        _setRoleAdmin(MINTER_ROLE, MASTER_MINTER_ROLE);
        _setRoleAdmin(UPGRADER_ROLE, UPGRADER_ROLE);

        if (initialSupply > 0) {
            _mint(admin, initialSupply * 10 ** decimals());
        }
    }

    // ------------------------------------------------------------------
    // Mint and burn
    // ------------------------------------------------------------------

    /// @notice Mints `amount` (in wei) to `to` and takes it off the caller's minter allowance.
    /// While the whitelist is on, `to` must be whitelisted, so new tokens only ever reach an
    /// account that can move them. A blacklisted minter cannot mint, even though it still holds
    /// the role and its allowance: blacklisting stops it at once, and `removeMinter` ends it.
    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        address minter = _msgSender();
        _checkNotBlacklisted(minter);
        if (!$.whitelistDisabled && !$.whitelisted[to]) revert AccountNotWhitelisted(to);
        uint256 mintable = $.minterAllowance[minter];
        if (amount > mintable) revert MinterAllowanceExceeded(minter, mintable, amount);
        unchecked {
            $.minterAllowance[minter] = mintable - amount;
        }
        _mint(to, amount);
    }

    /// @notice Burns `amount` (in wei) from the caller's own balance. Does not restore allowance.
    /// Works while paused.
    function burn(uint256 amount) external onlyRole(MINTER_ROLE) {
        _burn(_msgSender(), amount);
    }

    // ------------------------------------------------------------------
    // Minter management
    // ------------------------------------------------------------------

    /// @notice Makes `minter` a minter, if it is not one yet, and sets the wei it may mint to
    /// `minterAllowedAmount`. This replaces the allowance rather than adding to it. To change an
    /// existing minter's allowance, prefer `incrementMinterAllowance` and `decrementMinterAllowance`.
    function configureMinter(address minter, uint256 minterAllowedAmount) external onlyRole(MASTER_MINTER_ROLE) {
        if (minter == address(0)) revert ZeroAddress();
        _grantRole(MINTER_ROLE, minter);
        _getLKRCStorage().minterAllowance[minter] = minterAllowedAmount;
        emit MinterConfigured(minter, minterAllowedAmount);
    }

    /// @notice Adds `increment` wei to what `minter` may still mint. Unlike `configureMinter`
    /// it cannot overwrite an allowance the caller did not know about.
    function incrementMinterAllowance(address minter, uint256 increment) external onlyRole(MASTER_MINTER_ROLE) {
        if (increment == 0) revert ZeroAllowanceChange();
        if (!hasRole(MINTER_ROLE, minter)) revert NotMinter(minter);
        LKRCStorage storage $ = _getLKRCStorage();
        uint256 newAllowance = $.minterAllowance[minter] + increment;
        $.minterAllowance[minter] = newAllowance;
        emit MinterAllowanceIncremented(minter, increment, newAllowance);
    }

    /// @notice Takes `decrement` wei off what `minter` may still mint, stopping at zero.
    /// @dev Use this, not `configureMinter`, to lower an allowance. `configureMinter` replaces
    /// the allowance, so a minter that mints just before it lands can mint the old allowance and
    /// then the new one. After a decrement the minter can never have minted more than it was
    /// already allowed. To stop a minter that is not trusted, use `removeMinter` or the blacklist.
    function decrementMinterAllowance(address minter, uint256 decrement) external onlyRole(MASTER_MINTER_ROLE) {
        if (decrement == 0) revert ZeroAllowanceChange();
        if (!hasRole(MINTER_ROLE, minter)) revert NotMinter(minter);
        LKRCStorage storage $ = _getLKRCStorage();
        uint256 mintable = $.minterAllowance[minter];
        uint256 taken = decrement > mintable ? mintable : decrement;
        uint256 newAllowance = mintable - taken;
        $.minterAllowance[minter] = newAllowance;
        emit MinterAllowanceDecremented(minter, taken, newAllowance);
    }

    /// @notice Takes MINTER_ROLE away from `minter` and clears its allowance.
    function removeMinter(address minter) external onlyRole(MASTER_MINTER_ROLE) {
        if (!_revokeRole(MINTER_ROLE, minter)) revert NotMinter(minter);
    }

    /// @notice Wei `minter` may still mint. Zero for an account that is not a minter.
    function minterAllowance(address minter) external view returns (uint256) {
        return _getLKRCStorage().minterAllowance[minter];
    }

    /// @notice Whether `account` holds MINTER_ROLE.
    function isMinter(address account) external view returns (bool) {
        return hasRole(MINTER_ROLE, account);
    }

    // ------------------------------------------------------------------
    // Pause
    // ------------------------------------------------------------------

    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    // ------------------------------------------------------------------
    // Blacklist
    // ------------------------------------------------------------------

    function addToBlacklist(address account) external onlyRole(BLACKLISTER_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        if ($.blacklisted[account]) revert AccountAlreadyBlacklisted(account);
        $.blacklisted[account] = true;
        emit AddedToBlacklist(account);
    }

    function removeFromBlacklist(address account) external onlyRole(BLACKLISTER_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        if (!$.blacklisted[account]) revert AccountNotBlacklisted(account);
        $.blacklisted[account] = false;
        emit RemovedFromBlacklist(account);
    }

    /// @notice Blacklists every account in `accounts`, skipping the ones already listed.
    function addToBlacklistBatch(address[] calldata accounts) external onlyRole(BLACKLISTER_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        for (uint256 i = 0; i < accounts.length; ++i) {
            if (!$.blacklisted[accounts[i]]) {
                $.blacklisted[accounts[i]] = true;
                emit AddedToBlacklist(accounts[i]);
            }
        }
    }

    /// @notice Removes every account in `accounts` from the blacklist, skipping the ones not listed.
    function removeFromBlacklistBatch(address[] calldata accounts) external onlyRole(BLACKLISTER_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        for (uint256 i = 0; i < accounts.length; ++i) {
            if ($.blacklisted[accounts[i]]) {
                $.blacklisted[accounts[i]] = false;
                emit RemovedFromBlacklist(accounts[i]);
            }
        }
    }

    /// @notice Burns the whole balance of a blacklisted account. Works while paused.
    function destroyBlackFunds(address blackListedUser) external onlyRole(BLACKLISTER_ROLE) {
        if (!_getLKRCStorage().blacklisted[blackListedUser]) revert AccountNotBlacklisted(blackListedUser);
        uint256 dirtyFunds = balanceOf(blackListedUser);
        _burn(blackListedUser, dirtyFunds);
        emit DestroyedBlackFunds(blackListedUser, dirtyFunds);
    }

    function blacklist(address account) external view returns (bool) {
        return _getLKRCStorage().blacklisted[account];
    }

    function isBlacklisted(address account) external view returns (bool) {
        return _getLKRCStorage().blacklisted[account];
    }

    // ------------------------------------------------------------------
    // Whitelist
    // ------------------------------------------------------------------

    function addToWhitelist(address account) external onlyRole(WHITELISTER_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        if ($.whitelisted[account]) revert AccountAlreadyWhitelisted(account);
        $.whitelisted[account] = true;
        emit AddedToWhitelist(account);
    }

    function removeFromWhitelist(address account) external onlyRole(WHITELISTER_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        if (!$.whitelisted[account]) revert AccountNotWhitelisted(account);
        $.whitelisted[account] = false;
        emit RemovedFromWhitelist(account);
    }

    /// @notice Whitelists every account in `accounts`, skipping the ones already listed.
    function addToWhitelistBatch(address[] calldata accounts) external onlyRole(WHITELISTER_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        for (uint256 i = 0; i < accounts.length; ++i) {
            if (!$.whitelisted[accounts[i]]) {
                $.whitelisted[accounts[i]] = true;
                emit AddedToWhitelist(accounts[i]);
            }
        }
    }

    /// @notice Removes every account in `accounts` from the whitelist, skipping the ones not listed.
    function removeFromWhitelistBatch(address[] calldata accounts) external onlyRole(WHITELISTER_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        for (uint256 i = 0; i < accounts.length; ++i) {
            if ($.whitelisted[accounts[i]]) {
                $.whitelisted[accounts[i]] = false;
                emit RemovedFromWhitelist(accounts[i]);
            }
        }
    }

    function isWhitelisted(address account) external view returns (bool) {
        return _getLKRCStorage().whitelisted[account];
    }

    /// @notice Switches the transfer whitelist on or off. Only DEFAULT_ADMIN_ROLE may call it.
    /// While it is off, any two accounts may transfer to each other and minters may mint to any
    /// account; pause and blacklist still apply. The list itself is kept and WHITELISTER_ROLE can
    /// keep editing it, so switching it back on restores the same rule.
    function setWhitelistEnabled(bool enabled) external onlyRole(DEFAULT_ADMIN_ROLE) {
        LKRCStorage storage $ = _getLKRCStorage();
        if ($.whitelistDisabled != enabled) revert WhitelistEnabledUnchanged(enabled);
        $.whitelistDisabled = !enabled;
        emit WhitelistEnabledUpdated(enabled);
    }

    /// @notice Whether transfers need both sides on the whitelist, and mints a whitelisted
    /// recipient. True after deployment.
    function isWhitelistEnabled() external view returns (bool) {
        return !_getLKRCStorage().whitelistDisabled;
    }

    // ------------------------------------------------------------------
    // Signatures: EIP-2612 permit and EIP-3009 authorizations
    // ------------------------------------------------------------------

    /// @dev Same rule as `approve`: neither the owner nor the spender may be blacklisted. Without
    /// this a blacklisted holder could still set an allowance by signature.
    function permit(
        address owner,
        address spender,
        uint256 value,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) public virtual override notBlacklisted(owner) notBlacklisted(spender) {
        super.permit(owner, spender, value, deadline, v, r, s);
    }

    /// @notice Same as `permit`, with the signature as bytes of any length. An account without
    /// code signs with ECDSA (65 bytes, `r`, `s`, `v`). An account with code, such as a Safe, a
    /// passkey wallet or an EOA that delegates under EIP-7702, is asked through ERC-1271.
    /// @dev Uses the same message and the same nonce as the `v`, `r`, `s` version.
    function permit(
        address owner,
        address spender,
        uint256 value,
        uint256 deadline,
        bytes calldata signature
    ) external notBlacklisted(owner) notBlacklisted(spender) {
        // solhint-disable-next-line not-rely-on-time
        if (block.timestamp > deadline) revert ERC2612ExpiredSignature(deadline);
        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(PERMIT_TYPEHASH, owner, spender, value, _useNonce(owner), deadline))
        );
        if (!SignatureChecker.isValidSignatureNow(owner, digest, signature)) revert InvalidPermitSignature(owner);
        _approve(owner, spender, value);
    }

    /// @notice Moves `value` from `from` to `to` on `from`'s signature. Anyone may submit it.
    /// Valid while `validAfter < block.timestamp < validBefore`, and only once per nonce.
    /// @dev The signature is `v`, `r`, `s` over the EIP-712 `TransferWithAuthorization` message.
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        _transferWithAuthorization(
            TRANSFER_WITH_AUTHORIZATION_TYPEHASH,
            from,
            to,
            value,
            validAfter,
            validBefore,
            nonce,
            abi.encodePacked(r, s, v)
        );
    }

    /// @notice Same as `transferWithAuthorization`, with the signature as bytes of any length, so
    /// that smart accounts whose ERC-1271 signatures are longer than 65 bytes can use it.
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata signature
    ) external {
        _transferWithAuthorization(
            TRANSFER_WITH_AUTHORIZATION_TYPEHASH,
            from,
            to,
            value,
            validAfter,
            validBefore,
            nonce,
            signature
        );
    }

    /// @notice Same as `transferWithAuthorization`, but only `to` may submit it. Use this when
    /// a contract pulls the payment, so nobody can watch the mempool and submit the signature
    /// first without the contract's own logic running.
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        if (_msgSender() != to) revert CallerNotPayee(_msgSender(), to);
        _transferWithAuthorization(
            RECEIVE_WITH_AUTHORIZATION_TYPEHASH,
            from,
            to,
            value,
            validAfter,
            validBefore,
            nonce,
            abi.encodePacked(r, s, v)
        );
    }

    /// @notice Same as `receiveWithAuthorization`, with the signature as bytes of any length.
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata signature
    ) external {
        if (_msgSender() != to) revert CallerNotPayee(_msgSender(), to);
        _transferWithAuthorization(
            RECEIVE_WITH_AUTHORIZATION_TYPEHASH,
            from,
            to,
            value,
            validAfter,
            validBefore,
            nonce,
            signature
        );
    }

    /// @notice Cancels an unused authorization on `authorizer`'s signature. Anyone may submit
    /// it, and it works while paused so a holder can always withdraw what they signed.
    function cancelAuthorization(address authorizer, bytes32 nonce, uint8 v, bytes32 r, bytes32 s) external {
        _cancelAuthorization(authorizer, nonce, abi.encodePacked(r, s, v));
    }

    /// @notice Same as `cancelAuthorization`, with the signature as bytes of any length.
    function cancelAuthorization(address authorizer, bytes32 nonce, bytes calldata signature) external {
        _cancelAuthorization(authorizer, nonce, signature);
    }

    /// @notice Whether `authorizer`'s `nonce` has been used or cancelled.
    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool) {
        return _getLKRCStorage().authorizationUsed[authorizer][nonce];
    }

    // ------------------------------------------------------------------
    // ERC20 overrides
    // ------------------------------------------------------------------

    /// @dev Neither the owner nor the spender may be blacklisted. Approvals stay available while paused.
    function approve(
        address spender,
        uint256 value
    ) public virtual override notBlacklisted(_msgSender()) notBlacklisted(spender) returns (bool) {
        return super.approve(spender, value);
    }

    /// @dev Single choke point for transfers, mints and burns.
    /// - Transfers and mints are blocked while paused.
    /// - Transfers need the sender, the recipient and the caller (the spender in `transferFrom`,
    ///   the submitter of an authorization) to be off the blacklist, and, while the whitelist is
    ///   on, the sender and the recipient to be on it.
    /// - A transfer of zero is only accepted from the sender itself. `transferFrom(from, to, 0)`
    ///   needs no allowance, so without this anyone could write `Transfer` events between two
    ///   holders into their history (address poisoning).
    /// - Mints need the recipient to be off the blacklist. The whitelist is not checked here:
    ///   `mint` checks it for the recipient, and the initial supply minted in `initialize` goes
    ///   to the admin before any account can be whitelisted.
    /// - Burns skip both lists and the pause, so `destroyBlackFunds` can wipe a blacklisted balance
    ///   during an incident without unpausing every transfer first, and a minter can still burn
    ///   its own balance. The only burns are `burn` and `destroyBlackFunds`.
    function _update(address from, address to, uint256 value) internal virtual override {
        if (to != address(0)) {
            _requireNotPaused();
            _checkNotBlacklisted(to);
            if (from != address(0)) {
                _checkNotBlacklisted(from);
                address caller = _msgSender();
                _checkNotBlacklisted(caller);
                _checkWhitelisted(from, to);
                if (value == 0 && caller != from) revert ZeroValueTransferByThirdParty(caller, from);
            }
        }
        super._update(from, to, value);
    }

    /// @dev Clears the minter allowance whenever MINTER_ROLE is lost, whether through
    /// `removeMinter`, `revokeRole` or `renounceRole`.
    function _revokeRole(bytes32 role, address account) internal virtual override returns (bool) {
        bool revoked = super._revokeRole(role, account);
        if (revoked && role == MINTER_ROLE) {
            delete _getLKRCStorage().minterAllowance[account];
            emit MinterRemoved(account);
        }
        return revoked;
    }

    // ------------------------------------------------------------------
    // Upgrades
    // ------------------------------------------------------------------

    /// @dev Only UPGRADER_ROLE may point the proxy at a new implementation.
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(UPGRADER_ROLE) {}

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _transferWithAuthorization(
        bytes32 typehash,
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes memory signature
    ) private {
        // solhint-disable-next-line not-rely-on-time, gas-strict-inequalities
        if (block.timestamp <= validAfter) revert AuthorizationNotYetValid(validAfter);
        // solhint-disable-next-line not-rely-on-time, gas-strict-inequalities
        if (block.timestamp >= validBefore) revert AuthorizationExpired(validBefore);
        LKRCStorage storage $ = _getLKRCStorage();
        if ($.authorizationUsed[from][nonce]) revert AuthorizationAlreadyUsed(from, nonce);
        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(typehash, from, to, value, validAfter, validBefore, nonce))
        );
        _checkAuthorizationSignature(from, digest, signature);
        $.authorizationUsed[from][nonce] = true;
        emit AuthorizationUsed(from, nonce);
        _transfer(from, to, value);
    }

    function _cancelAuthorization(address authorizer, bytes32 nonce, bytes memory signature) private {
        LKRCStorage storage $ = _getLKRCStorage();
        if ($.authorizationUsed[authorizer][nonce]) revert AuthorizationAlreadyUsed(authorizer, nonce);
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(CANCEL_AUTHORIZATION_TYPEHASH, authorizer, nonce)));
        _checkAuthorizationSignature(authorizer, digest, signature);
        $.authorizationUsed[authorizer][nonce] = true;
        emit AuthorizationCanceled(authorizer, nonce);
    }

    /// @dev Accepts an ECDSA signature from an EOA or an ERC-1271 signature from a contract.
    function _checkAuthorizationSignature(address signer, bytes32 digest, bytes memory signature) private view {
        if (!SignatureChecker.isValidSignatureNow(signer, digest, signature)) revert InvalidAuthorizationSignature();
    }

    function _checkNotBlacklisted(address account) private view {
        if (_getLKRCStorage().blacklisted[account]) revert AccountBlacklisted(account);
    }

    /// @dev Reverts unless both `from` and `to` are whitelisted, while the whitelist is on.
    function _checkWhitelisted(address from, address to) private view {
        LKRCStorage storage $ = _getLKRCStorage();
        if ($.whitelistDisabled) return;
        if (!$.whitelisted[from]) revert AccountNotWhitelisted(from);
        if (!$.whitelisted[to]) revert AccountNotWhitelisted(to);
    }

    function _getLKRCStorage() private pure returns (LKRCStorage storage $) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            $.slot := LKRC_STORAGE_LOCATION
        }
    }
}
