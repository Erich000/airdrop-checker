// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Minimal cheatcode surface — avoids pulling forge-std into a static-site repo.
interface Vm {
    function etch(address target, bytes calldata newRuntimeBytecode) external;
    function prank(address msgSender) external;
    function startPrank(address msgSender) external;
    function stopPrank() external;
    function deal(address who, uint256 newBalance) external;
    function expectRevert(bytes4 selector) external;
    function expectRevert() external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData) external;
    function assume(bool condition) external;
}

abstract contract Test {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function assertEq(uint256 a, uint256 b) internal pure {
        require(a == b, "assertEq uint");
    }

    function assertEq(address a, address b) internal pure {
        require(a == b, "assertEq address");
    }

    function assertTrue(bool a) internal pure {
        require(a, "assertTrue");
    }

    function assertFalse(bool a) internal pure {
        require(!a, "assertFalse");
    }
}
