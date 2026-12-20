// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @notice Source of public randomness. The provider answers by calling
///         ZeroHour.fulfillRandomness(requestId, seed) in a later transaction.
interface IRandomnessProvider {
    function requestRandomness() external returns (uint256 requestId);
}

/// @title ZeroHour: exam papers assembled from a sealed question bank at exam time
/// @notice Setters submit encrypted questions. The board seals the bank. At release
///         time a public random seed picks the paper box by box, as the blueprint
///         says. Setters then post each picked question's key locked for every
///         registered centre. After the exam ends the bare keys are revealed and
///         checked, so anyone can verify the paper.
contract ZeroHour is AccessControl {
    // ---------------------------------------------------------------- roles

    /// @notice May submit questions. The board holds DEFAULT_ADMIN_ROLE.
    bytes32 public constant SETTER_ROLE = keccak256("SETTER_ROLE");

    // ---------------------------------------------------------------- types

    enum Phase {
        Setup, // blueprint, centres and questions are being added
        Sealed, // bank is frozen, waiting for release time
        DrawRequested, // randomness asked for, not yet received
        SeedReady, // seed stored, paper not yet picked
        Drawn // paper picked; keys are delivered, then revealed after the end
    }

    enum QStatus {
        Banked, // in the bank, not picked
        Picked, // on the paper
        Spare, // drawn as a spare, not on the paper
        Replaced // was on the paper, swapped out for a spare
    }

    /// @notice One box of the blueprint: a subject at a difficulty level.
    struct Box {
        string subject;
        uint8 difficulty; // 1 easy, 2 medium, 3 hard
        uint16 minutesX10; // expected solving time per question, in tenths of a minute
        uint16 pickCount; // questions the paper takes from this box
        uint16 spareCount; // spares drawn from this box
    }

    struct Question {
        address setter;
        uint16 box;
        QStatus status;
        bool keysPosted; // locked keys posted for every centre
        bool revealed; // bare key revealed after the exam
        uint8 flags; // centres that flagged the delivered key as bad
        uint64 keyDeadline; // setter must post locked keys by this time
        bytes32 cipherHash; // fingerprint of the encrypted question
        bytes32 keyHash; // fingerprint of the question's key
    }

    // --------------------------------------------------------------- errors

    error WrongPhase(Phase expected, Phase actual);
    error ZeroAddress();
    error BadSchedule();
    error BadParameter();
    error BlueprintAlreadySet();
    error BlueprintNotSet();
    error EmptyBlueprint();
    error BlueprintExceedsDuration(uint256 minutesX10, uint256 limitX10);
    error UnknownBox(uint16 box);
    error EmptyCiphertext();
    error CiphertextTooLarge(uint256 size);
    error DuplicateQuestion(bytes32 cipherHash);
    error CentreAlreadyRegistered(address centre);
    error EmptyPublicKey();
    error NoCentres();
    error BoxTooSmall(uint16 box, uint256 have, uint256 need);
    error SealTooLate();
    error TooEarly(uint256 notBefore);
    error NotRandomnessProvider();
    error WrongRequest(uint256 requestId);
    error UnknownQuestion(uint32 id);
    error NotQuestionSetter(uint32 id);
    error NotOnPaper(uint32 id);
    error KeysAlreadyPosted(uint32 id);
    error WrongKeyCount(uint256 have, uint256 need);
    error EmptyLockedKey(uint256 index);
    error NotACentre(address who);
    error KeysNotPosted(uint32 id);
    error AlreadyFlagged(uint32 id, address centre);
    error BadSlot(uint16 box, uint16 slot);
    error DeadlineNotPassed(uint256 deadline);
    error NoSpareLeft(uint16 box);
    error ExamEnded();
    error WrongKey(uint32 id);
    error AlreadyRevealed(uint32 id);

    // --------------------------------------------------------------- events

    event BlueprintPublished(uint256 boxCount, uint256 paperSize, uint256 totalMinutesX10);
    event CentreRegistered(address indexed centre, bytes publicKey);
    event QuestionSubmitted(
        uint32 indexed id,
        address indexed setter,
        uint16 indexed box,
        bytes32 cipherHash,
        bytes32 keyHash,
        string chapter,
        bytes ciphertext
    );
    event BankSealed(uint256 questionCount, uint256 centreCount, bytes32 bankDigest);
    event DrawRequested(uint256 requestId, uint256 timestamp);
    event SeedReceived(uint256 requestId, uint256 seed);
    event PaperDrawn(uint256 seed, uint32[] paper, bytes32 paperDigest);
    event LockedKeyPosted(uint32 indexed id, address indexed centre, bytes lockedKey);
    event KeyFlagged(uint32 indexed id, address indexed centre, uint8 flags);
    event QuestionReplaced(uint16 indexed box, uint16 slot, uint32 oldId, uint32 newId, bool noShow);
    event KeyRevealed(uint32 indexed id, bytes key);
    event PaperFullyRevealed(bytes32 paperDigest);

    // ------------------------------------------------------------ constants

    uint256 public constant MAX_CIPHERTEXT_BYTES = 8192;

    // ----------------------------------------------------------- parameters

    IRandomnessProvider public immutable randomness;
    uint64 public immutable releaseTime; // draw and locked keys not before this
    uint64 public immutable endTime; // bare keys not before this
    uint32 public immutable durationMinutes; // exam length; caps the blueprint
    uint16 public immutable bankMultiple; // each box must hold pickCount * this
    uint32 public immutable keyWindow; // seconds a setter has to post locked keys
    uint8 public immutable flagThreshold; // centre flags that trigger a spare

    // ---------------------------------------------------------------- state

    Phase public phase;
    bool public blueprintSet;
    uint32 public paperSize;
    uint32 public revealedCount;
    bytes32 public bankDigest; // running fingerprint of every submission, in order

    uint256 public drawRequestId;
    uint256 public drawSeed;
    uint64 public drawRequestedAt;
    uint64 public drawnAt;

    Box[] private _boxes;
    Question[] private _questions;
    address[] private _centres;

    mapping(uint16 box => uint32[] ids) private _boxQuestions;
    mapping(bytes32 cipherHash => bool seen) private _cipherSeen;
    mapping(address centre => bytes publicKey) private _centreKey;

    mapping(uint16 box => uint32[] ids) private _drawn; // picks then spares, as first drawn
    mapping(uint16 box => uint32[] ids) private _paper; // current paper slots
    mapping(uint16 box => uint16 used) public sparesUsed;
    mapping(uint32 id => mapping(address centre => bool flagged)) private _flaggedBy;

    // ---------------------------------------------------------- constructor

    constructor(
        address board,
        IRandomnessProvider randomness_,
        uint64 releaseTime_,
        uint64 endTime_,
        uint32 durationMinutes_,
        uint16 bankMultiple_,
        uint32 keyWindow_,
        uint8 flagThreshold_
    ) {
        if (board == address(0) || address(randomness_) == address(0)) revert ZeroAddress();
        if (releaseTime_ <= block.timestamp || endTime_ <= releaseTime_) revert BadSchedule();
        if (durationMinutes_ == 0 || bankMultiple_ == 0 || keyWindow_ == 0 || flagThreshold_ == 0) {
            revert BadParameter();
        }
        randomness = randomness_;
        releaseTime = releaseTime_;
        endTime = endTime_;
        durationMinutes = durationMinutes_;
        bankMultiple = bankMultiple_;
        keyWindow = keyWindow_;
        flagThreshold = flagThreshold_;
        _grantRole(DEFAULT_ADMIN_ROLE, board);
    }

    modifier inPhase(Phase expected) {
        if (phase != expected) revert WrongPhase(expected, phase);
        _;
    }

    // ---------------------------------------------------------------- setup

    /// @notice Publish the blueprint. It can be set once and never changed.
    ///         The expected solving time of the whole paper must fit the exam.
    function setBlueprint(Box[] calldata boxes_) external onlyRole(DEFAULT_ADMIN_ROLE) inPhase(Phase.Setup) {
        if (blueprintSet) revert BlueprintAlreadySet();
        if (boxes_.length == 0 || boxes_.length > type(uint16).max) revert EmptyBlueprint();

        uint256 totalX10;
        uint256 size;
        for (uint256 i = 0; i < boxes_.length; i++) {
            Box calldata b = boxes_[i];
            if (b.pickCount == 0 || b.minutesX10 == 0 || b.difficulty == 0 || b.difficulty > 3) {
                revert BadParameter();
            }
            totalX10 += uint256(b.pickCount) * b.minutesX10;
            size += b.pickCount;
            _boxes.push(b);
        }
        uint256 limitX10 = uint256(durationMinutes) * 10;
        if (totalX10 > limitX10) revert BlueprintExceedsDuration(totalX10, limitX10);

        blueprintSet = true;
        paperSize = uint32(size);
        emit BlueprintPublished(boxes_.length, size, totalX10);
    }

    /// @notice Register an exam centre and the public key that setters lock keys to.
    function registerCentre(address centre, bytes calldata publicKey)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
        inPhase(Phase.Setup)
    {
        if (centre == address(0)) revert ZeroAddress();
        if (publicKey.length == 0) revert EmptyPublicKey();
        if (_centreKey[centre].length != 0) revert CentreAlreadyRegistered(centre);
        _centreKey[centre] = publicKey;
        _centres.push(centre);
        emit CentreRegistered(centre, publicKey);
    }

    /// @notice Submit one encrypted question. Only its fingerprints are stored;
    ///         the encrypted text itself is kept in the event log.
    /// @param box        blueprint box the question belongs to
    /// @param keyHash    keccak256 of the question's key
    /// @param chapter    public chapter label
    /// @param ciphertext the encrypted question
    function submitQuestion(uint16 box, bytes32 keyHash, string calldata chapter, bytes calldata ciphertext)
        external
        onlyRole(SETTER_ROLE)
        inPhase(Phase.Setup)
        returns (uint32 id)
    {
        if (!blueprintSet) revert BlueprintNotSet();
        if (box >= _boxes.length) revert UnknownBox(box);
        if (ciphertext.length == 0) revert EmptyCiphertext();
        if (ciphertext.length > MAX_CIPHERTEXT_BYTES) revert CiphertextTooLarge(ciphertext.length);
        if (keyHash == bytes32(0)) revert BadParameter();

        bytes32 cipherHash = keccak256(ciphertext);
        if (_cipherSeen[cipherHash]) revert DuplicateQuestion(cipherHash);
        _cipherSeen[cipherHash] = true;

        id = _store(box, cipherHash, keyHash);
        emit QuestionSubmitted(id, msg.sender, box, cipherHash, keyHash, chapter, ciphertext);
    }

    function _store(uint16 box, bytes32 cipherHash, bytes32 keyHash) private returns (uint32 id) {
        id = uint32(_questions.length);
        Question storage q = _questions.push();
        q.setter = msg.sender;
        q.box = box;
        q.cipherHash = cipherHash;
        q.keyHash = keyHash;
        _boxQuestions[box].push(id);
        bankDigest = keccak256(abi.encode(bankDigest, id, msg.sender, box, cipherHash, keyHash));
    }

    /// @notice Freeze the bank. Every box must hold enough questions, and at
    ///         least one centre must be registered. Nothing can change afterwards.
    function sealBank() external onlyRole(DEFAULT_ADMIN_ROLE) inPhase(Phase.Setup) {
        if (!blueprintSet) revert BlueprintNotSet();
        if (_centres.length == 0) revert NoCentres();
        if (block.timestamp >= releaseTime) revert SealTooLate();

        for (uint256 i = 0; i < _boxes.length; i++) {
            Box storage b = _boxes[i];
            uint256 have = _boxQuestions[uint16(i)].length;
            uint256 need = uint256(b.pickCount) * bankMultiple;
            uint256 drawNeed = uint256(b.pickCount) + b.spareCount;
            if (drawNeed > need) need = drawNeed;
            if (have < need) revert BoxTooSmall(uint16(i), have, need);
        }

        phase = Phase.Sealed;
        emit BankSealed(_questions.length, _centres.length, bankDigest);
    }

    // ----------------------------------------------------------------- draw

    /// @notice Ask for the random seed. Anyone may call, once, from release time.
    function requestDraw() external inPhase(Phase.Sealed) {
        if (block.timestamp < releaseTime) revert TooEarly(releaseTime);
        // A paper drawn after the exam is over could never be sat: keys can't
        // be posted any more. Refuse it, so the record shows the exam lapsed.
        if (block.timestamp >= endTime) revert ExamEnded();
        phase = Phase.DrawRequested;
        drawRequestedAt = uint64(block.timestamp);
        uint256 requestId = randomness.requestRandomness();
        drawRequestId = requestId;
        emit DrawRequested(requestId, block.timestamp);
    }

    /// @notice Called by the randomness provider. Stores the seed and nothing else,
    ///         so the callback stays cheap; drawPaper() does the picking.
    function fulfillRandomness(uint256 requestId, uint256 seed) external inPhase(Phase.DrawRequested) {
        if (msg.sender != address(randomness)) revert NotRandomnessProvider();
        if (requestId != drawRequestId) revert WrongRequest(requestId);
        drawSeed = seed;
        phase = Phase.SeedReady;
        emit SeedReceived(requestId, seed);
    }

    /// @notice Pick the paper from the stored seed. Anyone may call.
    function drawPaper() external inPhase(Phase.SeedReady) {
        uint64 deadline = uint64(block.timestamp) + keyWindow;
        for (uint256 i = 0; i < _boxes.length; i++) {
            uint16 box = uint16(i);
            uint256 picks = _boxes[i].pickCount;
            uint32[] memory selected = _select(drawSeed, box);
            for (uint256 j = 0; j < selected.length; j++) {
                uint32 id = selected[j];
                _drawn[box].push(id);
                if (j < picks) {
                    _paper[box].push(id);
                    _questions[id].status = QStatus.Picked;
                    _questions[id].keyDeadline = deadline;
                } else {
                    _questions[id].status = QStatus.Spare;
                }
            }
        }
        phase = Phase.Drawn;
        drawnAt = uint64(block.timestamp);
        emit PaperDrawn(drawSeed, getPaper(), paperDigest());
    }

    /// @dev Picks pickCount + spareCount distinct questions from a box with a
    ///      partial Fisher-Yates shuffle driven by the seed. Deterministic, so
    ///      anyone can recompute it from the public seed.
    function _select(uint256 seed, uint16 box) internal view returns (uint32[] memory selected) {
        uint32[] memory pool = _boxQuestions[box];
        uint256 n = pool.length;
        uint256 m = uint256(_boxes[box].pickCount) + _boxes[box].spareCount;
        selected = new uint32[](m);
        for (uint256 i = 0; i < m; i++) {
            uint256 j = i + (uint256(keccak256(abi.encode(seed, box, i))) % (n - i));
            (pool[i], pool[j]) = (pool[j], pool[i]);
            selected[i] = pool[i];
        }
    }

    // ---------------------------------------------------------------- keys

    /// @notice The setter of a picked question posts its key, locked once for
    ///         each registered centre, in registration order.
    function postLockedKeys(uint32 id, bytes[] calldata lockedKeys) external inPhase(Phase.Drawn) {
        Question storage q = _question(id);
        if (q.setter != msg.sender) revert NotQuestionSetter(id);
        if (q.status != QStatus.Picked) revert NotOnPaper(id);
        if (q.keysPosted) revert KeysAlreadyPosted(id);
        if (block.timestamp >= endTime) revert ExamEnded();
        uint256 count = _centres.length;
        if (lockedKeys.length != count) revert WrongKeyCount(lockedKeys.length, count);

        q.keysPosted = true;
        for (uint256 i = 0; i < count; i++) {
            if (lockedKeys[i].length == 0) revert EmptyLockedKey(i);
            emit LockedKeyPosted(id, _centres[i], lockedKeys[i]);
        }
    }

    /// @notice A centre reports that the key it opened does not match the
    ///         question's key fingerprint. Enough flags swap in a spare.
    function flagBadKey(uint32 id) external inPhase(Phase.Drawn) {
        if (_centreKey[msg.sender].length == 0) revert NotACentre(msg.sender);
        Question storage q = _question(id);
        if (q.status != QStatus.Picked) revert NotOnPaper(id);
        if (!q.keysPosted) revert KeysNotPosted(id);
        if (block.timestamp >= endTime) revert ExamEnded();
        if (_flaggedBy[id][msg.sender]) revert AlreadyFlagged(id, msg.sender);

        _flaggedBy[id][msg.sender] = true;
        q.flags += 1;
        emit KeyFlagged(id, msg.sender, q.flags);

        if (q.flags >= flagThreshold) {
            _replace(q.box, _slotOf(q.box, id), false);
        }
    }

    /// @notice Swap in a spare for a picked question whose setter did not post
    ///         locked keys before the deadline. Anyone may call.
    function replaceNoShow(uint16 box, uint16 slot) external inPhase(Phase.Drawn) {
        if (box >= _boxes.length || slot >= _paper[box].length) revert BadSlot(box, slot);
        Question storage q = _questions[_paper[box][slot]];
        if (q.keysPosted) revert KeysAlreadyPosted(_paper[box][slot]);
        if (block.timestamp <= q.keyDeadline) revert DeadlineNotPassed(q.keyDeadline);
        if (block.timestamp >= endTime) revert ExamEnded();
        _replace(box, slot, true);
    }

    function _replace(uint16 box, uint16 slot, bool noShow) internal {
        uint16 used = sparesUsed[box];
        if (used >= _boxes[box].spareCount) revert NoSpareLeft(box);

        uint32 oldId = _paper[box][slot];
        uint32 newId = _drawn[box][uint256(_boxes[box].pickCount) + used];
        sparesUsed[box] = used + 1;

        _questions[oldId].status = QStatus.Replaced;
        _questions[newId].status = QStatus.Picked;
        _questions[newId].keyDeadline = uint64(block.timestamp) + keyWindow;
        _paper[box][slot] = newId;

        emit QuestionReplaced(box, slot, oldId, newId, noShow);
    }

    function _slotOf(uint16 box, uint32 id) internal view returns (uint16) {
        uint32[] storage slots = _paper[box];
        for (uint256 i = 0; i < slots.length; i++) {
            if (slots[i] == id) return uint16(i);
        }
        revert NotOnPaper(id);
    }

    // --------------------------------------------------------------- reveal

    /// @notice After the exam ends, anyone holding a paper question's key may
    ///         publish it. It is accepted only if it matches the fingerprint
    ///         stored when the question was submitted.
    function revealKey(uint32 id, bytes calldata key) external inPhase(Phase.Drawn) {
        if (block.timestamp < endTime) revert TooEarly(endTime);
        Question storage q = _question(id);
        if (q.status != QStatus.Picked) revert NotOnPaper(id);
        if (q.revealed) revert AlreadyRevealed(id);
        if (keccak256(key) != q.keyHash) revert WrongKey(id);

        q.revealed = true;
        revealedCount += 1;
        emit KeyRevealed(id, key);
        if (revealedCount == paperSize) emit PaperFullyRevealed(paperDigest());
    }

    // ---------------------------------------------------------------- views

    function boxCount() external view returns (uint256) {
        return _boxes.length;
    }

    function getBox(uint16 box) external view returns (Box memory) {
        if (box >= _boxes.length) revert UnknownBox(box);
        return _boxes[box];
    }

    function boxSize(uint16 box) external view returns (uint256) {
        return _boxQuestions[box].length;
    }

    function questionCount() external view returns (uint256) {
        return _questions.length;
    }

    function getQuestion(uint32 id) external view returns (Question memory) {
        return _question(id);
    }

    function getCentres() external view returns (address[] memory) {
        return _centres;
    }

    function centrePublicKey(address centre) external view returns (bytes memory) {
        return _centreKey[centre];
    }

    function isCentre(address who) external view returns (bool) {
        return _centreKey[who].length != 0;
    }

    /// @notice The current paper: question ids box by box, in slot order.
    function getPaper() public view returns (uint32[] memory paper) {
        paper = new uint32[](paperSize);
        uint256 k;
        for (uint256 i = 0; i < _boxes.length; i++) {
            uint32[] storage slots = _paper[uint16(i)];
            for (uint256 j = 0; j < slots.length; j++) {
                paper[k++] = slots[j];
            }
        }
    }

    /// @notice Picks then spares for one box, exactly as first drawn.
    function getDrawn(uint16 box) external view returns (uint32[] memory) {
        return _drawn[box];
    }

    function paperDigest() public view returns (bytes32) {
        return keccak256(abi.encode(getPaper()));
    }

    function isFullyRevealed() external view returns (bool) {
        return phase == Phase.Drawn && revealedCount == paperSize;
    }

    /// @notice Recompute the draw from the public seed and compare it with what
    ///         was recorded. True means the paper followed the seed and blueprint.
    function verifyDraw() external view returns (bool) {
        if (phase != Phase.Drawn) return false;
        for (uint256 i = 0; i < _boxes.length; i++) {
            uint16 box = uint16(i);
            uint32[] memory expected = _select(drawSeed, box);
            uint32[] storage recorded = _drawn[box];
            if (expected.length != recorded.length) return false;
            for (uint256 j = 0; j < expected.length; j++) {
                if (expected[j] != recorded[j]) return false;
            }
            if (_paper[box].length != _boxes[i].pickCount) return false;
        }
        return true;
    }

    /// @notice Check a published question against the sealed bank: the encrypted
    ///         text and the key must both match their stored fingerprints.
    function verifyQuestion(uint32 id, bytes calldata ciphertext, bytes calldata key) external view returns (bool) {
        Question storage q = _question(id);
        return keccak256(ciphertext) == q.cipherHash && keccak256(key) == q.keyHash;
    }

    function _question(uint32 id) internal view returns (Question storage) {
        if (id >= _questions.length) revert UnknownQuestion(id);
        return _questions[id];
    }
}
