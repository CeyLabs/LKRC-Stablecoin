// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {LKRC} from "./LKRC.sol";

/// @title LKRC V2 - transfer whitelist
/// @notice Second implementation of the LKRC proxy. Adds a whitelist on top of V1: a transfer
/// (including `transferFrom`) only goes through when both the sender and the recipient are
/// whitelisted. Every V1 rule (pause, blacklist) still applies on top of it.
/// @dev Mints and burns are not transfers and skip the whitelist, so `mint` and `burn` work as
/// in V1 and `destroyBlackFunds` can still wipe any blacklisted balance.
/// V2 state lives in its own ERC-7201 namespace and is set up once through `initializeV2`,
/// normally passed as the call data of `upgradeToAndCall` so the upgrade and the first
/// whitelist land in the same transaction.
/// @custom:oz-upgrades-from contracts/LKRC.sol:LKRC
/// @custom:oz-upgrades-unsafe-allow missing-initializer
contract LKRCV2 is LKRC {
    /// @notice Can add and remove accounts from the transfer whitelist.
    bytes32 public constant WHITELISTER_ROLE = keccak256("WHITELISTER_ROLE");

    /// @custom:storage-location erc7201:lkrc.storage.LKRCV2
    struct LKRCV2Storage {
        mapping(address account => bool) whitelisted;
    }

    // keccak256(abi.encode(uint256(keccak256("lkrc.storage.LKRCV2")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LKRC_V2_STORAGE_LOCATION =
        0xb3cb807a6d04c7ef83336cd660ea7cd3746726d439964fb116ac820f2cf35c00;

    event AddedToWhitelist(address indexed account);
    event RemovedFromWhitelist(address indexed account);

    error AccountNotWhitelisted(address account);
    error AccountAlreadyWhitelisted(address account);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Sets up V2 after the upgrade. Can only run once, and only from UPGRADER_ROLE.
    /// @param whitelister Receives WHITELISTER_ROLE.
    /// @param initialAccounts Accounts whitelisted straight away, so transfers do not stop
    /// between the upgrade and the first whitelist update. May be empty.
    function initializeV2(
        address whitelister,
        address[] calldata initialAccounts
    ) external reinitializer(2) onlyRole(UPGRADER_ROLE) {
        if (whitelister == address(0)) revert ZeroAddress();
        _grantRole(WHITELISTER_ROLE, whitelister);
        _addToWhitelistBatch(initialAccounts);
    }

    // ------------------------------------------------------------------
    // Whitelist
    // ------------------------------------------------------------------

    function addToWhitelist(address account) external onlyRole(WHITELISTER_ROLE) {
        LKRCV2Storage storage $ = _getLKRCV2Storage();
        if ($.whitelisted[account]) revert AccountAlreadyWhitelisted(account);
        $.whitelisted[account] = true;
        emit AddedToWhitelist(account);
    }

    function removeFromWhitelist(address account) external onlyRole(WHITELISTER_ROLE) {
        LKRCV2Storage storage $ = _getLKRCV2Storage();
        if (!$.whitelisted[account]) revert AccountNotWhitelisted(account);
        $.whitelisted[account] = false;
        emit RemovedFromWhitelist(account);
    }

    /// @notice Whitelists every account in `accounts`, skipping the ones already listed.
    function addToWhitelistBatch(address[] calldata accounts) external onlyRole(WHITELISTER_ROLE) {
        _addToWhitelistBatch(accounts);
    }

    /// @notice Removes every account in `accounts` from the whitelist, skipping the ones not listed.
    function removeFromWhitelistBatch(address[] calldata accounts) external onlyRole(WHITELISTER_ROLE) {
        LKRCV2Storage storage $ = _getLKRCV2Storage();
        for (uint256 i = 0; i < accounts.length; ++i) {
            if ($.whitelisted[accounts[i]]) {
                $.whitelisted[accounts[i]] = false;
                emit RemovedFromWhitelist(accounts[i]);
            }
        }
    }

    function isWhitelisted(address account) external view returns (bool) {
        return _getLKRCV2Storage().whitelisted[account];
    }

    function version() external pure virtual returns (string memory) {
        return "2";
    }

    // ------------------------------------------------------------------
    // ERC20 overrides
    // ------------------------------------------------------------------

    /// @dev Transfers need both `from` and `to` on the whitelist. Mints (`from` is zero) and
    /// burns (`to` is zero) skip it. The V1 pause and blacklist checks run afterwards in
    /// `super._update`.
    function _update(address from, address to, uint256 value) internal virtual override {
        if (from != address(0) && to != address(0)) {
            _checkWhitelisted(from, to);
        }
        super._update(from, to, value);
    }

    /// @dev Reverts unless both `from` and `to` are whitelisted. Virtual so a later
    /// implementation can relax the rule.
    function _checkWhitelisted(address from, address to) internal view virtual {
        LKRCV2Storage storage $ = _getLKRCV2Storage();
        if (!$.whitelisted[from]) revert AccountNotWhitelisted(from);
        if (!$.whitelisted[to]) revert AccountNotWhitelisted(to);
    }

    function _addToWhitelistBatch(address[] calldata accounts) private {
        LKRCV2Storage storage $ = _getLKRCV2Storage();
        for (uint256 i = 0; i < accounts.length; ++i) {
            if (!$.whitelisted[accounts[i]]) {
                $.whitelisted[accounts[i]] = true;
                emit AddedToWhitelist(accounts[i]);
            }
        }
    }

    function _getLKRCV2Storage() private pure returns (LKRCV2Storage storage $) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            $.slot := LKRC_V2_STORAGE_LOCATION
        }
    }
}
