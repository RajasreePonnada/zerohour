// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ZeroHour} from "../src/ZeroHour.sol";
import {ChainlinkRandomness} from "../src/ChainlinkRandomness.sol";

/// @notice Deploys the randomness adapter and ZeroHour, then links them.
///         Settings come from environment variables; see .env.example.
///         After it runs, add the printed adapter address as a consumer on the
///         Chainlink VRF subscription, or the draw request will be refused.
///
///         Demo setup: when DEMO_SETTERS is set, the script also approves those
///         setters, publishes the demo blueprint, hands the board role to BOARD
///         and tops up DEMO_ACCOUNTS with a little test ETH for gas.
contract Deploy is Script {
    bytes32 internal constant SETTER_ROLE = keccak256("SETTER_ROLE");
    bytes32 internal constant ADMIN_ROLE = 0x00;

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
        address[] setters;
        address[] demoAccounts;
        uint256 demoFunding;
    }

    function run() external returns (ChainlinkRandomness randomness, ZeroHour zeroHour) {
        Config memory c = _config();
        bool demo = c.setters.length > 0;

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        if (c.board == address(0)) c.board = deployer;

        randomness = new ChainlinkRandomness(
            c.coordinator, c.subscriptionId, c.keyHash, c.confirmations, c.callbackGas, c.nativePayment
        );
        // In a demo setup the deployer starts as the board, so it can approve the
        // setters and publish the blueprint, and then hands the role over.
        zeroHour = new ZeroHour(
            demo ? deployer : c.board,
            randomness,
            c.releaseTime,
            c.endTime,
            c.durationMinutes,
            c.bankMultiple,
            c.keyWindow,
            c.flagThreshold
        );
        randomness.setConsumer(address(zeroHour));
        if (demo) _demoSetup(zeroHour, c, deployer);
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

        c.board = vm.envOr("BOARD", address(0)); // unset means the deploying wallet
        c.releaseTime = uint64(block.timestamp + vm.envOr("RELEASE_IN_SECONDS", uint256(3600)));
        c.endTime = c.releaseTime + uint64(vm.envOr("EXAM_SECONDS", uint256(600)));
        c.durationMinutes = uint32(vm.envOr("DURATION_MINUTES", uint256(12)));
        c.bankMultiple = uint16(vm.envOr("BANK_MULTIPLE", uint256(10)));
        c.keyWindow = uint32(vm.envOr("KEY_WINDOW_SECONDS", uint256(120)));
        c.flagThreshold = uint8(vm.envOr("FLAG_THRESHOLD", uint256(1)));

        c.setters = vm.envOr("DEMO_SETTERS", ",", new address[](0));
        c.demoAccounts = vm.envOr("DEMO_ACCOUNTS", ",", new address[](0));
        c.demoFunding = vm.envOr("DEMO_FUNDING_WEI", uint256(0.005 ether));
    }

    function _demoSetup(ZeroHour zeroHour, Config memory c, address deployer) internal {
        for (uint256 i = 0; i < c.setters.length; i++) {
            zeroHour.grantRole(SETTER_ROLE, c.setters[i]);
        }
        zeroHour.setBlueprint(_demoBlueprint());
        if (c.board != deployer) {
            zeroHour.grantRole(ADMIN_ROLE, c.board);
            zeroHour.renounceRole(ADMIN_ROLE, deployer);
        }
        _topUp(c.demoAccounts, c.demoFunding);
    }

    /// @notice Tops up the demo accounts without deploying anything:
    ///         forge script script/Deploy.s.sol --sig "fund()" ...
    function fund() external {
        address[] memory accounts = vm.envOr("DEMO_ACCOUNTS", ",", new address[](0));
        require(accounts.length > 0, "DEMO_ACCOUNTS is not set");
        vm.startBroadcast();
        _topUp(accounts, vm.envOr("DEMO_FUNDING_WEI", uint256(0.005 ether)));
        vm.stopBroadcast();
    }

    /// @dev Brings each account up to the target, skipping those already above
    ///      half of it, so repeat runs don't keep draining the deploy wallet.
    function _topUp(address[] memory accounts, uint256 target) internal {
        for (uint256 i = 0; i < accounts.length; i++) {
            address account = accounts[i];
            if (account.balance < target / 2) {
                payable(account).transfer(target - account.balance);
            }
        }
    }

    /// @dev The same demo paper as the local deployment: 2 easy, 3 medium and
    ///      1 hard question, one spare per box, 11.5 minutes of work.
    function _demoBlueprint() internal pure returns (ZeroHour.Box[] memory boxes) {
        boxes = new ZeroHour.Box[](3);
        boxes[0] = ZeroHour.Box({subject: "Physics", difficulty: 1, minutesX10: 10, pickCount: 2, spareCount: 1});
        boxes[1] = ZeroHour.Box({subject: "Physics", difficulty: 2, minutesX10: 20, pickCount: 3, spareCount: 1});
        boxes[2] = ZeroHour.Box({subject: "Physics", difficulty: 3, minutesX10: 35, pickCount: 1, spareCount: 1});
    }
}
