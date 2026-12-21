// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @title LKRCTimelock - the delay in front of LKRC and LKRCSpender upgrades
/// @notice Holds UPGRADER_ROLE on the token and the spender. An upgrade is proposed
/// (`schedule`), waits at least `minDelay`, and only then can be carried out (`execute`). In
/// between, anyone can see what is coming, holders can lower their allowances, and a canceller
/// can stop it (`cancel`).
/// @dev OpenZeppelin's TimelockController, unchanged, with no admin besides itself: its own
/// settings, the delay included, can only be changed through a delayed proposal. Proposers are
/// also cancellers.
contract LKRCTimelock is TimelockController {
    /// @param minDelay Seconds every proposal has to wait.
    /// @param proposers Accounts that may propose and cancel, such as the Safe.
    /// @param executors Accounts that may carry out a proposal once its delay has passed.
    constructor(
        uint256 minDelay,
        address[] memory proposers,
        address[] memory executors
    ) TimelockController(minDelay, proposers, executors, address(0)) {}
}
