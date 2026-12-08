// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice A controlled target for the Atlantic boundary-verification command.
contract BoundaryFixture {
    error PositiveValueRequired();

    event Recorded(address indexed wallet, uint256 value);

    function record(uint256 value) external {
        if (value == 0) revert PositiveValueRequired();
        emit Recorded(msg.sender, value);
    }
}
