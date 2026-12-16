// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {LKRC} from "../LKRC.sol";

/// @notice Test-only upgrade target. Shows the shape of a real V2: new state goes in its own
/// ERC-7201 namespace and is set up through a `reinitializer`.
/// @dev The parent initializers already ran when V1 was deployed, so the validator's
/// missing-initializer check does not apply to this upgrade-only contract.
/// @custom:oz-upgrades-from contracts/LKRC.sol:LKRC
/// @custom:oz-upgrades-unsafe-allow missing-initializer
contract LKRCV2Mock is LKRC {
    /// @custom:storage-location erc7201:lkrc.storage.LKRCV2Mock
    struct LKRCV2MockStorage {
        uint256 mintCap;
    }

    // keccak256(abi.encode(uint256(keccak256("lkrc.storage.LKRCV2Mock")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LKRC_V2_MOCK_STORAGE_LOCATION =
        0xf86382d140171b0c4efc096aec263e59b6690d36d877b267cfe86e9ecc761f00;

    function initializeV2(uint256 newMintCap) external reinitializer(2) onlyRole(UPGRADER_ROLE) {
        _getV2Storage().mintCap = newMintCap;
    }

    function mintCap() external view returns (uint256) {
        return _getV2Storage().mintCap;
    }

    function version() external pure returns (string memory) {
        return "2";
    }

    function _getV2Storage() private pure returns (LKRCV2MockStorage storage $) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            $.slot := LKRC_V2_MOCK_STORAGE_LOCATION
        }
    }
}
