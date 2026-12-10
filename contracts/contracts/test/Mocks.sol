// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

contract MockToken {
    string public name = "Mock";
    string public symbol = "MOCK";
    uint8 public decimals = 18;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public feeBps; // fee-on-transfer simulation
    bool public noReturn;  // USDT-style
    bool public paused;    // transfers revert (pause / blocklist)

    function setFee(uint256 bps) external { feeBps = bps; }
    function setNoReturn(bool v) external { noReturn = v; }
    function setPaused(bool v) external { paused = v; }
    function mint(address to, uint256 amt) external { balanceOf[to] += amt; }
    function approve(address s, uint256 amt) external returns (bool) { allowance[msg.sender][s] = amt; return true; }

    function _move(address from, address to, uint256 amt) internal {
        require(!paused, "paused");
        require(balanceOf[from] >= amt, "bal");
        balanceOf[from] -= amt;
        uint256 fee = amt * feeBps / 10000;
        balanceOf[to] += amt - fee;
    }
    function transfer(address to, uint256 amt) external returns (bool) {
        _move(msg.sender, to, amt);
        if (noReturn) assembly { return(0, 0) }
        return true;
    }
    function transferFrom(address from, address to, uint256 amt) external returns (bool) {
        require(allowance[from][msg.sender] >= amt, "allow");
        allowance[from][msg.sender] -= amt;
        _move(from, to, amt);
        if (noReturn) assembly { return(0, 0) }
        return true;
    }
}

interface IVault {
    function execute(address, address, bytes32, address, uint256, bytes32) external;
    function claim(address, address) external;
}

/// Receives ETH and tries to re-enter the vault.
/// Local test chains only: a plain 6-decimal dollar token so the token path can be tried without mainnet.
contract TestUSD is MockToken {
    constructor() { name = "Test USD"; symbol = "tUSD"; decimals = 6; }
}

contract Reenterer {
    address public vault;
    bool public tried;
    bool public reentered;
    constructor(address v) { vault = v; }
    receive() external payable {
        if (!tried) {
            tried = true;
            try IVault(vault).execute(address(this), address(0), bytes32(0), address(this), 1, bytes32(uint256(1))) {
                reentered = true;
            } catch {}
        }
    }
}

contract Rejecter {
    bool public accept;
    function setAccept(bool a) external { accept = a; }
    receive() external payable { if (!accept) revert("no"); }
    function pull(address vault, address to) external { IVault(vault).claim(address(0), to); }
}

/// Burns every bit of gas it is given.
contract GasBurner {
    receive() external payable { while (true) {} }
}

/// Test-only token that behaves like a launched token: Transfer events, burn(), and a payable buy()
/// standing in for a DEX swap paid in ETH (1 wei buys 1000 base units).
contract TestBurnToken {
    string public name = "Test Burn";
    string public symbol = "tBURN";
    uint8 public decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    event Transfer(address indexed from, address indexed to, uint256 value);
    function mint(address to, uint256 amt) external { totalSupply += amt; balanceOf[to] += amt; emit Transfer(address(0), to, amt); }
    function transfer(address to, uint256 amt) external returns (bool) {
        require(balanceOf[msg.sender] >= amt, "bal");
        balanceOf[msg.sender] -= amt; balanceOf[to] += amt; emit Transfer(msg.sender, to, amt); return true;
    }
    function burn(uint256 amt) external {
        require(balanceOf[msg.sender] >= amt, "bal");
        balanceOf[msg.sender] -= amt; totalSupply -= amt; emit Transfer(msg.sender, address(0), amt);
    }
    function buy() external payable {
        uint256 amt = msg.value * 1000;
        totalSupply += amt; balanceOf[address(this)] += amt; emit Transfer(address(0), address(this), amt);
        balanceOf[address(this)] -= amt; balanceOf[msg.sender] += amt; emit Transfer(address(this), msg.sender, amt);
    }
}
