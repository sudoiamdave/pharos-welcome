// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {WelcomeSponsor, ISponsor, PaymentContext, SponsoredCall} from "../contracts/WelcomeSponsor.sol";
import {WelcomeOnboarding} from "../contracts/WelcomeOnboarding.sol";
import {BoundaryFixture} from "../contracts/BoundaryFixture.sol";
import {Vm, HEVM} from "./Vm.sol";

contract TestRegistry {
    mapping(address payer => uint256) public maxGasPriceOf;
    mapping(address payer => uint256) public pending;

    function setMaxGasPrice(uint256 value) external {
        maxGasPriceOf[msg.sender] = value;
    }

    function withdraw(uint256 amount) external {
        pending[msg.sender] = amount;
    }

    function claim() external {
        uint256 amount = pending[msg.sender];
        pending[msg.sender] = 0;
        (bool sent,) = msg.sender.call{value: amount}("");
        require(sent, "registry transfer");
    }
}

contract WelcomeSponsorTest {
    Vm private constant vm = Vm(HEVM);
    uint256 private constant ISSUER_TEST_SEED = 161;
    address private constant A = address(0xAA);
    address private constant B = address(0xBB);
    address private constant C = address(0xCC);
    address private constant ENROLLER = address(0xEE);
    uint64 private constant GAS_LIMIT = 180_000;
    uint64 private constant FEE_CAP = 2 gwei;
    uint256 private constant EXPOSURE_WEI = uint256(GAS_LIMIT) * FEE_CAP;
    bytes32 private constant DOMAIN_TYPE = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 private constant VOUCHER_TYPE = keccak256(
        "Voucher(address sender,uint64 nonce,address target,uint256 value,bytes32 callHash,uint64 gasLimit,uint256 maxFeePerGas,uint256 maxPriorityFeePerGas,uint64 expiry)"
    );

    WelcomeSponsor private sponsor;
    WelcomeOnboarding private onboarding;
    BoundaryFixture private fixture;
    TestRegistry private registry;

    function setUp() public {
        registry = new TestRegistry();
        onboarding = new WelcomeOnboarding();
        fixture = new BoundaryFixture();
        sponsor = new WelcomeSponsor(
            address(this), vm.addr(ISSUER_TEST_SEED), ENROLLER, address(registry), address(0),
            6 * EXPOSURE_WEI, 2 * EXPOSURE_WEI, 2, 2 * EXPOSURE_WEI
        );
        sponsor.setRule(address(onboarding), WelcomeOnboarding.register.selector, GAS_LIMIT, FEE_CAP, true);
        sponsor.setRule(address(fixture), BoundaryFixture.record.selector, GAS_LIMIT, FEE_CAP, true);
        sponsor.grantQuota(A, 2, 2 * EXPOSURE_WEI);
        sponsor.grantQuota(B, 1, EXPOSURE_WEI);
    }

    function testUsesTheCampaignSelectorAndERC165() public view {
        require(ISponsor.willPay.selector == 0x1e0cf379, "eight field interface selector");
        require(sponsor.supportsInterface(0x1e0cf379), "supports sponsorship");
        require(sponsor.supportsInterface(0x01ffc9a7), "supports ERC165");
        require(!sponsor.supportsInterface(0xffffffff), "rejects unsupported interface");
    }

    function testAuthorizationDebitsExactExposureAndNonce() public {
        PaymentContext memory ctx = _valid(A, 7);
        require(sponsor.canPay(ctx), "valid policy preview");
        _assertRemaining(A, 2, 0, 2 * EXPOSURE_WEI);
        require(_approve(A, ctx), "valid authorization");
        _assertRemaining(A, 2, 1, EXPOSURE_WEI);
        require(sponsor.usedNonces(A, 7), "records nonce");
        require(!_approve(A, ctx), "nonce already used");
        _assertRemaining(B, 1, 0, EXPOSURE_WEI);
    }

    function testDeniesInvalidRequestsWithoutChargingOtherWallets() public {
        PaymentContext memory ctx = _valid(A, 0);
        require(!_approve(C, ctx), "requires caller identity");
        ctx.sender = C;
        require(!_approve(C, ctx), "unallocated sender");
        ctx.sender = A;

        ctx.payerData = "";
        require(!_approve(A, ctx), "requires a voucher");
        ctx = _valid(A, 0);
        ctx.calls[0].to = address(1);
        require(!_approve(A, ctx), "disallowed target");
        ctx = _valid(A, 0);
        ctx.calls[0].data = abi.encodeCall(WelcomeOnboarding.claimWelcomeBadge, ());
        require(!_approve(A, ctx), "disallowed selector");
        ctx = _valid(A, 0);
        ctx.calls[0].value = 1;
        require(!_approve(A, ctx), "disallowed value");
        ctx = _valid(A, 0);
        ctx.gasLimit = GAS_LIMIT + 1;
        require(!_approve(A, ctx), "outside gas cap");
        ctx = _valid(A, 0);
        ctx.maxFeePerGas = FEE_CAP + 1;
        require(!_approve(A, ctx), "outside fee cap");
        ctx = _valid(A, 0);
        ctx.calls[0].data = hex"ff";
        require(!_approve(A, ctx), "selector required");
        ctx = _valid(A, 0);
        ctx.calls = new SponsoredCall[](0);
        require(!_approve(A, ctx), "exactly one call required");
        ctx = _valid(A, 0);
        ctx.chainId += 1;
        require(!_approve(A, ctx), "wrong chain");
        _assertRemaining(A, 2, 0, 2 * EXPOSURE_WEI);
        _assertRemaining(B, 1, 0, EXPOSURE_WEI);
    }

    function testVoucherBindsCalldataAndExpires() public {
        PaymentContext memory ctx = _valid(A, 0);
        ctx.calls[0].data = abi.encodeCall(BoundaryFixture.record, (1));
        _sign(ctx, uint64(block.timestamp + 60));
        ctx.calls[0].data = abi.encodeCall(BoundaryFixture.record, (2));
        require(!_approve(A, ctx), "signed calldata differs");
        ctx = _valid(A, 0);
        vm.warp(block.timestamp + 61);
        require(!_approve(A, ctx), "voucher is expired");
        _assertRemaining(A, 2, 0, 2 * EXPOSURE_WEI);
    }

    function testFinalWalletSlotAcceptsOnlyOneOrderedRequestAndBRemainsAvailable() public {
        require(_approve(A, _valid(A, 0)), "uses first slot");
        PaymentContext memory one = _valid(A, 1);
        PaymentContext memory two = _valid(A, 2);
        require(sponsor.canPay(one) && sponsor.canPay(two), "both pass independent preflight");
        require(_approve(A, one), "first canonical authorization uses final slot");
        require(!_approve(A, two), "second canonical authorization rejected");
        _assertRemaining(A, 2, 2, 0);
        require(_approve(B, _valid(B, 0)), "B control retains reserved capacity");
    }

    function testApprovedApplicationRevertKeepsAuthorizationDebit() public {
        PaymentContext memory ctx = _valid(A, 0);
        ctx.calls[0].to = address(fixture);
        ctx.calls[0].data = abi.encodeCall(BoundaryFixture.record, (0));
        _sign(ctx, uint64(block.timestamp + 60));
        require(_approve(A, ctx), "sponsor approves fixture");
        vm.expectRevert(BoundaryFixture.PositiveValueRequired.selector);
        vm.prank(A);
        fixture.record(0);
        _assertRemaining(A, 2, 1, EXPOSURE_WEI);
        _assertRemaining(B, 1, 0, EXPOSURE_WEI);
    }

    function testGlobalBudgetAndDemoBucketPartitionConcurrentGrants() public {
        vm.expectRevert(WelcomeSponsor.BudgetExceeded.selector);
        sponsor.grantQuota(address(0xDD), 2, 2 * EXPOSURE_WEI);

        vm.prank(ENROLLER);
        sponsor.enrollDemo(C);
        vm.expectRevert(WelcomeSponsor.BudgetExceeded.selector);
        vm.prank(ENROLLER);
        sponsor.enrollDemo(address(0xDD));

        require(sponsor.allocatedWei() == 5 * EXPOSURE_WEI, "only one demo reservation");
        require(sponsor.demoAllocatedWei() == 2 * EXPOSURE_WEI, "demo fully reserved");
        _assertRemaining(A, 2, 0, 2 * EXPOSURE_WEI);
        _assertRemaining(B, 1, 0, EXPOSURE_WEI);
        vm.expectRevert(WelcomeSponsor.BudgetExceeded.selector);
        sponsor.setBudgets(5 * EXPOSURE_WEI, EXPOSURE_WEI);
    }

    function testExhaustsExposureBeforeAttemptCountWhenFeeBoundsIncrease() public {
        address wallet = address(0xE1);
        sponsor.grantQuota(wallet, 2, EXPOSURE_WEI);
        require(_approve(wallet, _valid(wallet, 0)), "first reservation");
        require(!_approve(wallet, _valid(wallet, 1)), "insufficient reserved exposure");
        _assertRemaining(wallet, 2, 1, 0);
    }

    function testPolicyChangesRequireOwnerAndPauseAndDisableTakeEffect() public {
        vm.expectPartialRevert(Ownable.OwnableUnauthorizedAccount.selector);
        vm.prank(C);
        sponsor.setPaused(false);

        vm.expectRevert(WelcomeSponsor.EnrollerRequired.selector);
        vm.prank(C);
        sponsor.enrollDemo(C);

        sponsor.setPaused(true);
        require(!_approve(A, _valid(A, 0)), "paused");
        sponsor.setPaused(false);
        sponsor.setWalletEnabled(A, false);
        require(!_approve(A, _valid(A, 0)), "disabled");
        sponsor.setWalletEnabled(A, true);
        require(_approve(A, _valid(A, 0)), "reenabled");
    }

    function testRegistrySettingsAreWrittenAsTheSponsor() public {
        sponsor.setRegistryGasPrice(1 gwei);
        require(registry.maxGasPriceOf(address(sponsor)) == 1 gwei, "payer vault gas price");
    }

    function testOwnerCanRecoverRegistryFundsAfterPausing() public {
        vm.deal(address(registry), 1 ether);
        vm.expectRevert(WelcomeSponsor.PauseRequired.selector);
        sponsor.requestVaultWithdrawal(1 ether);
        sponsor.setPaused(true);

        vm.expectPartialRevert(Ownable.OwnableUnauthorizedAccount.selector);
        vm.prank(C);
        sponsor.requestVaultWithdrawal(1 ether);

        sponsor.requestVaultWithdrawal(1 ether);
        require(registry.pending(address(sponsor)) == 1 ether, "withdrawal belongs to payer");
        sponsor.claimVaultWithdrawal();
        require(address(sponsor).balance == 1 ether, "claim reached payer");
        vm.expectPartialRevert(Ownable.OwnableUnauthorizedAccount.selector);
        vm.prank(C);
        sponsor.recoverWithdrawnFunds(payable(C), 1 ether);
        sponsor.recoverWithdrawnFunds(payable(A), 1 ether);
        require(A.balance == 1 ether && address(sponsor).balance == 0, "owner released payout");
    }

    function testFuzzApprovalsNeverSpendMoreThanReserved(uint64 gasLimit, uint64 feePrice) public {
        uint64 gas = uint64(1 + uint256(gasLimit) % GAS_LIMIT);
        uint64 price = uint64(1 + uint256(feePrice) % FEE_CAP);
        PaymentContext memory ctx = _valid(A, 0);
        ctx.gasLimit = gas;
        ctx.maxFeePerGas = price;
        _sign(ctx, uint64(block.timestamp + 60));
        require(_approve(A, ctx), "bounded authorization");
        _assertRemaining(A, 2, 1, 2 * EXPOSURE_WEI - uint256(gas) * price);
        _assertRemaining(B, 1, 0, EXPOSURE_WEI);
    }

    function _valid(address wallet, uint64 nonce) private view returns (PaymentContext memory ctx) {
        SponsoredCall[] memory calls = new SponsoredCall[](1);
        calls[0] = SponsoredCall(address(onboarding), 0, abi.encodeCall(WelcomeOnboarding.register, ()));
        ctx = PaymentContext(block.chainid, wallet, nonce, GAS_LIMIT, FEE_CAP, 0, calls, "");
        _sign(ctx, uint64(block.timestamp + 60));
    }

    function _sign(PaymentContext memory ctx, uint64 expiry) private view {
        bytes32 domain = keccak256(abi.encode(
            DOMAIN_TYPE, keccak256("Pharos Welcome"), keccak256("1"), block.chainid, address(sponsor)
        ));
        bytes32 voucher = keccak256(abi.encode(
            VOUCHER_TYPE, ctx.sender, ctx.nonce, ctx.calls[0].to, ctx.calls[0].value, keccak256(ctx.calls[0].data),
            ctx.gasLimit, ctx.maxFeePerGas, ctx.maxPriorityFeePerGas, expiry
        ));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ISSUER_TEST_SEED, keccak256(abi.encodePacked(hex"1901", domain, voucher)));
        ctx.payerData = abi.encodePacked(expiry, r, s, v);
    }

    function _approve(address caller, PaymentContext memory ctx) private returns (bool) {
        vm.prank(caller);
        return sponsor.willPay(ctx);
    }

    function _assertRemaining(address wallet, uint32 limit, uint32 used, uint256 reserved) private view {
        (uint32 actualLimit, uint32 actualUsed,, uint256 actualReserved,) = sponsor.quotas(wallet);
        require(actualLimit == limit && actualUsed == used && actualReserved == reserved, "unexpected wallet quota");
    }
}
