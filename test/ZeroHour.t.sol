// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {ZeroHour} from "../src/ZeroHour.sol";
import {MockRandomness} from "../src/mocks/MockRandomness.sol";

contract ZeroHourTest is Test {
    bytes32 internal constant ADMIN = 0x00;
    bytes32 internal constant SETTER = keccak256("SETTER_ROLE");

    uint16 internal constant EASY = 0;
    uint16 internal constant MEDIUM = 1;
    uint16 internal constant HARD = 2;

    uint32 internal constant DURATION_MINUTES = 12;
    uint16 internal constant BANK_MULTIPLE = 10;
    uint32 internal constant KEY_WINDOW = 120;

    ZeroHour internal zh;
    MockRandomness internal rng;

    address internal board = makeAddr("board");
    address internal setterA = makeAddr("setterA");
    address internal setterB = makeAddr("setterB");
    address internal centre1 = makeAddr("centre1");
    address internal centre2 = makeAddr("centre2");
    address internal stranger = makeAddr("stranger");

    uint64 internal releaseTime;
    uint64 internal endTime;

    mapping(uint32 id => bytes key) internal keyOf;
    mapping(uint32 id => bytes ciphertext) internal cipherOf;
    uint256 internal nonce;

    // ------------------------------------------------------------ helpers

    function setUp() public {
        vm.warp(1_800_000_000);
        releaseTime = uint64(block.timestamp + 1 days);
        endTime = releaseTime + 3 hours;
        rng = new MockRandomness();
        zh = _deploy(1);
        _prepare(zh);
    }

    function _deploy(uint8 flagThreshold) internal returns (ZeroHour z) {
        z = new ZeroHour(board, rng, releaseTime, endTime, DURATION_MINUTES, BANK_MULTIPLE, KEY_WINDOW, flagThreshold);
    }

    /// 2 easy (1 min), 3 medium (2 min), 1 hard (3.5 min) = 11.5 min, one spare per box.
    function _blueprint() internal pure returns (ZeroHour.Box[] memory boxes) {
        boxes = new ZeroHour.Box[](3);
        boxes[0] = ZeroHour.Box({subject: "Physics", difficulty: 1, minutesX10: 10, pickCount: 2, spareCount: 1});
        boxes[1] = ZeroHour.Box({subject: "Physics", difficulty: 2, minutesX10: 20, pickCount: 3, spareCount: 1});
        boxes[2] = ZeroHour.Box({subject: "Physics", difficulty: 3, minutesX10: 35, pickCount: 1, spareCount: 1});
    }

    /// Roles, blueprint and two centres; no questions yet.
    function _prepare(ZeroHour z) internal {
        vm.startPrank(board);
        z.grantRole(SETTER, setterA);
        z.grantRole(SETTER, setterB);
        z.setBlueprint(_blueprint());
        z.registerCentre(centre1, hex"c1c1");
        z.registerCentre(centre2, hex"c2c2");
        vm.stopPrank();
    }

    function _submit(ZeroHour z, address setter, uint16 box) internal returns (uint32 id) {
        nonce++;
        bytes memory key = abi.encodePacked("key-", nonce);
        bytes memory ciphertext = abi.encodePacked("cipher-", nonce);
        vm.prank(setter);
        id = z.submitQuestion(box, keccak256(key), "Rotational motion", ciphertext);
        if (address(z) == address(zh)) {
            keyOf[id] = key;
            cipherOf[id] = ciphertext;
        }
    }

    function _fillBox(ZeroHour z, uint16 box, uint256 count) internal {
        for (uint256 i = 0; i < count; i++) {
            _submit(z, i % 2 == 0 ? setterA : setterB, box);
        }
    }

    /// 20 easy, 30 medium, 10 hard: ten times the paper.
    function _fillBank(ZeroHour z) internal {
        _fillBox(z, EASY, 20);
        _fillBox(z, MEDIUM, 30);
        _fillBox(z, HARD, 10);
    }

    function _seal(ZeroHour z) internal {
        vm.prank(board);
        z.sealBank();
    }

    function _draw(ZeroHour z, uint256 seed) internal {
        vm.warp(releaseTime);
        z.requestDraw();
        rng.fulfill(z.drawRequestId(), seed);
        z.drawPaper();
    }

    function _ready(uint256 seed) internal {
        _fillBank(zh);
        _seal(zh);
        _draw(zh, seed);
    }

    function _lockedKeys() internal pure returns (bytes[] memory locked) {
        locked = new bytes[](2);
        locked[0] = hex"aa01";
        locked[1] = hex"aa02";
    }

    function _postKeys(uint32 id) internal {
        vm.prank(zh.getQuestion(id).setter);
        zh.postLockedKeys(id, _lockedKeys());
    }

    function _unauthorized(address who, bytes32 role) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, who, role);
    }

    function _wrongPhase(ZeroHour.Phase expected, ZeroHour.Phase actual) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(ZeroHour.WrongPhase.selector, expected, actual);
    }

    /// A banked question that was neither picked nor drawn as a spare.
    function _unpicked() internal view returns (uint32) {
        for (uint32 id = 0; id < zh.questionCount(); id++) {
            if (zh.getQuestion(id).status == ZeroHour.QStatus.Banked) return id;
        }
        revert("no banked question");
    }

    // ------------------------------------------------------ full lifecycle

    function test_FullLifecycle() public {
        _ready(42);

        assertEq(uint256(zh.phase()), uint256(ZeroHour.Phase.Drawn));
        uint32[] memory paper = zh.getPaper();
        assertEq(paper.length, 6);
        assertTrue(zh.verifyDraw());

        for (uint256 i = 0; i < paper.length; i++) {
            _postKeys(paper[i]);
        }

        vm.warp(endTime);
        for (uint256 i = 0; i < paper.length; i++) {
            uint32 id = paper[i];
            assertTrue(zh.verifyQuestion(id, cipherOf[id], keyOf[id]));
            zh.revealKey(id, keyOf[id]);
        }
        assertTrue(zh.isFullyRevealed());
        assertEq(zh.revealedCount(), 6);
    }

    /// forge-config: default.fuzz.runs = 64
    function testFuzz_DrawFollowsBlueprint(uint256 seed) public {
        _ready(seed);

        uint32[] memory paper = zh.getPaper();
        assertEq(paper.length, 6);
        uint256[3] memory perBox;
        for (uint256 i = 0; i < paper.length; i++) {
            ZeroHour.Question memory q = zh.getQuestion(paper[i]);
            assertEq(uint256(q.status), uint256(ZeroHour.QStatus.Picked));
            perBox[q.box]++;
            for (uint256 j = i + 1; j < paper.length; j++) {
                assertTrue(paper[i] != paper[j], "duplicate question on paper");
            }
        }
        assertEq(perBox[EASY], 2);
        assertEq(perBox[MEDIUM], 3);
        assertEq(perBox[HARD], 1);
        assertEq(zh.getDrawn(EASY).length, 3);
        assertEq(zh.getDrawn(MEDIUM).length, 4);
        assertEq(zh.getDrawn(HARD).length, 2);
        assertTrue(zh.verifyDraw());
    }

    function test_SameSeedSamePaper_DifferentSeedDifferentPaper() public {
        ZeroHour other = _deploy(1);
        _prepare(other);
        ZeroHour third = _deploy(1);
        _prepare(third);

        _fillBank(zh);
        _fillBank(other);
        _fillBank(third);
        _seal(zh);
        _seal(other);
        _seal(third);

        _draw(zh, 7);
        _draw(other, 7);
        _draw(third, 8);

        assertEq(zh.paperDigest(), other.paperDigest());
        assertTrue(zh.paperDigest() != third.paperDigest());
    }

    // --------------------------------------------------------------- setup

    function test_RevertWhen_BlueprintSetTwice() public {
        vm.prank(board);
        vm.expectRevert(ZeroHour.BlueprintAlreadySet.selector);
        zh.setBlueprint(_blueprint());
    }

    function test_RevertWhen_BlueprintLongerThanExam() public {
        ZeroHour z = _deploy(1);
        ZeroHour.Box[] memory boxes = _blueprint();
        boxes[2].pickCount = 2; // 11.5 + 3.5 = 15 minutes, exam is 12
        vm.prank(board);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.BlueprintExceedsDuration.selector, 150, 120));
        z.setBlueprint(boxes);
    }

    function test_RevertWhen_StrangerSetsBlueprint() public {
        ZeroHour z = _deploy(1);
        ZeroHour.Box[] memory boxes = _blueprint();
        vm.prank(stranger);
        vm.expectRevert(_unauthorized(stranger, ADMIN));
        z.setBlueprint(boxes);
    }

    function test_RevertWhen_NonSetterSubmits() public {
        vm.prank(stranger);
        vm.expectRevert(_unauthorized(stranger, SETTER));
        zh.submitQuestion(EASY, keccak256("k"), "chapter", "cipher");
    }

    function test_RevertWhen_SubmitBeforeBlueprint() public {
        ZeroHour z = _deploy(1);
        vm.prank(board);
        z.grantRole(SETTER, setterA);
        vm.prank(setterA);
        vm.expectRevert(ZeroHour.BlueprintNotSet.selector);
        z.submitQuestion(EASY, keccak256("k"), "chapter", "cipher");
    }

    function test_RevertWhen_UnknownBox() public {
        vm.prank(setterA);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.UnknownBox.selector, uint16(3)));
        zh.submitQuestion(3, keccak256("k"), "chapter", "cipher");
    }

    function test_RevertWhen_DuplicateQuestion() public {
        vm.prank(setterA);
        zh.submitQuestion(EASY, keccak256("k"), "chapter", "cipher");
        vm.prank(setterB);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.DuplicateQuestion.selector, keccak256("cipher")));
        zh.submitQuestion(EASY, keccak256("k2"), "chapter", "cipher");
    }

    function test_RevertWhen_EmptyCiphertext() public {
        vm.prank(setterA);
        vm.expectRevert(ZeroHour.EmptyCiphertext.selector);
        zh.submitQuestion(EASY, keccak256("k"), "chapter", "");
    }

    function test_RevertWhen_CentreRegisteredTwice() public {
        vm.prank(board);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.CentreAlreadyRegistered.selector, centre1));
        zh.registerCentre(centre1, hex"c1c1");
    }

    // ------------------------------------------------------------- sealing

    function test_RevertWhen_StrangerSeals() public {
        _fillBank(zh);
        vm.prank(stranger);
        vm.expectRevert(_unauthorized(stranger, ADMIN));
        zh.sealBank();
    }

    function test_RevertWhen_BoxTooSmall() public {
        _fillBox(zh, EASY, 20);
        _fillBox(zh, MEDIUM, 30);
        _fillBox(zh, HARD, 9); // needs 10
        vm.prank(board);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.BoxTooSmall.selector, HARD, 9, 10));
        zh.sealBank();
    }

    function test_RevertWhen_SealWithoutCentres() public {
        ZeroHour z = _deploy(1);
        vm.startPrank(board);
        z.grantRole(SETTER, setterA);
        z.grantRole(SETTER, setterB);
        z.setBlueprint(_blueprint());
        vm.stopPrank();
        _fillBank(z);
        vm.prank(board);
        vm.expectRevert(ZeroHour.NoCentres.selector);
        z.sealBank();
    }

    function test_RevertWhen_SealAfterReleaseTime() public {
        _fillBank(zh);
        vm.warp(releaseTime);
        vm.prank(board);
        vm.expectRevert(ZeroHour.SealTooLate.selector);
        zh.sealBank();
    }

    function test_NothingChangesAfterSealing() public {
        _fillBank(zh);
        _seal(zh);
        bytes32 digest = zh.bankDigest();
        assertTrue(digest != bytes32(0));

        bytes memory wrong = _wrongPhase(ZeroHour.Phase.Setup, ZeroHour.Phase.Sealed);

        vm.prank(setterA);
        vm.expectRevert(wrong);
        zh.submitQuestion(EASY, keccak256("late"), "chapter", "late cipher");

        vm.prank(board);
        vm.expectRevert(wrong);
        zh.registerCentre(stranger, hex"dead");

        vm.prank(board);
        vm.expectRevert(wrong);
        zh.setBlueprint(_blueprint());

        vm.prank(board);
        vm.expectRevert(wrong);
        zh.sealBank();

        assertEq(zh.bankDigest(), digest);
        assertEq(zh.questionCount(), 60);
    }

    // ---------------------------------------------------------------- draw

    function test_RevertWhen_DrawBeforeSeal() public {
        _fillBank(zh);
        vm.warp(releaseTime);
        vm.expectRevert(_wrongPhase(ZeroHour.Phase.Sealed, ZeroHour.Phase.Setup));
        zh.requestDraw();
    }

    function test_RevertWhen_DrawBeforeReleaseTime() public {
        _fillBank(zh);
        _seal(zh);
        vm.warp(releaseTime - 1);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.TooEarly.selector, releaseTime));
        zh.requestDraw();
    }

    function test_RevertWhen_DrawRequestedAfterExamEnded() public {
        _fillBank(zh);
        _seal(zh);
        vm.warp(endTime);
        vm.expectRevert(ZeroHour.ExamEnded.selector);
        zh.requestDraw();
        assertEq(uint8(zh.phase()), uint8(ZeroHour.Phase.Sealed));
    }

    function test_DrawRequestedInLastSecondOfExam() public {
        _fillBank(zh);
        _seal(zh);
        vm.warp(endTime - 1);
        zh.requestDraw();
        assertEq(uint8(zh.phase()), uint8(ZeroHour.Phase.DrawRequested));
    }

    function test_RevertWhen_SecondDrawRequested() public {
        _fillBank(zh);
        _seal(zh);
        vm.warp(releaseTime);
        zh.requestDraw();
        vm.expectRevert(_wrongPhase(ZeroHour.Phase.Sealed, ZeroHour.Phase.DrawRequested));
        zh.requestDraw();
    }

    function test_RevertWhen_SecondDrawAfterPaperDrawn() public {
        _ready(1);
        vm.expectRevert(_wrongPhase(ZeroHour.Phase.Sealed, ZeroHour.Phase.Drawn));
        zh.requestDraw();
        vm.expectRevert(_wrongPhase(ZeroHour.Phase.SeedReady, ZeroHour.Phase.Drawn));
        zh.drawPaper();
    }

    function test_RevertWhen_StrangerSuppliesSeed() public {
        _fillBank(zh);
        _seal(zh);
        vm.warp(releaseTime);
        zh.requestDraw();
        uint256 requestId = zh.drawRequestId();
        vm.prank(stranger);
        vm.expectRevert(ZeroHour.NotRandomnessProvider.selector);
        zh.fulfillRandomness(requestId, 123);
    }

    function test_RevertWhen_SeedForWrongRequest() public {
        _fillBank(zh);
        _seal(zh);
        vm.warp(releaseTime);
        zh.requestDraw();
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.WrongRequest.selector, 999));
        rng.fulfill(999, 123);
    }

    function test_RevertWhen_SeedSuppliedTwice() public {
        _fillBank(zh);
        _seal(zh);
        vm.warp(releaseTime);
        zh.requestDraw();
        uint256 requestId = zh.drawRequestId();
        rng.fulfill(requestId, 123);
        vm.expectRevert(_wrongPhase(ZeroHour.Phase.DrawRequested, ZeroHour.Phase.SeedReady));
        rng.fulfill(requestId, 456);
    }

    function test_RevertWhen_PaperDrawnBeforeSeed() public {
        _fillBank(zh);
        _seal(zh);
        vm.warp(releaseTime);
        zh.requestDraw();
        vm.expectRevert(_wrongPhase(ZeroHour.Phase.SeedReady, ZeroHour.Phase.DrawRequested));
        zh.drawPaper();
    }

    // ---------------------------------------------------------- locked keys

    function test_RevertWhen_OtherSetterPostsKeys() public {
        _ready(3);
        uint32 id = zh.getPaper()[0];
        address owner = zh.getQuestion(id).setter;
        address other = owner == setterA ? setterB : setterA;
        bytes[] memory locked = _lockedKeys();
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.NotQuestionSetter.selector, id));
        zh.postLockedKeys(id, locked);
    }

    function test_RevertWhen_KeysPostedForUnpickedQuestion() public {
        _ready(3);
        uint32 id = _unpicked();
        address owner = zh.getQuestion(id).setter;
        bytes[] memory locked = _lockedKeys();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.NotOnPaper.selector, id));
        zh.postLockedKeys(id, locked);
    }

    function test_RevertWhen_WrongNumberOfLockedKeys() public {
        _ready(3);
        uint32 id = zh.getPaper()[0];
        address owner = zh.getQuestion(id).setter;
        bytes[] memory locked = new bytes[](1);
        locked[0] = hex"aa01";
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.WrongKeyCount.selector, 1, 2));
        zh.postLockedKeys(id, locked);
    }

    function test_RevertWhen_EmptyLockedKey() public {
        _ready(3);
        uint32 id = zh.getPaper()[0];
        address owner = zh.getQuestion(id).setter;
        bytes[] memory locked = _lockedKeys();
        locked[1] = "";
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.EmptyLockedKey.selector, 1));
        zh.postLockedKeys(id, locked);
    }

    function test_RevertWhen_KeysPostedTwice() public {
        _ready(3);
        uint32 id = zh.getPaper()[0];
        address owner = zh.getQuestion(id).setter;
        bytes[] memory locked = _lockedKeys();
        _postKeys(id);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.KeysAlreadyPosted.selector, id));
        zh.postLockedKeys(id, locked);
    }

    // --------------------------------------------------------------- spares

    function test_SpareReplacesNoShow() public {
        _ready(5);
        uint32 oldId = zh.getPaper()[0];
        uint32 spare = zh.getDrawn(EASY)[2];

        vm.expectRevert(abi.encodeWithSelector(ZeroHour.DeadlineNotPassed.selector, releaseTime + KEY_WINDOW));
        zh.replaceNoShow(EASY, 0);

        vm.warp(releaseTime + KEY_WINDOW + 1);
        vm.prank(stranger);
        zh.replaceNoShow(EASY, 0);

        assertEq(zh.getPaper()[0], spare);
        assertEq(uint256(zh.getQuestion(oldId).status), uint256(ZeroHour.QStatus.Replaced));
        assertEq(uint256(zh.getQuestion(spare).status), uint256(ZeroHour.QStatus.Picked));
        assertEq(zh.getPaper().length, 6);
        assertTrue(zh.verifyDraw());

        // the spare gets its own fresh deadline
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.DeadlineNotPassed.selector, releaseTime + 2 * KEY_WINDOW + 1));
        zh.replaceNoShow(EASY, 0);

        // the box had one spare and it is used
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.NoSpareLeft.selector, EASY));
        zh.replaceNoShow(EASY, 1);
    }

    function test_RevertWhen_ReplacingQuestionWithKeysPosted() public {
        _ready(5);
        uint32 id = zh.getPaper()[0];
        _postKeys(id);
        vm.warp(releaseTime + KEY_WINDOW + 1);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.KeysAlreadyPosted.selector, id));
        zh.replaceNoShow(EASY, 0);
    }

    function test_RevertWhen_BadSlot() public {
        _ready(5);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.BadSlot.selector, EASY, uint16(2)));
        zh.replaceNoShow(EASY, 2);
    }

    function test_CentreFlagSwapsInSpare() public {
        _ready(6);
        uint32 id = zh.getPaper()[5]; // the hard question
        uint32 spare = zh.getDrawn(HARD)[1];

        vm.prank(centre1);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.KeysNotPosted.selector, id));
        zh.flagBadKey(id);

        _postKeys(id);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.NotACentre.selector, stranger));
        zh.flagBadKey(id);

        vm.prank(centre1);
        zh.flagBadKey(id);

        assertEq(zh.getPaper()[5], spare);
        assertEq(uint256(zh.getQuestion(id).status), uint256(ZeroHour.QStatus.Replaced));
    }

    function test_FlagThresholdOfTwoNeedsTwoCentres() public {
        ZeroHour z = _deploy(2);
        _prepare(z);
        _fillBank(z);
        _seal(z);
        _draw(z, 6);

        uint32 id = z.getPaper()[5];
        address owner = z.getQuestion(id).setter;
        bytes[] memory locked = _lockedKeys();
        vm.prank(owner);
        z.postLockedKeys(id, locked);

        vm.prank(centre1);
        z.flagBadKey(id);
        assertEq(z.getPaper()[5], id, "one flag is not enough");

        vm.prank(centre1);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.AlreadyFlagged.selector, id, centre1));
        z.flagBadKey(id);

        vm.prank(centre2);
        z.flagBadKey(id);
        assertTrue(z.getPaper()[5] != id);
    }

    // --------------------------------------------------------------- reveal

    function test_RevertWhen_BareKeyBeforeExamEnds() public {
        _ready(9);
        uint32 id = zh.getPaper()[0];
        _postKeys(id);
        vm.warp(endTime - 1);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.TooEarly.selector, endTime));
        zh.revealKey(id, keyOf[id]);
    }

    function test_RevertWhen_WrongKeyRevealed() public {
        _ready(9);
        uint32 id = zh.getPaper()[0];
        vm.warp(endTime);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.WrongKey.selector, id));
        zh.revealKey(id, "not the key");
    }

    function test_RevertWhen_KeyRevealedTwice() public {
        _ready(9);
        uint32 id = zh.getPaper()[0];
        vm.warp(endTime);
        zh.revealKey(id, keyOf[id]);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.AlreadyRevealed.selector, id));
        zh.revealKey(id, keyOf[id]);
    }

    function test_RevertWhen_RevealingUnpickedQuestion() public {
        _ready(9);
        uint32 id = _unpicked();
        vm.warp(endTime);
        vm.expectRevert(abi.encodeWithSelector(ZeroHour.NotOnPaper.selector, id));
        zh.revealKey(id, keyOf[id]);
    }

    function test_RevertWhen_KeysPostedAfterExamEnds() public {
        _ready(9);
        uint32 id = zh.getPaper()[0];
        address owner = zh.getQuestion(id).setter;
        bytes[] memory locked = _lockedKeys();
        vm.warp(endTime);
        vm.prank(owner);
        vm.expectRevert(ZeroHour.ExamEnded.selector);
        zh.postLockedKeys(id, locked);
    }

    function test_VerifyQuestionRejectsWrongTextOrKey() public {
        _ready(9);
        uint32 id = zh.getPaper()[0];
        assertTrue(zh.verifyQuestion(id, cipherOf[id], keyOf[id]));
        assertFalse(zh.verifyQuestion(id, "tampered", keyOf[id]));
        assertFalse(zh.verifyQuestion(id, cipherOf[id], "wrong key"));
    }

    // ---------------------------------------------------------- constructor

    function test_RevertWhen_BadSchedule() public {
        vm.expectRevert(ZeroHour.BadSchedule.selector);
        new ZeroHour(board, rng, uint64(block.timestamp), endTime, 12, 10, 120, 1);
        vm.expectRevert(ZeroHour.BadSchedule.selector);
        new ZeroHour(board, rng, releaseTime, releaseTime, 12, 10, 120, 1);
    }
}
