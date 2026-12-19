// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
// solhint-disable-next-line max-line-length
import {ERC20PermitUpgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/extensions/ERC20PermitUpgradeable.sol";
import {LKRC} from "./LKRC.sol";
import {LKRCV2} from "./LKRCV2.sol";

/// @title LKRC V3 - permit and whitelist switch
/// @notice Third implementation of the LKRC proxy. Adds EIP-2612 `permit`: a holder approves a
/// spender by signing a message that anyone may submit, so the holder's account needs no gas to
/// approve. Every V2 rule (whitelist, pause, blacklist) still applies to the transfer itself:
/// a permit only sets an allowance.
/// V3 also lets DEFAULT_ADMIN_ROLE switch the V2 transfer whitelist off and on again. It starts
/// on, so the upgrade itself changes nothing for transfers.
/// @dev The permit state (nonces, the EIP-712 domain) lives in OpenZeppelin's own ERC-7201
/// namespaces, so the V1 and V2 layouts are untouched. The domain is set once through
/// `initializeV3`, normally passed as the call data of `upgradeToAndCall`; until then a permit's
/// domain has no name and wallets would sign for the wrong domain.
/// The whitelist switch lives in V3's own ERC-7201 namespace, `lkrc.storage.LKRCV3`, stored as
/// "disabled" so that its zero value keeps the whitelist on.
/// @custom:oz-upgrades-from contracts/LKRCV2.sol:LKRCV2
/// @custom:oz-upgrades-unsafe-allow missing-initializer
contract LKRCV3 is LKRCV2, ERC20PermitUpgradeable {
    /// @custom:storage-location erc7201:lkrc.storage.LKRCV3
    struct LKRCV3Storage {
        bool whitelistDisabled;
    }

    // keccak256(abi.encode(uint256(keccak256("lkrc.storage.LKRCV3")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LKRC_V3_STORAGE_LOCATION =
        0xc7a5c17d334c416979b70f06c69f9eab55a73283531f70347e025339f7cc1300;

    /// @notice Emitted when DEFAULT_ADMIN_ROLE switches the transfer whitelist on or off.
    event WhitelistEnabledUpdated(bool enabled);

    error WhitelistEnabledUnchanged(bool enabled);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Sets up V3 after the upgrade: the EIP-712 domain, named after the token. Can only
    /// run once, and only from UPGRADER_ROLE.
    function initializeV3() external reinitializer(3) onlyRole(UPGRADER_ROLE) {
        __ERC20Permit_init(name());
    }

    /// @notice Switches the transfer whitelist on or off. Only DEFAULT_ADMIN_ROLE may call it.
    /// While it is off, any two accounts may transfer to each other; pause and blacklist still
    /// apply. The list itself is kept and WHITELISTER_ROLE can keep editing it, so switching it
    /// back on restores the same rule.
    function setWhitelistEnabled(bool enabled) external onlyRole(DEFAULT_ADMIN_ROLE) {
        LKRCV3Storage storage $ = _getLKRCV3Storage();
        if ($.whitelistDisabled != enabled) revert WhitelistEnabledUnchanged(enabled);
        $.whitelistDisabled = !enabled;
        emit WhitelistEnabledUpdated(enabled);
    }

    /// @notice Whether transfers need both sides on the whitelist. True after the upgrade.
    function isWhitelistEnabled() external view returns (bool) {
        return !_getLKRCV3Storage().whitelistDisabled;
    }

    /// @notice The implementation version.
    function version() external pure virtual override returns (string memory) {
        return "3";
    }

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

    function approve(address spender, uint256 value) public virtual override(LKRC, ERC20Upgradeable) returns (bool) {
        return super.approve(spender, value);
    }

    function _update(address from, address to, uint256 value) internal virtual override(LKRCV2, ERC20Upgradeable) {
        super._update(from, to, value);
    }

    /// @dev Skips the V2 whitelist check while the admin has it switched off.
    function _checkWhitelisted(address from, address to) internal view virtual override {
        if (_getLKRCV3Storage().whitelistDisabled) return;
        super._checkWhitelisted(from, to);
    }

    function _getLKRCV3Storage() private pure returns (LKRCV3Storage storage $) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            $.slot := LKRC_V3_STORAGE_LOCATION
        }
    }
}
