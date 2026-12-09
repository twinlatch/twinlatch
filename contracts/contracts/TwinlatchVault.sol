// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20Min {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title TwinlatchVault
/// @notice Non-custodial vault. Moving funds out needs two factors:
///         (1) the depositor's wallet (a transaction from it, or its EIP-712 signature), and
///         (2) a 32-byte secret `s` that never leaves the depositor's device until it is used.
///
/// Key material, derived from the secret (LINKS = 128):
///   link[0]     = keccak256(abi.encode(TAG_LINK, s))
///   link[i + 1] = keccak256(abi.encode(link[i]))
///   head        = link[LINKS]
///   commitment  = keccak256(abi.encode(TAG_COMMIT, head, depositor, nonce, vault, chainId))
///   intent      = keccak256(abi.encode(TAG_INTENT, s, asset, recipient, amount, next, nonce, depositor, vault, chainId))
///
/// Moving funds is two steps (the first one sealed):
///   0. seal: anyone posts keccak256(abi.encode(TAG_SEAL, depositor, link, intent)). It hides the link.
///   1. announce: the wallet reveals the next unused link (link[LINKS-1], then link[LINKS-2], ...) and pins a
///      plan hash. A link proves knowledge of the secret, and every link works once only, so a thief who holds
///      the wallet and reads old links from the chain still cannot announce or freeze the account.
///      The announcement must match a seal posted at an EARLIER timestamp. A thief who copies the link from a
///      pending announce has no earlier seal for it, so he cannot front-run the depositor and freeze the account;
///      and if he drops the depositor's announce (same wallet, same nonce) and announces his own plan with the
///      copied link, the depositor announces again: a plan with an older seal replaces the live one.
///      A live announcement cannot be replaced for ANNOUNCE_TTL, and can only be executed during the first
///      EXECUTE_WINDOW of it. The hour in between, when neither works, means a secret revealed for an old plan can
///      never race a fresh announcement.
///   2. execute: anyone (the depositor or a relayer paying gas) reveals `s` at a later timestamp. `s` must match
///      the commitment and the pinned plan. Once `s` checks out the account ALWAYS rotates to `next`, so a
///      revealed secret is never left guarding funds: a transfer that fails is parked for the recipient to claim.
///
/// What to move, how much and where are chosen at withdrawal time, so one secret covers every asset.
/// `amount == 0` rotates the secret without moving anything.
contract TwinlatchVault {
    address public constant NATIVE = address(0);
    uint256 public constant ANNOUNCE_TTL = 1 days;
    uint256 public constant EXECUTE_WINDOW = ANNOUNCE_TTL - 1 hours;
    uint256 public constant LINKS = 128;

    bytes32 public constant TAG_LINK = keccak256("TwinlatchVault.link.v1");
    bytes32 public constant TAG_COMMIT = keccak256("TwinlatchVault.commitment.v1");
    bytes32 public constant TAG_INTENT = keccak256("TwinlatchVault.intent.v1");
    bytes32 public constant TAG_SEAL = keccak256("TwinlatchVault.seal.v1");

    bytes32 public constant ANNOUNCE_TYPEHASH =
        keccak256("Announce(address depositor,bytes32 link,bytes32 intent,uint256 nonce,uint256 deadline)");
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    uint256 private constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    struct Announcement {
        bytes32 intent;
        uint64 timestamp;
        uint64 sealedAt; // when this plan's seal was posted: an older seal for the same link may replace the plan
    }

    mapping(address depositor => bytes32) public commitments;
    mapping(address depositor => uint256) public nonces;
    mapping(address depositor => mapping(address asset => uint256)) public balances;
    mapping(address depositor => Announcement) public announcements;
    /// @notice The last link revealed under the current nonce (0 = none yet).
    mapping(address depositor => bytes32) public lastLink;
    /// @notice Funds whose transfer failed during execute, waiting for the recipient to pull them.
    mapping(address recipient => mapping(address asset => uint256)) public claimable;
    /// @notice Per asset: sum of depositor balances, and sum of parked funds. The vault holds at least both.
    mapping(address asset => uint256) public totalBalances;
    mapping(address asset => uint256) public totalClaimable;
    /// @notice When each seal was first posted (0 = never). A seal is only a hash: posting one reveals nothing.
    mapping(bytes32 seal => uint64) public sealedAt;

    uint256 private _lock = 1;

    event CommitmentSet(address indexed depositor, bytes32 indexed previous, bytes32 indexed next, uint256 nonce);
    event Deposited(address indexed depositor, address indexed asset, uint256 amount);
    event Announced(address indexed depositor, bytes32 indexed intent, uint256 nonce, bytes32 link, uint256 replaceableAt);
    event Executed(
        address indexed depositor, address indexed asset, address indexed recipient, uint256 amount, uint256 nonce
    );
    event Sealed(bytes32 indexed seal);
    event Parked(address indexed recipient, address indexed asset, uint256 amount);
    event Claimed(address indexed recipient, address indexed asset, address to, uint256 amount);

    error ZeroAmount();
    error ZeroAddress();
    error ZeroCommitment();
    error CommitmentAlreadySet();
    error NoCommitment();
    error CommitmentMismatch();
    error WrongLink();
    error WrongSecret();
    error ZeroIntent();
    error NoAnnouncement();
    error AnnouncementPending(uint256 replaceableAt);
    error TooSoon();
    error IntentMismatch();
    error InsufficientBalance(uint256 available, uint256 requested);
    error TransferFailed();
    error BadSignature();
    error Expired();
    error LowGas();
    error Reentrancy();
    error Stale(uint256 executableUntil);
    error BadRecipient();
    error NotSealed();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    // ------------------------------------------------------------------ setup & deposits

    /// @notice Set the first commitment (no funds). Only once per depositor.
    function setCommitment(bytes32 commitment) external {
        _setInitial(commitment);
    }

    /// @notice Deposit the native asset and set the first commitment.
    function depositAndCommit(bytes32 commitment) external payable nonReentrant {
        _setInitial(commitment);
        _credit(msg.sender, NATIVE, msg.value);
    }

    /// @notice Top up the native asset. Reverts unless the active commitment is `expected`,
    ///         so funds never land under a commitment the depositor did not make.
    function deposit(bytes32 expected) external payable nonReentrant {
        _requireCommitment(expected);
        _credit(msg.sender, NATIVE, msg.value);
    }

    /// @notice Deposit an ERC-20 and set the first commitment. Approve first.
    function depositTokenAndCommit(address token, uint256 amount, bytes32 commitment) external nonReentrant {
        _setInitial(commitment);
        _pull(token, amount);
    }

    /// @notice Top up an ERC-20. Same commitment check as `deposit`. Approve first.
    function depositToken(address token, uint256 amount, bytes32 expected) external nonReentrant {
        _requireCommitment(expected);
        _pull(token, amount);
    }

    // ------------------------------------------------------------------ step 0

    /// @notice Post a seal for a coming announcement. Anyone may post one (a relayer for a gas-swept wallet);
    ///         the first posting time is kept, so nobody can push a seal later.
    function seal(bytes32 hash) external {
        if (hash == bytes32(0)) revert ZeroIntent();
        if (sealedAt[hash] == 0) {
            sealedAt[hash] = uint64(block.timestamp);
            emit Sealed(hash);
        }
    }

    function sealOf(address depositor, bytes32 link, bytes32 intent) public pure returns (bytes32) {
        return keccak256(abi.encode(TAG_SEAL, depositor, link, intent));
    }

    // ------------------------------------------------------------------ step 1

    /// @notice Pin a plan, sent from the depositor's wallet.
    function announce(bytes32 link, bytes32 intent) external {
        _announce(msg.sender, link, intent);
    }

    /// @notice Pin a plan with the depositor's EIP-712 signature; anyone may submit it and pay the gas
    ///         (for a wallet whose gas is being swept). Only externally owned accounts can sign.
    function announceBySig(address depositor, bytes32 link, bytes32 intent, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external
    {
        if (block.timestamp > deadline) revert Expired();
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                domainSeparator(),
                keccak256(abi.encode(ANNOUNCE_TYPEHASH, depositor, link, intent, nonces[depositor], deadline))
            )
        );
        if (uint256(s) > HALF_N || (v != 27 && v != 28)) revert BadSignature();
        address signer = ecrecover(digest, v, r, s);
        if (signer == address(0) || signer != depositor) revert BadSignature();
        _announce(depositor, link, intent);
    }

    function _announce(address depositor, bytes32 link, bytes32 intent) private {
        if (intent == bytes32(0)) revert ZeroIntent();
        bytes32 current = commitments[depositor];
        if (current == bytes32(0)) revert NoCommitment();
        uint256 nonce = nonces[depositor];
        uint256 sealTime = sealedAt[sealOf(depositor, link, intent)];
        if (sealTime == 0 || sealTime >= block.timestamp) revert NotSealed();

        Announcement memory cur = announcements[depositor];
        bytes32 prev = lastLink[depositor];
        bool live = cur.intent != bytes32(0) && block.timestamp < uint256(cur.timestamp) + ANNOUNCE_TTL;
        if (live && link == prev) {
            // The live plan's own link, announced again. Whoever copied the link from a pending announce (a key
            // thief who dropped or replaced the depositor's transaction) sealed only after seeing it, so the
            // depositor's seal is always older: a strictly older seal takes the place of the live plan.
            if (sealTime >= cur.sealedAt) revert AnnouncementPending(uint256(cur.timestamp) + ANNOUNCE_TTL);
        } else {
            bytes32 hashed = keccak256(abi.encode(link));
            if (prev == bytes32(0) ? commitmentOf(hashed, depositor, nonce) != current : hashed != prev) revert WrongLink();
            if (live) revert AnnouncementPending(uint256(cur.timestamp) + ANNOUNCE_TTL);
            lastLink[depositor] = link;
        }
        announcements[depositor] = Announcement(intent, uint64(block.timestamp), uint64(sealTime));
        emit Announced(depositor, intent, nonce, link, block.timestamp + ANNOUNCE_TTL);
    }

    // ------------------------------------------------------------------ step 2

    /// @notice Reveal the secret and carry out the announced plan. Anyone may submit it: the plan, including the
    ///         recipient, is fixed by the announcement, so a relayer can only do what the depositor pinned.
    /// @param asset NATIVE (address(0)) or an ERC-20 the account holds.
    /// @param amount 0 rotates the secret only.
    /// @param next commitment for nonce + 1 (never zero: an account always stays guarded).
    function execute(address depositor, address asset, bytes32 secret, address recipient, uint256 amount, bytes32 next)
        external
        nonReentrant
    {
        // Enough gas for a capped transfer plus parking it, so a send can fail but the call cannot run out.
        if (gasleft() < SEND_GAS + 150_000) revert LowGas();
        bytes32 current = commitments[depositor];
        if (current == bytes32(0)) revert NoCommitment();
        uint256 nonce = nonces[depositor];
        if (commitmentOf(headOf(secret), depositor, nonce) != current) revert WrongSecret();

        Announcement memory a = announcements[depositor];
        if (a.intent == bytes32(0)) revert NoAnnouncement();
        if (a.intent != intentOf(secret, asset, recipient, amount, next, nonce, depositor)) revert IntentMismatch();
        // Every check below is fixed by the pinned plan and the depositor's own balance, which only the secret
        // holder can lower, so a plan that passes simulation cannot be made to fail by someone else.
        if (block.timestamp <= a.timestamp) revert TooSoon();
        if (block.timestamp > uint256(a.timestamp) + EXECUTE_WINDOW) revert Stale(uint256(a.timestamp) + EXECUTE_WINDOW);
        if (next == bytes32(0)) revert ZeroCommitment();
        if (amount != 0 && recipient == address(0)) revert ZeroAddress();
        if (recipient == address(this)) revert BadRecipient();

        delete announcements[depositor];
        delete lastLink[depositor];
        if (amount != 0) _debit(depositor, asset, amount);
        nonces[depositor] = nonce + 1;
        commitments[depositor] = next;
        emit CommitmentSet(depositor, current, next, nonce + 1);
        emit Executed(depositor, asset, recipient, amount, nonce);

        // The secret is now spent whatever happens next: a failed transfer is parked, never reverted.
        if (amount != 0 && !_send(asset, recipient, amount)) {
            claimable[recipient][asset] += amount;
            totalClaimable[asset] += amount;
            emit Parked(recipient, asset, amount);
        }
    }

    /// @notice Pull funds parked for msg.sender by a failed transfer, to any address.
    function claim(address asset, address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = claimable[msg.sender][asset];
        if (amount == 0) revert ZeroAmount();
        claimable[msg.sender][asset] = 0;
        totalClaimable[asset] -= amount;
        emit Claimed(msg.sender, asset, to, amount);
        if (!_send(asset, to, amount)) revert TransferFailed();
    }

    /// @notice Retry sending parked funds to their recipient. Anyone may call it, and the funds can only go to
    ///         the recipient itself: this is for recipients that cannot call claim (contracts, exchange deposits).
    function release(address recipient, address asset) external nonReentrant {
        uint256 amount = claimable[recipient][asset];
        if (amount == 0) revert ZeroAmount();
        claimable[recipient][asset] = 0;
        totalClaimable[asset] -= amount;
        emit Claimed(recipient, asset, recipient, amount);
        if (!_send(asset, recipient, amount)) revert TransferFailed();
    }

    // ------------------------------------------------------------------ views

    function linkOf(bytes32 secret, uint256 index) public pure returns (bytes32 h) {
        h = keccak256(abi.encode(TAG_LINK, secret));
        for (uint256 i; i < index; ++i) {
            h = keccak256(abi.encode(h));
        }
    }

    function headOf(bytes32 secret) public pure returns (bytes32) {
        return linkOf(secret, LINKS);
    }

    function commitmentOf(bytes32 head, address depositor, uint256 nonce) public view returns (bytes32) {
        return keccak256(abi.encode(TAG_COMMIT, head, depositor, nonce, address(this), block.chainid));
    }

    function intentOf(
        bytes32 secret,
        address asset,
        address recipient,
        uint256 amount,
        bytes32 next,
        uint256 nonce,
        address depositor
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(TAG_INTENT, secret, asset, recipient, amount, next, nonce, depositor, address(this), block.chainid)
        );
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("TwinlatchVault"), keccak256("1"), block.chainid, address(this)));
    }

    /// @notice One-call account summary for UIs and the CLI.
    function accountOf(address depositor)
        external
        view
        returns (bytes32 commitment, uint256 nonce, bytes32 intent, uint64 announcedAt, bytes32 link)
    {
        Announcement memory a = announcements[depositor];
        return (commitments[depositor], nonces[depositor], a.intent, a.timestamp, lastLink[depositor]);
    }

    // ------------------------------------------------------------------ internals

    function _setInitial(bytes32 commitment) private {
        if (commitment == bytes32(0)) revert ZeroCommitment();
        if (commitments[msg.sender] != bytes32(0)) revert CommitmentAlreadySet();
        commitments[msg.sender] = commitment;
        emit CommitmentSet(msg.sender, bytes32(0), commitment, nonces[msg.sender]);
    }

    function _requireCommitment(bytes32 expected) private view {
        bytes32 current = commitments[msg.sender];
        if (current == bytes32(0)) revert NoCommitment();
        if (current != expected) revert CommitmentMismatch();
    }

    function _credit(address depositor, address asset, uint256 amount) private {
        if (amount == 0) revert ZeroAmount();
        balances[depositor][asset] += amount;
        totalBalances[asset] += amount;
        emit Deposited(depositor, asset, amount);
    }

    function _debit(address depositor, address asset, uint256 amount) private {
        uint256 available = balances[depositor][asset];
        if (available < amount) revert InsufficientBalance(available, amount);
        balances[depositor][asset] = available - amount;
        totalBalances[asset] -= amount;
    }

    /// @dev Credits what actually arrived, so fee-on-transfer tokens stay solvent.
    function _pull(address token, uint256 amount) private {
        if (token == NATIVE) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 before = IERC20Min(token).balanceOf(address(this));
        if (!_tokenCall(token, abi.encodeCall(IERC20Min.transferFrom, (msg.sender, address(this), amount)), gasleft())) {
            revert TransferFailed();
        }
        uint256 received = IERC20Min(token).balanceOf(address(this)) - before;
        _credit(msg.sender, token, received);
    }

    /// @dev Gas for an outgoing transfer is capped, so a recipient or token that burns gas cannot make execute run
    ///      out of gas (which would publish the secret without spending it). Plenty for wallets, Safes and tokens.
    uint256 private constant SEND_GAS = 300_000;

    function _send(address asset, address to, uint256 amount) private returns (bool ok) {
        if (asset == NATIVE) {
            assembly ("memory-safe") {
                ok := call(SEND_GAS, to, amount, 0, 0, 0, 0)
            }
        } else {
            ok = _tokenCall(asset, abi.encodeCall(IERC20Min.transfer, (to, amount)), SEND_GAS);
        }
    }

    /// @dev Accepts tokens that return bool and tokens that return nothing. Never reverts, copies at most 32 bytes back.
    function _tokenCall(address token, bytes memory data, uint256 gasCap) private returns (bool ok) {
        if (token.code.length == 0) return false;
        uint256 word;
        uint256 size;
        assembly ("memory-safe") {
            ok := call(gasCap, token, 0, add(data, 0x20), mload(data), 0, 0)
            size := returndatasize()
            if gt(size, 31) {
                returndatacopy(0, 0, 0x20)
                word := mload(0)
            }
        }
        if (!ok) return false;
        if (size == 0) return true;
        return size >= 32 && word == 1;
    }
}
