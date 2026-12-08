// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {WelcomeOnboarding} from "../contracts/WelcomeOnboarding.sol";
import {BoundaryFixture} from "../contracts/BoundaryFixture.sol";
import {Vm, HEVM} from "./Vm.sol";

contract WelcomeOnboardingTest {
    Vm private constant vm = Vm(HEVM);
    address private constant WALLET = address(0xA11CE);
    WelcomeOnboarding private onboarding;

    event Registered(address indexed wallet);
    event WelcomeBadgeClaimed(address indexed wallet);
    event Recorded(address indexed wallet, uint256 value);

    function setUp() public {
        onboarding = new WelcomeOnboarding();
    }

    function testRegistrationRecordsWalletAndEmitsEvent() public {
        vm.expectEmit(true, false, false, true, address(onboarding));
        emit Registered(WALLET);
        vm.prank(WALLET);
        onboarding.register();
        require(onboarding.registered(WALLET), "wallet must be registered");
        require(!onboarding.registered(address(this)), "only the sender registers");
    }

    function testRejectsDuplicateRegistration() public {
        onboarding.register();
        vm.expectRevert(WelcomeOnboarding.AlreadyRegistered.selector);
        onboarding.register();
    }

    function testBadgeRequiresRegistrationAndCanOnlyBeClaimedOnce() public {
        vm.expectRevert(WelcomeOnboarding.RegistrationRequired.selector);
        onboarding.claimWelcomeBadge();
        onboarding.register();

        vm.expectEmit(true, false, false, true, address(onboarding));
        emit WelcomeBadgeClaimed(address(this));
        onboarding.claimWelcomeBadge();
        require(onboarding.hasBadge(address(this)), "badge must be claimed");

        vm.expectRevert(WelcomeOnboarding.BadgeAlreadyClaimed.selector);
        onboarding.claimWelcomeBadge();
    }

    function testBoundaryFixtureRevertsAtZeroAndRecordsPositiveValues() public {
        BoundaryFixture fixture = new BoundaryFixture();
        vm.expectRevert(BoundaryFixture.PositiveValueRequired.selector);
        fixture.record(0);
        vm.expectEmit(true, false, false, true, address(fixture));
        emit Recorded(address(this), 5);
        fixture.record(5);
    }
}
