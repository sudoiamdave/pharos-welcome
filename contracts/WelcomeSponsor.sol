// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

struct SponsoredCall {
    address to;
    uint256 value;
    bytes data;
}

struct PaymentContext {
    uint256 chainId;
    address sender;
    uint64 nonce;
    uint64 gasLimit;
    uint256 maxFeePerGas;
    uint256 maxPriorityFeePerGas;
    SponsoredCall[] calls;
    bytes payerData;
}

interface ISponsor {
    function willPay(PaymentContext calldata ctx) external returns (bool);
}

interface ISponsorRegistry {
    function setMaxGasPrice(uint256 maxGasPrice) external;
    function withdraw(uint256 amount) external;
    function claim() external;
}

/// @notice Contract payer with independently reserved per-wallet fee exposure.
contract WelcomeSponsor is ISponsor, IERC165, EIP712, Ownable2Step {
    bytes32 private constant VOUCHER_TYPEHASH = keccak256(
        "Voucher(address sender,uint64 nonce,address target,uint256 value,bytes32 callHash,uint64 gasLimit,uint256 maxFeePerGas,uint256 maxPriorityFeePerGas,uint64 expiry)"
    );

    struct Rule {
        uint64 gasLimit;
        uint64 feeCap;
        bool enabled;
    }

    struct WalletQuota {
        uint32 limit;
        uint32 used;
        uint256 allocationWei;
        uint256 reservedWei;
        bool enabled;
    }

    ISponsorRegistry public immutable registry;
    address public immutable nativeCaller;
    uint32 public immutable demoAttempts;
    uint256 public immutable demoWalletBudgetWei;

    address public issuer;
    address public enroller;
    bool public paused;
    uint256 public globalBudgetWei;
    uint256 public demoBudgetWei;
    uint256 public allocatedWei;
    uint256 public demoAllocatedWei;

    mapping(address target => mapping(bytes4 selector => Rule)) public rules;
    mapping(address wallet => WalletQuota) public quotas;
    mapping(address wallet => mapping(uint64 nonce => bool)) public usedNonces;

    error InvalidConfiguration();
    error BudgetExceeded();
    error EnrollerRequired();
    error AlreadyEnrolled();
    error WalletNotEnrolled();
    error SponsorPaused();
    error PauseRequired();
    error RegistryRequired();
    error RecoveryTransferFailed();

    event RuleSet(address indexed target, bytes4 indexed selector, uint64 gasLimit, uint64 feeCap, bool enabled);
    event QuotaGranted(address indexed wallet, uint32 limit, uint256 allocationWei, bool demo);
    event WalletEnabled(address indexed wallet, bool enabled);
    event BudgetsSet(uint256 globalBudgetWei, uint256 demoBudgetWei);
    event PauseSet(bool paused);
    event IssuerSet(address indexed issuer);
    event EnrollerSet(address indexed enroller);
    event SponsorshipApproved(
        address indexed sender, uint64 indexed nonce, address indexed target, bytes4 selector, uint256 exposureWei,
        address caller
    );

    constructor(
        address initialOwner,
        address initialIssuer,
        address initialEnroller,
        address sponsorRegistry,
        address protocolCaller,
        uint256 initialGlobalBudgetWei,
        uint256 initialDemoBudgetWei,
        uint32 demoAttemptLimit,
        uint256 demoWalletAllocationWei
    ) EIP712("Pharos Welcome", "1") Ownable(initialOwner) {
        if (
            initialIssuer == address(0) || initialEnroller == address(0) || sponsorRegistry.code.length == 0
                || demoAttemptLimit == 0 || demoWalletAllocationWei == 0 || initialDemoBudgetWei > initialGlobalBudgetWei
        ) revert InvalidConfiguration();

        registry = ISponsorRegistry(sponsorRegistry);
        nativeCaller = protocolCaller;
        demoAttempts = demoAttemptLimit;
        demoWalletBudgetWei = demoWalletAllocationWei;
        issuer = initialIssuer;
        enroller = initialEnroller;
        globalBudgetWei = initialGlobalBudgetWei;
        demoBudgetWei = initialDemoBudgetWei;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC165).interfaceId || interfaceId == type(ISponsor).interfaceId;
    }

    /// @notice Shows whether the current policy would approve this context.
    /// @dev Live balances, transaction validity and the callback's caller are checked separately.
    function canPay(PaymentContext calldata ctx) external view returns (bool eligible) {
        (eligible,,) = _preview(ctx);
    }

    function willPay(PaymentContext calldata ctx) external returns (bool) {
        address authorisedCaller = nativeCaller == address(0) ? ctx.sender : nativeCaller;
        if (msg.sender != authorisedCaller) return false;

        (bool eligible, bytes4 selector, uint256 exposureWei) = _preview(ctx);
        if (!eligible) return false;

        WalletQuota storage quota = quotas[ctx.sender];
        quota.used += 1;
        quota.reservedWei -= exposureWei;
        usedNonces[ctx.sender][ctx.nonce] = true;
        emit SponsorshipApproved(ctx.sender, ctx.nonce, ctx.calls[0].to, selector, exposureWei, msg.sender);
        return true;
    }

    function setRule(address target, bytes4 selector, uint64 gasLimit, uint64 feeCap, bool enabled) external onlyOwner {
        if (target == address(0) || (enabled && (target.code.length == 0 || gasLimit == 0 || feeCap == 0))) {
            revert InvalidConfiguration();
        }
        rules[target][selector] = Rule(gasLimit, feeCap, enabled);
        emit RuleSet(target, selector, gasLimit, feeCap, enabled);
    }

    function setPaused(bool value) external onlyOwner {
        paused = value;
        emit PauseSet(value);
    }

    function setIssuer(address value) external onlyOwner {
        if (value == address(0)) revert InvalidConfiguration();
        issuer = value;
        emit IssuerSet(value);
    }

    function setEnroller(address value) external onlyOwner {
        if (value == address(0)) revert InvalidConfiguration();
        enroller = value;
        emit EnrollerSet(value);
    }

    function setRegistryGasPrice(uint256 maxGasPrice) external onlyOwner {
        if (maxGasPrice == 0 || maxGasPrice > type(uint64).max) revert InvalidConfiguration();
        registry.setMaxGasPrice(maxGasPrice);
    }

    function requestVaultWithdrawal(uint256 amount) external onlyOwner {
        if (!paused) revert PauseRequired();
        if (amount == 0) revert InvalidConfiguration();
        registry.withdraw(amount);
    }

    function claimVaultWithdrawal() external onlyOwner {
        if (!paused) revert PauseRequired();
        registry.claim();
    }

    receive() external payable {
        if (msg.sender != address(registry)) revert RegistryRequired();
    }

    function recoverWithdrawnFunds(address payable recipient, uint256 amount) external onlyOwner {
        if (recipient == address(0) || amount == 0 || amount > address(this).balance) revert InvalidConfiguration();
        (bool sent,) = recipient.call{value: amount}("");
        if (!sent) revert RecoveryTransferFailed();
    }

    function setWalletEnabled(address wallet, bool enabled) external onlyOwner {
        if (quotas[wallet].limit == 0) revert WalletNotEnrolled();
        quotas[wallet].enabled = enabled;
        emit WalletEnabled(wallet, enabled);
    }

    function setBudgets(uint256 globalLimitWei, uint256 demoLimitWei) external onlyOwner {
        if (
            demoLimitWei > globalLimitWei || demoLimitWei < demoAllocatedWei
                || globalLimitWei - demoLimitWei < allocatedWei - demoAllocatedWei
        ) revert BudgetExceeded();
        globalBudgetWei = globalLimitWei;
        demoBudgetWei = demoLimitWei;
        emit BudgetsSet(globalLimitWei, demoLimitWei);
    }

    /// @notice Adds a reservation for a wallet. Disabling a wallet preserves its allocation.
    function grantQuota(address wallet, uint32 attempts, uint256 allocationWei) external onlyOwner {
        if (allocationWei > globalBudgetWei - demoBudgetWei - (allocatedWei - demoAllocatedWei)) {
            revert BudgetExceeded();
        }
        _grant(wallet, attempts, allocationWei, false);
    }

    function enrollDemo(address wallet) external {
        if (msg.sender != enroller) revert EnrollerRequired();
        if (paused) revert SponsorPaused();
        if (quotas[wallet].limit != 0) revert AlreadyEnrolled();
        if (demoWalletBudgetWei > demoBudgetWei - demoAllocatedWei) revert BudgetExceeded();
        demoAllocatedWei += demoWalletBudgetWei;
        _grant(wallet, demoAttempts, demoWalletBudgetWei, true);
    }

    function _grant(address wallet, uint32 attempts, uint256 allocationWei, bool demo) private {
        if (wallet == address(0) || attempts == 0 || allocationWei == 0) revert InvalidConfiguration();
        WalletQuota storage quota = quotas[wallet];
        if (quota.limit == 0) quota.enabled = true;
        quota.limit += attempts;
        quota.allocationWei += allocationWei;
        quota.reservedWei += allocationWei;
        allocatedWei += allocationWei;
        emit QuotaGranted(wallet, attempts, allocationWei, demo);
    }

    function _preview(PaymentContext calldata ctx) private view returns (bool, bytes4, uint256) {
        if (paused || ctx.chainId != block.chainid || ctx.calls.length != 1 || !_hasAttempt(ctx)) {
            return (false, 0, 0);
        }
        SponsoredCall calldata action = ctx.calls[0];
        if (action.value != 0 || action.data.length < 4 || action.to.code.length == 0) return (false, 0, 0);

        bytes4 selector = bytes4(action.data[:4]);
        Rule storage rule = rules[action.to][selector];
        if (
            !rule.enabled || ctx.gasLimit == 0 || ctx.gasLimit > rule.gasLimit || ctx.maxFeePerGas == 0
                || ctx.maxFeePerGas > rule.feeCap || ctx.maxPriorityFeePerGas > ctx.maxFeePerGas
        ) return (false, selector, 0);

        uint256 exposureWei = uint256(ctx.gasLimit) * ctx.maxFeePerGas;
        if (exposureWei > quotas[ctx.sender].reservedWei || !_validVoucher(ctx, action)) return (false, selector, 0);
        return (true, selector, exposureWei);
    }

    function _hasAttempt(PaymentContext calldata ctx) private view returns (bool) {
        WalletQuota storage quota = quotas[ctx.sender];
        return quota.enabled && quota.used < quota.limit && !usedNonces[ctx.sender][ctx.nonce];
    }

    function _validVoucher(PaymentContext calldata ctx, SponsoredCall calldata action) private view returns (bool) {
        if (ctx.payerData.length != 73) return false;
        uint64 expiry = uint64(bytes8(ctx.payerData[:8]));
        if (expiry < block.timestamp) return false;

        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(
                VOUCHER_TYPEHASH, ctx.sender, ctx.nonce, action.to, action.value, keccak256(action.data),
                ctx.gasLimit, ctx.maxFeePerGas, ctx.maxPriorityFeePerGas, expiry
            ))
        );
        bytes32 r = bytes32(ctx.payerData[8:40]);
        bytes32 s = bytes32(ctx.payerData[40:72]);
        uint8 v = uint8(ctx.payerData[72]);
        (address recovered, ECDSA.RecoverError error,) = ECDSA.tryRecover(digest, v, r, s);
        return error == ECDSA.RecoverError.NoError && recovered == issuer;
    }
}
