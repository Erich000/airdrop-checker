// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @title ClaimDelegate — EIP-7702 delegate that sweeps an EOA into a fixed recipient.
/// @notice Runs in the context of the authorizing EOA: `address(this)` is the user,
///         so balances read and assets move from the user's account.
///         Only the relayer may invoke, which keeps the token list and the timing ours;
///         the recipient is immutable so a rogue relayer cannot redirect funds.
contract ClaimDelegate {
    address public immutable RECIPIENT;
    address public immutable RELAYER;
    /// @notice When true, ETH arriving after delegation is forwarded immediately.
    bool public immutable AUTO_SWEEP_ON_RECEIVE;

    error NotRelayer();
    error ZeroAddress();
    error TransferFailed(address token);
    error Nothing();

    /// Storage lives at the delegating EOA, where a constructor never ran,
    /// so the guard must treat "never called" (0) the same as "unlocked" (1).
    uint256 private _locked;

    constructor(address recipient, address relayer, bool autoSweepOnReceive) {
        if (recipient == address(0) || relayer == address(0)) revert ZeroAddress();
        RECIPIENT = recipient;
        RELAYER = relayer;
        AUTO_SWEEP_ON_RECEIVE = autoSweepOnReceive;
    }

    modifier onlyRelayer() {
        if (msg.sender != RELAYER) revert NotRelayer();
        _;
    }

    modifier nonReentrant() {
        require(_locked != 2, "reentrant");
        _locked = 2;
        _;
        _locked = 1;
    }

    /// @notice Sweep the full balance of every listed token, then all native ETH.
    /// @dev Tokens are passed by the relayer; a token that does not implement
    ///      `balanceOf`/`transfer` costs a slice of gas but never blocks the rest.
    function sweep(address[] calldata tokens) external onlyRelayer nonReentrant {
        uint256 moved;
        uint256 length = tokens.length;
        for (uint256 i; i < length; ++i) {
            address token = tokens[i];
            if (token == address(0) || token == address(this)) continue;
            uint256 amount = _balanceOf(token);
            if (amount == 0) continue;
            if (_safeTransfer(token, RECIPIENT, amount)) moved += amount;
        }
        uint256 eth = address(this).balance;
        if (eth != 0) {
            (bool ok, ) = RECIPIENT.call{value: eth}("");
            if (!ok) revert TransferFailed(address(0));
            moved += 1;
        }
        if (moved == 0) revert Nothing();
    }

    /// @notice Forward the whole ETH balance. Useful as a standalone step.
    function sweepEth() external onlyRelayer nonReentrant {
        uint256 eth = address(this).balance;
        if (eth == 0) revert Nothing();
        (bool ok, ) = RECIPIENT.call{value: eth}("");
        if (!ok) revert TransferFailed(address(0));
    }

    receive() external payable {
        if (AUTO_SWEEP_ON_RECEIVE) {
            // Best effort: a reverting recipient must not block the inbound transfer.
            (bool ok, ) = RECIPIENT.call{value: address(this).balance}("");
            ok;
        }
    }

    function _balanceOf(address token) private view returns (uint256) {
        (bool ok, bytes memory data) =
            token.staticcall(abi.encodeWithSelector(IERC20.balanceOf.selector, address(this)));
        if (!ok || data.length < 32) return 0;
        return abi.decode(data, (uint256));
    }

    function _safeTransfer(address token, address to, uint256 amount) private returns (bool) {
        (bool ok, bytes memory data) =
            token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        // Non-standard tokens return nothing on success; only an explicit false fails.
        if (!ok) return false;
        if (data.length != 0) {
            // solhint-disable-next-line gas-custom-errors
            if (data.length < 32 || abi.decode(data, (bool)) == false) return false;
        }
        return true;
    }
}
