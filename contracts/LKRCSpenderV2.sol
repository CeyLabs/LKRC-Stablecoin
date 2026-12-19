// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EIP712Upgradeable} from "@openzeppelin/contracts-upgradeable/utils/cryptography/EIP712Upgradeable.sol";
import {NoncesUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/NoncesUpgradeable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LKRCSpender} from "./LKRCSpender.sol";

/// @title LKRC Spender V2 - delegations by signature
/// @notice Second implementation of the LKRCSpender proxy. A holder can now create and revoke a
/// delegation by signing a message (EIP-712) that anyone may submit, so the holder's account
/// never needs gas. Together with the token's `permit` (LKRC V3) a holder can approve this
/// contract and delegate without sending a transaction: a relayer submits both signatures and
/// then spends as the delegation's executor. For a single payment the holder can skip the
/// delegation and sign the payment itself (`spendBySig`).
/// @dev A signature names every rule of the delegation, the holder's next nonce and a deadline.
/// The nonce is used up when it is accepted, so a signature works once, and the domain binds it
/// to this proxy on this chain. Everything V1 does is unchanged: `createDelegation`,
/// `revokeDelegation` and `spend` behave as before, and delegations made before the upgrade stay.
/// Signatures of smart accounts are accepted through ERC-1271.
/// @custom:oz-upgrades-from contracts/LKRCSpender.sol:LKRCSpender
/// @custom:oz-upgrades-unsafe-allow missing-initializer
contract LKRCSpenderV2 is LKRCSpender, EIP712Upgradeable, NoncesUpgradeable {
    using SafeERC20 for IERC20;

    // The EIP-712 type strings are long by nature.
    // solhint-disable gas-small-strings, max-line-length
    bytes32 public constant CREATE_DELEGATION_TYPEHASH = keccak256(
        "CreateDelegation(address owner,address executor,address payee,uint256 maxPerSpend,uint256 periodLimit,uint64 period,uint64 validUntil,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant REVOKE_DELEGATION_TYPEHASH = keccak256(
        "RevokeDelegation(address owner,uint256 id,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant SPEND_TYPEHASH = keccak256(
        "Spend(address owner,address to,uint256 amount,bytes32 paymentRef,uint256 nonce,uint256 deadline)"
    );
    // solhint-enable gas-small-strings, max-line-length

    /// @custom:storage-location erc7201:lkrc.storage.LKRCSpenderV2
    struct LKRCSpenderV2Storage {
        /// owner => paymentRef => already paid by `spendBySig`.
        mapping(address owner => mapping(bytes32 paymentRef => bool)) usedSigPaymentRefs;
    }

    // keccak256(abi.encode(uint256(keccak256("lkrc.storage.LKRCSpenderV2")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LKRC_SPENDER_V2_STORAGE_LOCATION =
        0x74617df664c16f5e6a77ddaaeca519915550de817852f085c482db720934a700;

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

    error SignatureExpired(uint256 deadline);
    error InvalidSignature(address owner);
    error SigPaymentRefAlreadyUsed(address owner, bytes32 paymentRef);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Sets up V2 after the upgrade: the EIP-712 domain. Can only run once, and only
    /// from UPGRADER_ROLE. Normally passed as the call data of `upgradeToAndCall`.
    function initializeV2() external reinitializer(2) onlyRole(UPGRADER_ROLE) {
        __EIP712_init("LKRCSpender", "1");
    }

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
    /// exactly this payment. Anyone may submit it, and no delegation is involved: the signature
    /// is the permission. The owner must have approved this contract on the token.
    /// @param paymentRef Optional id of the payment (an invoice or order id, for example). It is
    /// part of what the owner signs, and a non-zero paymentRef can be used only once per owner,
    /// so a payment signed a second time by mistake cannot be paid twice.
    /// @param deadline Unix time after which the signature is no longer accepted.
    function spendBySig(
        address owner,
        address to,
        uint256 amount,
        bytes32 paymentRef,
        uint256 deadline,
        bytes calldata signature
    ) external whenNotPaused {
        if (owner == address(0) || to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        bytes32 structHash = keccak256(
            abi.encode(SPEND_TYPEHASH, owner, to, amount, paymentRef, _useNonce(owner), deadline)
        );
        _checkSignature(owner, structHash, deadline, signature);

        if (paymentRef != bytes32(0)) {
            LKRCSpenderV2Storage storage $ = _getV2Storage();
            if ($.usedSigPaymentRefs[owner][paymentRef]) revert SigPaymentRefAlreadyUsed(owner, paymentRef);
            $.usedSigPaymentRefs[owner][paymentRef] = true;
        }

        emit SpentBySig(owner, to, _msgSender(), amount, paymentRef);
        _getStorage().token.safeTransferFrom(owner, to, amount);
    }

    /// @notice The EIP-712 domain separator signatures must be made for.
    // solhint-disable-next-line func-name-mixedcase
    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice True when `owner` has already paid `paymentRef` through `spendBySig`.
    function isSigPaymentRefUsed(address owner, bytes32 paymentRef) external view returns (bool) {
        return _getV2Storage().usedSigPaymentRefs[owner][paymentRef];
    }

    /// @notice The implementation version.
    function version() external pure returns (string memory) {
        return "2";
    }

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

    function _getV2Storage() private pure returns (LKRCSpenderV2Storage storage $) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            $.slot := LKRC_SPENDER_V2_STORAGE_LOCATION
        }
    }
}
