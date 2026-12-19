// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
// solhint-disable-next-line max-line-length
import {ERC20PermitUpgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/extensions/ERC20PermitUpgradeable.sol";
import {LKRC} from "./LKRC.sol";
import {LKRCV2} from "./LKRCV2.sol";

/// @title LKRC V3 - permit
/// @notice Third implementation of the LKRC proxy. Adds EIP-2612 `permit`: a holder approves a
/// spender by signing a message that anyone may submit, so the holder's account needs no gas to
/// approve. Every V2 rule (whitelist, pause, blacklist) still applies to the transfer itself:
/// a permit only sets an allowance.
/// @dev The permit state (nonces, the EIP-712 domain) lives in OpenZeppelin's own ERC-7201
/// namespaces, so the V1 and V2 layouts are untouched. The domain is set once through
/// `initializeV3`, normally passed as the call data of `upgradeToAndCall`; until then a permit's
/// domain has no name and wallets would sign for the wrong domain.
/// @custom:oz-upgrades-from contracts/LKRCV2.sol:LKRCV2
/// @custom:oz-upgrades-unsafe-allow missing-initializer
contract LKRCV3 is LKRCV2, ERC20PermitUpgradeable {
    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Sets up V3 after the upgrade: the EIP-712 domain, named after the token. Can only
    /// run once, and only from UPGRADER_ROLE.
    function initializeV3() external reinitializer(3) onlyRole(UPGRADER_ROLE) {
        __ERC20Permit_init(name());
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
}
