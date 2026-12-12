// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {WelcomeOnboarding} from "./WelcomeOnboarding.sol";

/// @notice An on-chain test action unlocked by Pharos Welcome registration.
contract SponsoredPlayground {
    uint8 public constant MAX_CALLS_PER_WALLET = 3;
    WelcomeOnboarding public immutable onboarding;
    mapping(address wallet => uint8) public actionsUsed;

    error InvalidOnboarding();
    error RegistrationRequired();
    error TestAllowanceExhausted();

    event TestRun(address indexed wallet, uint8 count);

    constructor(WelcomeOnboarding onboarding_) {
        if (address(onboarding_).code.length == 0) revert InvalidOnboarding();
        onboarding = onboarding_;
    }

    function runTest() external {
        if (!onboarding.registered(msg.sender)) revert RegistrationRequired();

        uint8 used = actionsUsed[msg.sender];
        if (used >= MAX_CALLS_PER_WALLET) revert TestAllowanceExhausted();

        uint8 count = used + 1;
        actionsUsed[msg.sender] = count;
        emit TestRun(msg.sender, count);
    }
}
