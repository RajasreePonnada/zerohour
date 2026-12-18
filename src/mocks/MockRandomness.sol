// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZeroHour, IRandomnessProvider} from "../ZeroHour.sol";

/// @notice Stand-in randomness source for tests and the local demo chain.
///         Anyone can deliver any seed, so it must never be used on a real
///         network; there the Chainlink adapter is used instead. Like the real
///         service, it answers in a separate transaction.
contract MockRandomness is IRandomnessProvider {
    uint256 public lastRequestId;
    address public requester;

    function requestRandomness() external returns (uint256 requestId) {
        requestId = ++lastRequestId;
        requester = msg.sender;
    }

    function fulfill(uint256 requestId, uint256 seed) external {
        ZeroHour(requester).fulfillRandomness(requestId, seed);
    }
}
