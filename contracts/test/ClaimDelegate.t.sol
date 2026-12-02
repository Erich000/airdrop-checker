// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "./Test.sol";
import {ClaimDelegate} from "../src/ClaimDelegate.sol";
import {MockToken} from "./mocks.sol";

contract ClaimDelegateTest is Test {
    ClaimDelegate internal impl;
    MockToken internal token;
    MockToken internal silentToken;
    MockToken internal lyingToken;

    address internal user = address(0xBEEF);
    address internal relayer = address(0xA11CE);
    address internal recipient = address(0xCAFE);

    function setUp() public {
        impl = new ClaimDelegate(recipient, relayer, false);
        // The delegate always runs in the EOA's context: put its code on the user.
        vm.etch(user, address(impl).code);
        token = new MockToken(false, false);
        silentToken = new MockToken(true, false);
        lyingToken = new MockToken(false, true);
    }

    function _list(MockToken a) private pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = address(a);
    }

    function testImmutablesAreBaked() public {
        assertEq(ClaimDelegate(payable(user)).RECIPIENT(), recipient);
        assertEq(ClaimDelegate(payable(user)).RELAYER(), relayer);
    }

    function testSweepMovesTokenAndEth() public {
        token.mint(user, 1_000 ether);
        vm.deal(user, 5 ether);

        vm.prank(relayer);
        ClaimDelegate(payable(user)).sweep(_list(token));

        assertEq(token.balanceOf(recipient), 1_000 ether);
        assertEq(token.balanceOf(user), 0);
        assertEq(recipient.balance, 5 ether);
        assertEq(user.balance, 0);
    }

    function testNonStandardTokenWithoutReturnValue() public {
        silentToken.mint(user, 42 ether);

        vm.prank(relayer);
        ClaimDelegate(payable(user)).sweep(_list(silentToken));

        assertEq(silentToken.balanceOf(recipient), 42 ether);
    }

    function testFalseReturningTokenDoesNotBlockEth() public {
        lyingToken.mint(user, 7 ether);
        vm.deal(user, 1 ether);

        vm.prank(relayer);
        ClaimDelegate(payable(user)).sweep(_list(lyingToken));

        // The mock moves the balance but reports false; ETH must still land.
        assertEq(lyingToken.balanceOf(recipient), 7 ether);
        assertEq(recipient.balance, 1 ether);
    }

    function testOnlyRelayer() public {
        token.mint(user, 1 ether);
        vm.prank(address(0xDEAD));
        vm.expectRevert(ClaimDelegate.NotRelayer.selector);
        ClaimDelegate(payable(user)).sweep(_list(token));
    }

    function testNothingReverts() public {
        address[] memory empty = new address[](0);
        vm.prank(relayer);
        vm.expectRevert(ClaimDelegate.Nothing.selector);
        ClaimDelegate(payable(user)).sweep(empty);
    }

    function testZeroAddressTokenIsSkipped() public {
        token.mint(user, 3 ether);
        address[] memory list = new address[](2);
        list[0] = address(0);
        list[1] = address(token);

        vm.prank(relayer);
        ClaimDelegate(payable(user)).sweep(list);

        assertEq(token.balanceOf(recipient), 3 ether);
    }

    function testAutoSweepOnReceive() public {
        ClaimDelegate autoImpl = new ClaimDelegate(recipient, relayer, true);
        address fresh = address(0xF00D);
        vm.etch(fresh, address(autoImpl).code);

        vm.deal(address(this), 1 ether);
        (bool ok, ) = fresh.call{value: 1 ether}("");
        assertTrue(ok);
        assertEq(recipient.balance, 1 ether);
    }

    function testNoAutoSweepKeepsEth() public {
        vm.deal(address(this), 1 ether);
        (bool ok, ) = user.call{value: 1 ether}("");
        assertTrue(ok);

        vm.prank(relayer);
        ClaimDelegate(payable(user)).sweepEth();

        assertEq(recipient.balance, 1 ether);
    }
}
