// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

contract WelcomeOnboarding {
    mapping(address wallet => bool) public registered;
    mapping(address wallet => bool) public hasBadge;

    error AlreadyRegistered();
    error RegistrationRequired();
    error BadgeAlreadyClaimed();

    event Registered(address indexed wallet);
    event WelcomeBadgeClaimed(address indexed wallet);

    function register() external {
        if (registered[msg.sender]) revert AlreadyRegistered();
        registered[msg.sender] = true;
        emit Registered(msg.sender);
    }

    function claimWelcomeBadge() external {
        if (!registered[msg.sender]) revert RegistrationRequired();
        if (hasBadge[msg.sender]) revert BadgeAlreadyClaimed();
        hasBadge[msg.sender] = true;
        emit WelcomeBadgeClaimed(msg.sender);
    }
}
