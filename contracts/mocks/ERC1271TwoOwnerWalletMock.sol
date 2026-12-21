// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @dev Test-only smart account with two owners: a signature is valid when it is the two owners'
/// 65 byte signatures of the hash, one after the other. Its signatures are 130 bytes long, like
/// those of a multi-owner Safe, so they do not fit in `v`, `r`, `s`.
contract ERC1271TwoOwnerWalletMock is IERC1271 {
    address public immutable FIRST;
    address public immutable SECOND;

    constructor(address first, address second) {
        FIRST = first;
        SECOND = second;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        if (signature.length != 130) return bytes4(0xffffffff);
        (address a, , ) = ECDSA.tryRecover(hash, signature[:65]);
        (address b, , ) = ECDSA.tryRecover(hash, signature[65:]);
        return a == FIRST && b == SECOND ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }
}
