// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SponsoredPlayground} from "../contracts/SponsoredPlayground.sol";
import {WelcomeOnboarding} from "../contracts/WelcomeOnboarding.sol";
import {Vm, HEVM} from "./Vm.sol";

contract SponsoredPlaygroundTest {
    Vm private constant vm = Vm(HEVM);
    address private constant WALLET = address(0xA11CE);
    WelcomeOnboarding private onboarding;
    SponsoredPlayground private playground;

    event TestRun(address indexed wallet, uint8 count);

    function setUp() public {
        onboarding = new WelcomeOnboarding();
        playground = new SponsoredPlayground(onboarding);
    }

    function testConstructorRejectsAddressWithoutCode() public {
        vm.expectRevert(SponsoredPlayground.InvalidOnboarding.selector);
        new SponsoredPlayground(WelcomeOnboarding(address(0)));

        vm.expectRevert(SponsoredPlayground.InvalidOnboarding.selector);
        new SponsoredPlayground(WelcomeOnboarding(WALLET));
    }

    function testOnlyRegisteredWalletCanRunTest() public {
        vm.expectRevert(SponsoredPlayground.RegistrationRequired.selector);
        vm.prank(WALLET);
        playground.runTest();
        require(playground.actionsUsed(WALLET) == 0, "unregistered wallet must remain unused");

        vm.prank(WALLET);
        onboarding.register();
        vm.expectEmit(true, false, false, true, address(playground));
        emit TestRun(WALLET, 1);
        vm.prank(WALLET);
        playground.runTest();
        require(playground.actionsUsed(WALLET) == 1, "wallet must use one call");
        require(playground.actionsUsed(address(this)) == 0, "only the sender uses a call");
    }

    function testWalletCannotRunMoreThanThreeCalls() public {
        vm.prank(WALLET);
        onboarding.register();
        onboarding.register();

        for (uint8 count = 1; count <= 3; count++) {
            vm.expectEmit(true, false, false, true, address(playground));
            emit TestRun(WALLET, count);
            vm.prank(WALLET);
            playground.runTest();
        }

        vm.expectRevert(SponsoredPlayground.TestAllowanceExhausted.selector);
        vm.prank(WALLET);
        playground.runTest();
        require(playground.actionsUsed(WALLET) == 3, "wallet must stay at the cap");
        require(playground.MAX_CALLS_PER_WALLET() == 3, "allowance getter must report the cap");

        playground.runTest();
        require(playground.actionsUsed(address(this)) == 1, "the other wallet keeps its allowance");
    }
}
