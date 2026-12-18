// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {VRFConsumerBaseV2Plus} from "@chainlink/contracts/src/v0.8/vrf/dev/VRFConsumerBaseV2Plus.sol";
import {VRFV2PlusClient} from "@chainlink/contracts/src/v0.8/vrf/dev/libraries/VRFV2PlusClient.sol";
import {ZeroHour, IRandomnessProvider} from "./ZeroHour.sol";

/// @title ChainlinkRandomness: Chainlink VRF v2.5 as ZeroHour's randomness source
/// @notice ZeroHour asks this contract for a seed. It forwards the request to the
///         Chainlink VRF coordinator and, when the verified random number comes
///         back, hands it to ZeroHour. It holds no other power: it cannot choose
///         the seed, and only the linked ZeroHour contract can make a request.
contract ChainlinkRandomness is VRFConsumerBaseV2Plus, IRandomnessProvider {
    error NotConsumer(address caller);
    error ConsumerAlreadySet();
    error BadConfig();

    event ConsumerSet(address indexed consumer);
    event RandomnessDelivered(uint256 indexed requestId);

    uint256 public immutable subscriptionId;
    bytes32 public immutable keyHash;
    uint16 public immutable requestConfirmations;
    uint32 public immutable callbackGasLimit;
    bool public immutable nativePayment; // true pays in the chain's coin, false in LINK

    /// @notice The ZeroHour contract this adapter serves. Set once.
    address public consumer;

    constructor(
        address coordinator,
        uint256 subscriptionId_,
        bytes32 keyHash_,
        uint16 requestConfirmations_,
        uint32 callbackGasLimit_,
        bool nativePayment_
    ) VRFConsumerBaseV2Plus(coordinator) {
        if (subscriptionId_ == 0 || keyHash_ == bytes32(0) || callbackGasLimit_ == 0) {
            revert BadConfig();
        }
        subscriptionId = subscriptionId_;
        keyHash = keyHash_;
        requestConfirmations = requestConfirmations_;
        callbackGasLimit = callbackGasLimit_;
        nativePayment = nativePayment_;
    }

    /// @notice Link the ZeroHour contract. Owner only, and only once.
    function setConsumer(address consumer_) external onlyOwner {
        if (consumer != address(0)) revert ConsumerAlreadySet();
        if (consumer_ == address(0)) revert ZeroAddress();
        consumer = consumer_;
        emit ConsumerSet(consumer_);
    }

    /// @notice Called by ZeroHour.requestDraw(). Asks Chainlink for one random word.
    function requestRandomness() external returns (uint256 requestId) {
        if (msg.sender != consumer) revert NotConsumer(msg.sender);
        requestId = s_vrfCoordinator.requestRandomWords(
            VRFV2PlusClient.RandomWordsRequest({
                keyHash: keyHash,
                subId: subscriptionId,
                requestConfirmations: requestConfirmations,
                callbackGasLimit: callbackGasLimit,
                numWords: 1,
                extraArgs: VRFV2PlusClient._argsToBytes(VRFV2PlusClient.ExtraArgsV1({nativePayment: nativePayment}))
            })
        );
    }

    /// @dev Reached only through rawFulfillRandomWords, which accepts calls from
    ///      the coordinator alone. Kept small: it only passes the seed on.
    function fulfillRandomWords(uint256 requestId, uint256[] calldata randomWords) internal override {
        emit RandomnessDelivered(requestId);
        ZeroHour(consumer).fulfillRandomness(requestId, randomWords[0]);
    }
}
