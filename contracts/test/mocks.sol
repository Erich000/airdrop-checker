// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "./Test.sol";

/// Minimal ERC-20 used to prove the sweep moves balances and cannot be griefed.
contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public returnsNothing;
    bool public returnsFalse;

    constructor(bool _returnsNothing, bool _returnsFalse) {
        returnsNothing = _returnsNothing;
        returnsFalse = _returnsFalse;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        if (returnsNothing) {
            assembly {
                return(0, 0)
            }
        }
        return !returnsFalse;
    }
}

/// Stands in for the EOA: the delegate runs here, so `address(this)` is the user.
contract DelegateHarness {
    address public immutable RECIPIENT;
    address public immutable RELAYER;
    bool public immutable AUTO;

    constructor(address recipient, address relayer, bool autoSweep) {
        RECIPIENT = recipient;
        RELAYER = relayer;
        AUTO = autoSweep;
    }
}
