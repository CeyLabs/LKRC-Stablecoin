// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {AccessControlUpgradeable} from "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import {ERC20Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";

/// @title LKRC - Sri Lankan Rupee stablecoin
/// @notice ERC20 token with role based minting, pausing and blacklisting. It is deployed behind
/// an ERC1967 proxy and upgraded through UUPS, so this contract is only ever used as the
/// implementation and all state lives in the proxy.
/// @dev Every storage variable, including the ones inherited from OpenZeppelin, lives in an
/// ERC-7201 namespace. New variables must be appended to `LKRCStorage` (or to a new namespace)
/// and never reordered.
contract LKRC is Initializable, ERC20Upgradeable, PausableUpgradeable, AccessControlUpgradeable, UUPSUpgradeable {
    /// @notice Can mint new tokens and burn its own balance.
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    /// @notice Can pause and unpause token movements.
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @notice Can manage the blacklist and destroy blacklisted funds.
    bytes32 public constant BLACKLISTER_ROLE = keccak256("BLACKLISTER_ROLE");
    /// @notice Can upgrade the implementation. Meant to be held by a multisig or timelock.
    bytes32 public constant UPGRADER_ROLE = keccak256("UPGRADER_ROLE");

    /// @custom:storage-location erc7201:lkrc.storage.LKRC
    struct LKRCStorage {
        mapping(address account => bool) blacklisted;
    }

    // keccak256(abi.encode(uint256(keccak256("lkrc.storage.LKRC")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LKRC_STORAGE_LOCATION = 0xcd411569f4f486b6e16c418f81f610d886bd51793826c9525dc0d60085bca100;

    event AddedToBlacklist(address indexed account);
    event RemovedFromBlacklist(address indexed account);
    event DestroyedBlackFunds(address indexed blackListedUser, uint256 balance);

    error ZeroAddress();
    error AccountBlacklisted(address account);
    error AccountAlreadyBlacklisted(address account);
    error AccountNotBlacklisted(address account);

    modifier notBlacklisted(address account) {
        _checkNotBlacklisted(account);
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initializes the proxy. Can only be called once.
    /// @param initialSupply Whole tokens (not wei) minted to `admin`.
    /// @param admin Receives DEFAULT_ADMIN_ROLE, which grants and revokes every other role.
    /// @param minter Receives MINTER_ROLE.
    /// @param pauser Receives PAUSER_ROLE.
    /// @param blacklister Receives BLACKLISTER_ROLE.
    /// @param upgrader Receives UPGRADER_ROLE.
    function initialize(
        uint256 initialSupply,
        address admin,
        address minter,
        address pauser,
        address blacklister,
        address upgrader
    ) external initializer {
        if (
            admin == address(0) ||
            minter == address(0) ||
            pauser == address(0) ||
            blacklister == address(0) ||
            upgrader == address(0)
        ) {
            revert ZeroAddress();
        }

        __ERC20_init("LKRC Token", "LKRC");
        __Pausable_init();
        __AccessControl_init();

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MINTER_ROLE, minter);
        _grantRole(PAUSER_ROLE, pauser);
        _grantRole(BLACKLISTER_ROLE, blacklister);
        _grantRole(UPGRADER_ROLE, upgrader);

        if (initialSupply > 0) {
            _mint(admin, initialSupply * 10 ** decimals());
        }
    }

    // ------------------------------------------------------------------
    // Mint and burn
    // ------------------------------------------------------------------

    /// @notice Mints `amount` (in wei) to `to`.
    function mint(address to, uint256 amount) public virtual onlyRole(MINTER_ROLE) {
        _mint(to, amount);
    }

    /// @notice Burns `amount` (in wei) from the caller's own balance.
    function burn(uint256 amount) external onlyRole(MINTER_ROLE) {
        _burn(_msgSender(), amount);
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

    /// @notice Burns the whole balance of a blacklisted account.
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
    /// - Everything is blocked while paused.
    /// - Transfers need the sender, the recipient and the caller (the spender in `transferFrom`)
    ///   to be off the blacklist.
    /// - Mints need the recipient to be off the blacklist.
    /// - Burns skip the blacklist so `destroyBlackFunds` can wipe a blacklisted balance.
    function _update(address from, address to, uint256 value) internal virtual override whenNotPaused {
        if (to != address(0)) {
            _checkNotBlacklisted(to);
            if (from != address(0)) {
                _checkNotBlacklisted(from);
                _checkNotBlacklisted(_msgSender());
            }
        }
        super._update(from, to, value);
    }

    // ------------------------------------------------------------------
    // Upgrades
    // ------------------------------------------------------------------

    /// @dev Only UPGRADER_ROLE may point the proxy at a new implementation.
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(UPGRADER_ROLE) {}

    function _checkNotBlacklisted(address account) private view {
        if (_getLKRCStorage().blacklisted[account]) revert AccountBlacklisted(account);
    }

    function _getLKRCStorage() private pure returns (LKRCStorage storage $) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            $.slot := LKRC_STORAGE_LOCATION
        }
    }
}
