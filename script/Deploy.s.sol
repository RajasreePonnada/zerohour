// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ZeroHour} from "../src/ZeroHour.sol";
import {ChainlinkRandomness} from "../src/ChainlinkRandomness.sol";

/// @notice Deploys the randomness adapter and ZeroHour, then links them.
///         Settings come from environment variables; see .env.example.
///         After it runs, add the printed adapter address as a consumer on the
///         Chainlink VRF subscription, or the draw request will be refused.
contract Deploy is Script {
    struct Config {
        address coordinator;
        uint256 subscriptionId;
        bytes32 keyHash;
        uint16 confirmations;
        uint32 callbackGas;
        bool nativePayment;
        address board;
        uint64 releaseTime;
        uint64 endTime;
        uint32 durationMinutes;
        uint16 bankMultiple;
        uint32 keyWindow;
        uint8 flagThreshold;
    }

    function run() external returns (ChainlinkRandomness randomness, ZeroHour zeroHour) {
        Config memory c = _config();

        vm.startBroadcast();
        randomness = new ChainlinkRandomness(
            c.coordinator, c.subscriptionId, c.keyHash, c.confirmations, c.callbackGas, c.nativePayment
        );
        zeroHour = new ZeroHour(
            c.board,
            randomness,
            c.releaseTime,
            c.endTime,
            c.durationMinutes,
            c.bankMultiple,
            c.keyWindow,
            c.flagThreshold
        );
        randomness.setConsumer(address(zeroHour));
        vm.stopBroadcast();

        console2.log("ChainlinkRandomness (add as VRF consumer):", address(randomness));
        console2.log("ZeroHour:", address(zeroHour));
        console2.log("Board:", c.board);
        console2.log("Release time (unix):", c.releaseTime);
        console2.log("End time (unix):", c.endTime);
    }

    function _config() internal view returns (Config memory c) {
        c.coordinator = vm.envAddress("VRF_COORDINATOR");
        c.subscriptionId = vm.envUint("VRF_SUBSCRIPTION_ID");
        c.keyHash = vm.envBytes32("VRF_KEY_HASH");
        c.confirmations = uint16(vm.envOr("VRF_CONFIRMATIONS", uint256(1)));
        c.callbackGas = uint32(vm.envOr("VRF_CALLBACK_GAS", uint256(100_000)));
        c.nativePayment = vm.envOr("VRF_NATIVE_PAYMENT", false);

        c.board = vm.envOr("BOARD", msg.sender);
        c.releaseTime = uint64(block.timestamp + vm.envOr("RELEASE_IN_SECONDS", uint256(3600)));
        c.endTime = c.releaseTime + uint64(vm.envOr("EXAM_SECONDS", uint256(600)));
        c.durationMinutes = uint32(vm.envOr("DURATION_MINUTES", uint256(12)));
        c.bankMultiple = uint16(vm.envOr("BANK_MULTIPLE", uint256(10)));
        c.keyWindow = uint32(vm.envOr("KEY_WINDOW_SECONDS", uint256(120)));
        c.flagThreshold = uint8(vm.envOr("FLAG_THRESHOLD", uint256(1)));
    }
}
