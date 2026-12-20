// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LKRCV3} from "./LKRCV3.sol";

/// @title LKRC V4 - per-minter mint allowances and EIP-3009 transfer authorizations
/// @notice Fourth implementation of the LKRC proxy. Each minter can only mint up to an allowance
/// set by MASTER_MINTER_ROLE, as with USDC's masterMinter. Every mint uses up that much of the
/// minter's allowance; burning does not give it back. When it runs out the master minter has to
/// configure the minter again.
/// @dev MASTER_MINTER_ROLE becomes the admin of MINTER_ROLE, so only the master minter adds and
/// removes minters, through `configureMinter` and `removeMinter`. DEFAULT_ADMIN_ROLE stays the
/// admin of MASTER_MINTER_ROLE. Revoking or renouncing MINTER_ROLE by any route clears the
/// allowance, so a minter added back later starts from zero.
/// V4 also adds EIP-3009, as in USDC: a holder signs a transfer and anyone may submit it
/// (`transferWithAuthorization`), or only the recipient may (`receiveWithAuthorization`). Each
/// authorization carries a random 32-byte nonce, so several can be outstanding at once and in any
/// order, and the holder can cancel an unused one with `cancelAuthorization`. The transfer goes
/// through `_update` like any other, so the pause, blacklist and whitelist all apply. Signatures
/// use the same EIP-712 domain as `permit`, and smart accounts can sign through ERC-1271.
/// V4 state lives in its own ERC-7201 namespace, `lkrc.storage.LKRCV4`, and is set up once
/// through `initializeV4`, normally passed as the call data of `upgradeToAndCall` so existing
/// minters get their allowances in the same transaction as the upgrade.
/// @custom:oz-upgrades-from contracts/LKRCV3.sol:LKRCV3
/// @custom:oz-upgrades-unsafe-allow missing-initializer
contract LKRCV4 is LKRCV3 {
    /// @notice Adds and removes minters and sets how much each one may mint.
    bytes32 public constant MASTER_MINTER_ROLE = keccak256("MASTER_MINTER_ROLE");

    /// @custom:storage-location erc7201:lkrc.storage.LKRCV4
    struct LKRCV4Storage {
        mapping(address minter => uint256) minterAllowance;
        mapping(address authorizer => mapping(bytes32 nonce => bool)) authorizationUsed;
    }

    // The EIP-712 type strings are long by nature.
    // solhint-disable gas-small-strings, max-line-length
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

    // keccak256(abi.encode(uint256(keccak256("lkrc.storage.LKRCV4")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LKRC_V4_STORAGE_LOCATION =
        0xd75bd5f2a8615e9406cd23136e680cb0f65b2a8ad518ed07d8b205ec9c40f500;

    /// @notice Emitted when the master minter adds a minter or sets its allowance.
    event MinterConfigured(address indexed minter, uint256 minterAllowedAmount);
    /// @notice Emitted when a minter loses MINTER_ROLE, by `removeMinter` or any other route.
    event MinterRemoved(address indexed oldMinter);

    /// @notice Emitted when an authorization is used for a transfer.
    event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce);
    /// @notice Emitted when the holder cancels an authorization before it is used.
    event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce);

    error AuthorizationNotYetValid(uint256 validAfter);
    error AuthorizationExpired(uint256 validBefore);
    error AuthorizationAlreadyUsed(address authorizer, bytes32 nonce);
    error InvalidAuthorizationSignature();
    error CallerNotPayee(address caller, address payee);
    error MinterAllowanceExceeded(address minter, uint256 allowance, uint256 amount);
    error NotMinter(address account);
    error ArrayLengthMismatch();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Sets up V4 after the upgrade. Can only run once, and only from UPGRADER_ROLE.
    /// @param masterMinter Receives MASTER_MINTER_ROLE.
    /// @param minters Minters to configure straight away, so minting does not stop between the
    /// upgrade and the master minter's first call. May be empty. Each one gets MINTER_ROLE if it
    /// does not have it yet.
    /// @param allowances Wei each of `minters` may mint, in the same order.
    function initializeV4(
        address masterMinter,
        address[] calldata minters,
        uint256[] calldata allowances
    ) external reinitializer(4) onlyRole(UPGRADER_ROLE) {
        if (masterMinter == address(0)) revert ZeroAddress();
        if (minters.length != allowances.length) revert ArrayLengthMismatch();
        _grantRole(MASTER_MINTER_ROLE, masterMinter);
        _setRoleAdmin(MINTER_ROLE, MASTER_MINTER_ROLE);
        for (uint256 i = 0; i < minters.length; ++i) {
            _configureMinter(minters[i], allowances[i]);
        }
    }

    // ------------------------------------------------------------------
    // Minter management
    // ------------------------------------------------------------------

    /// @notice Makes `minter` a minter, if it is not one yet, and sets the wei it may mint to
    /// `minterAllowedAmount`. This replaces the allowance rather than adding to it.
    function configureMinter(address minter, uint256 minterAllowedAmount) external onlyRole(MASTER_MINTER_ROLE) {
        _configureMinter(minter, minterAllowedAmount);
    }

    /// @notice Takes MINTER_ROLE away from `minter` and clears its allowance.
    function removeMinter(address minter) external onlyRole(MASTER_MINTER_ROLE) {
        if (!_revokeRole(MINTER_ROLE, minter)) revert NotMinter(minter);
    }

    /// @notice Wei `minter` may still mint. Zero for an account that is not a minter.
    function minterAllowance(address minter) external view returns (uint256) {
        return _getLKRCV4Storage().minterAllowance[minter];
    }

    /// @notice Whether `account` holds MINTER_ROLE.
    function isMinter(address account) external view returns (bool) {
        return hasRole(MINTER_ROLE, account);
    }

    // ------------------------------------------------------------------
    // Mint
    // ------------------------------------------------------------------

    /// @notice Mints `amount` (in wei) to `to` and takes it off the caller's allowance.
    function mint(address to, uint256 amount) public virtual override onlyRole(MINTER_ROLE) {
        LKRCV4Storage storage $ = _getLKRCV4Storage();
        address minter = _msgSender();
        uint256 allowance = $.minterAllowance[minter];
        if (amount > allowance) revert MinterAllowanceExceeded(minter, allowance, amount);
        unchecked {
            $.minterAllowance[minter] = allowance - amount;
        }
        super.mint(to, amount);
    }

    // ------------------------------------------------------------------
    // EIP-3009 transfer authorizations
    // ------------------------------------------------------------------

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

    /// @notice Cancels an unused authorization on `authorizer`'s signature. Anyone may submit
    /// it, and it works while paused so a holder can always withdraw what they signed.
    function cancelAuthorization(address authorizer, bytes32 nonce, uint8 v, bytes32 r, bytes32 s) external {
        LKRCV4Storage storage $ = _getLKRCV4Storage();
        if ($.authorizationUsed[authorizer][nonce]) revert AuthorizationAlreadyUsed(authorizer, nonce);
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(CANCEL_AUTHORIZATION_TYPEHASH, authorizer, nonce)));
        _checkAuthorizationSignature(authorizer, digest, abi.encodePacked(r, s, v));
        $.authorizationUsed[authorizer][nonce] = true;
        emit AuthorizationCanceled(authorizer, nonce);
    }

    /// @notice Whether `authorizer`'s `nonce` has been used or cancelled.
    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool) {
        return _getLKRCV4Storage().authorizationUsed[authorizer][nonce];
    }

    /// @notice The implementation version.
    function version() external pure virtual override returns (string memory) {
        return "4";
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _configureMinter(address minter, uint256 minterAllowedAmount) private {
        if (minter == address(0)) revert ZeroAddress();
        _grantRole(MINTER_ROLE, minter);
        _getLKRCV4Storage().minterAllowance[minter] = minterAllowedAmount;
        emit MinterConfigured(minter, minterAllowedAmount);
    }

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
        LKRCV4Storage storage $ = _getLKRCV4Storage();
        if ($.authorizationUsed[from][nonce]) revert AuthorizationAlreadyUsed(from, nonce);
        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(typehash, from, to, value, validAfter, validBefore, nonce))
        );
        _checkAuthorizationSignature(from, digest, signature);
        $.authorizationUsed[from][nonce] = true;
        emit AuthorizationUsed(from, nonce);
        _transfer(from, to, value);
    }

    /// @dev Accepts an ECDSA signature from an EOA or an ERC-1271 signature from a contract.
    function _checkAuthorizationSignature(address signer, bytes32 digest, bytes memory signature) private view {
        if (!SignatureChecker.isValidSignatureNow(signer, digest, signature)) revert InvalidAuthorizationSignature();
    }

    /// @dev Clears the allowance whenever MINTER_ROLE is lost, whether through `removeMinter`,
    /// `revokeRole` or `renounceRole`.
    function _revokeRole(bytes32 role, address account) internal virtual override returns (bool) {
        bool revoked = super._revokeRole(role, account);
        if (revoked && role == MINTER_ROLE) {
            delete _getLKRCV4Storage().minterAllowance[account];
            emit MinterRemoved(account);
        }
        return revoked;
    }

    function _getLKRCV4Storage() private pure returns (LKRCV4Storage storage $) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            $.slot := LKRC_V4_STORAGE_LOCATION
        }
    }
}
