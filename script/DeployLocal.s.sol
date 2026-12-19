// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ZeroHour} from "../src/ZeroHour.sol";
import {MockRandomness} from "../src/mocks/MockRandomness.sol";

/// @notice Local demo deployment for an anvil chain. Uses the stand-in
///         randomness source and anvil's well-known test accounts:
///         account 0 is the board, accounts 1 and 2 are setters. It also
///         publishes the demo blueprint (2 easy, 3 medium, 1 hard, one spare
///         per box). Centres are registered afterwards from the app, because
///         their public keys are derived there.
///
///         Never run this against a real network.
contract DeployLocal is Script {
    string internal constant ANVIL_MNEMONIC = "test test test test test test test test test test test junk";
    bytes32 internal constant SETTER_ROLE = keccak256("SETTER_ROLE");

    function run() external returns (MockRandomness randomness, ZeroHour zeroHour) {
        require(block.chainid == 31337, "DeployLocal is for the local anvil chain only");

        uint64 releaseTime = uint64(block.timestamp + vm.envOr("RELEASE_IN_SECONDS", uint256(3600)));
        uint64 endTime = releaseTime + uint64(vm.envOr("EXAM_SECONDS", uint256(300)));
        address setterA = vm.addr(vm.deriveKey(ANVIL_MNEMONIC, 1));
        address setterB = vm.addr(vm.deriveKey(ANVIL_MNEMONIC, 2));

        vm.startBroadcast();
        randomness = new MockRandomness();
        zeroHour = new ZeroHour(msg.sender, randomness, releaseTime, endTime, 12, 10, 120, 1);
        zeroHour.grantRole(SETTER_ROLE, setterA);
        zeroHour.grantRole(SETTER_ROLE, setterB);
        zeroHour.setBlueprint(_blueprint());
        vm.stopBroadcast();

        console2.log("MockRandomness:", address(randomness));
        console2.log("ZeroHour:", address(zeroHour));
        console2.log("Board:", msg.sender);
        console2.log("Setter A:", setterA);
        console2.log("Setter B:", setterB);
        console2.log("Release time (unix):", releaseTime);
        console2.log("End time (unix):", endTime);
    }

    function _blueprint() internal pure returns (ZeroHour.Box[] memory boxes) {
        boxes = new ZeroHour.Box[](3);
        boxes[0] = ZeroHour.Box({subject: "Physics", difficulty: 1, minutesX10: 10, pickCount: 2, spareCount: 1});
        boxes[1] = ZeroHour.Box({subject: "Physics", difficulty: 2, minutesX10: 20, pickCount: 3, spareCount: 1});
        boxes[2] = ZeroHour.Box({subject: "Physics", difficulty: 3, minutesX10: 35, pickCount: 1, spareCount: 1});
    }
}
