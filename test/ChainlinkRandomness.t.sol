// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {VRFConsumerBaseV2Plus} from "@chainlink/contracts/src/v0.8/vrf/dev/VRFConsumerBaseV2Plus.sol";
import {VRFV2PlusClient} from "@chainlink/contracts/src/v0.8/vrf/dev/libraries/VRFV2PlusClient.sol";
import {ZeroHour} from "../src/ZeroHour.sol";
import {ChainlinkRandomness} from "../src/ChainlinkRandomness.sol";

/// @dev Stand-in for the Chainlink VRF coordinator. It records the request and,
///      like the real one, answers through rawFulfillRandomWords.
contract MockCoordinator {
    uint256 public lastRequestId;
    address public lastConsumer;
    bytes32 public lastKeyHash;
    uint256 public lastSubId;
    uint16 public lastConfirmations;
    uint32 public lastCallbackGas;
    uint32 public lastNumWords;
    bytes public lastExtraArgs;

    function requestRandomWords(VRFV2PlusClient.RandomWordsRequest calldata req) external returns (uint256 requestId) {
        requestId = ++lastRequestId;
        lastConsumer = msg.sender;
        lastKeyHash = req.keyHash;
        lastSubId = req.subId;
        lastConfirmations = req.requestConfirmations;
        lastCallbackGas = req.callbackGasLimit;
        lastNumWords = req.numWords;
        lastExtraArgs = req.extraArgs;
    }

    function fulfill(uint256 requestId, uint256 seed) external {
        uint256[] memory words = new uint256[](1);
        words[0] = seed;
        VRFConsumerBaseV2Plus(lastConsumer).rawFulfillRandomWords(requestId, words);
    }
}

contract ChainlinkRandomnessTest is Test {
    bytes32 internal constant SETTER = keccak256("SETTER_ROLE");
    bytes32 internal constant KEY_HASH = 0x1770bdc7eec7771f7ba4ffd640f34260d7f095b79c92d34a5b2551d6f6cfd2be;
    uint256 internal constant SUB_ID = 12345;
    uint32 internal constant CALLBACK_GAS = 100_000;

    MockCoordinator internal coordinator;
    ChainlinkRandomness internal adapter;
    ZeroHour internal zh;

    address internal board = makeAddr("board");
    address internal setter = makeAddr("setter");
    address internal centre = makeAddr("centre");
    address internal stranger = makeAddr("stranger");

    uint64 internal releaseTime;
    uint64 internal endTime;

    function setUp() public {
        vm.warp(1_800_000_000);
        releaseTime = uint64(block.timestamp + 1 days);
        endTime = releaseTime + 3 hours;

        coordinator = new MockCoordinator();
        adapter = new ChainlinkRandomness(address(coordinator), SUB_ID, KEY_HASH, 1, CALLBACK_GAS, false);
        zh = new ZeroHour(board, adapter, releaseTime, endTime, 12, 10, 120, 1);
        adapter.setConsumer(address(zh));

        ZeroHour.Box[] memory boxes = new ZeroHour.Box[](3);
        boxes[0] = ZeroHour.Box({subject: "Physics", difficulty: 1, minutesX10: 10, pickCount: 2, spareCount: 1});
        boxes[1] = ZeroHour.Box({subject: "Physics", difficulty: 2, minutesX10: 20, pickCount: 3, spareCount: 1});
        boxes[2] = ZeroHour.Box({subject: "Physics", difficulty: 3, minutesX10: 35, pickCount: 1, spareCount: 1});

        vm.startPrank(board);
        zh.grantRole(SETTER, setter);
        zh.setBlueprint(boxes);
        zh.registerCentre(centre, hex"c1c1");
        vm.stopPrank();

        _fill(0, 20);
        _fill(1, 30);
        _fill(2, 10);

        vm.prank(board);
        zh.sealBank();
    }

    function _fill(uint16 box, uint256 count) internal {
        vm.startPrank(setter);
        for (uint256 i = 0; i < count; i++) {
            bytes memory ciphertext = abi.encodePacked("cipher-", box, "-", i);
            zh.submitQuestion(box, keccak256(abi.encodePacked("key-", box, "-", i)), "chapter", ciphertext);
        }
        vm.stopPrank();
    }

    function test_DrawRunsThroughTheAdapter() public {
        vm.warp(releaseTime);
        zh.requestDraw();

        assertEq(uint256(zh.phase()), uint256(ZeroHour.Phase.DrawRequested));
        assertEq(coordinator.lastConsumer(), address(adapter));
        assertEq(zh.drawRequestId(), coordinator.lastRequestId());

        coordinator.fulfill(zh.drawRequestId(), 777);
        assertEq(uint256(zh.phase()), uint256(ZeroHour.Phase.SeedReady));
        assertEq(zh.drawSeed(), 777);

        zh.drawPaper();
        assertEq(zh.getPaper().length, 6);
        assertTrue(zh.verifyDraw());
    }

    function test_RequestCarriesTheConfiguredSettings() public {
        vm.warp(releaseTime);
        zh.requestDraw();

        assertEq(coordinator.lastKeyHash(), KEY_HASH);
        assertEq(coordinator.lastSubId(), SUB_ID);
        assertEq(coordinator.lastConfirmations(), 1);
        assertEq(coordinator.lastCallbackGas(), CALLBACK_GAS);
        assertEq(coordinator.lastNumWords(), 1);
        assertEq(coordinator.lastExtraArgs(), abi.encodeWithSelector(bytes4(keccak256("VRF ExtraArgsV1")), false));
    }

    function test_CallbackFitsTheGasLimit() public {
        vm.warp(releaseTime);
        zh.requestDraw();
        uint256 requestId = zh.drawRequestId();

        uint256[] memory words = new uint256[](1);
        words[0] = 777;
        vm.prank(address(coordinator));
        uint256 before = gasleft();
        adapter.rawFulfillRandomWords(requestId, words);
        uint256 used = before - gasleft();

        assertLt(used, CALLBACK_GAS, "callback would run out of gas");
    }

    function test_RevertWhen_StrangerRequestsRandomness() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ChainlinkRandomness.NotConsumer.selector, stranger));
        adapter.requestRandomness();
    }

    function test_RevertWhen_RequestBeforeConsumerLinked() public {
        ChainlinkRandomness fresh =
            new ChainlinkRandomness(address(coordinator), SUB_ID, KEY_HASH, 1, CALLBACK_GAS, false);
        vm.expectRevert(abi.encodeWithSelector(ChainlinkRandomness.NotConsumer.selector, address(this)));
        fresh.requestRandomness();
    }

    function test_RevertWhen_ConsumerSetTwice() public {
        vm.expectRevert(ChainlinkRandomness.ConsumerAlreadySet.selector);
        adapter.setConsumer(stranger);
    }

    function test_RevertWhen_StrangerSetsConsumer() public {
        ChainlinkRandomness fresh =
            new ChainlinkRandomness(address(coordinator), SUB_ID, KEY_HASH, 1, CALLBACK_GAS, false);
        vm.prank(stranger);
        vm.expectRevert(bytes("Only callable by owner"));
        fresh.setConsumer(stranger);
    }

    function test_RevertWhen_StrangerDeliversSeed() public {
        vm.warp(releaseTime);
        zh.requestDraw();
        uint256 requestId = zh.drawRequestId();
        uint256[] memory words = new uint256[](1);
        words[0] = 1;

        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                VRFConsumerBaseV2Plus.OnlyCoordinatorCanFulfill.selector, stranger, address(coordinator)
            )
        );
        adapter.rawFulfillRandomWords(requestId, words);
    }

    function test_RevertWhen_BadConfig() public {
        vm.expectRevert(ChainlinkRandomness.BadConfig.selector);
        new ChainlinkRandomness(address(coordinator), 0, KEY_HASH, 1, CALLBACK_GAS, false);
        vm.expectRevert(VRFConsumerBaseV2Plus.ZeroAddress.selector);
        new ChainlinkRandomness(address(0), SUB_ID, KEY_HASH, 1, CALLBACK_GAS, false);
    }
}
