const { execSync, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");

const PROXY_URL = "rpc://127.0.0.1:3000/json-rpc";
const ELECTRUM_URL = "tcp://localhost:50001";
const BITCOIND_URL = "http://127.0.0.1:18443";
const BITCOIND_AUTH = {
    UserPass: { username: "user", password: "default_password" },
};
const COMPOSE_FILE = "./rgb-lib/tests/compose.yaml";
const EVM_RPC_URL = "http://127.0.0.1:8545";
// EIP-155 chain ID of the anvil node
const EVM_CHAIN_ID = 31337n;
// anvil's first pre-funded account (a well-known development key)
const EVM_PRIVATE_KEY =
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
// blocks to mine on anvil for the latest block to become finalized
const EVM_FINALITY_DEPTH = 64;
// blocks a mint leaves for its lock, after the latest one when it begins
const MINT_LOCK_BLOCKS = 1000;

const platform = os.platform();
const arch = os.arch();

const rgblib = require(`@rgb-tools/rgb-lib-${platform}-${arch}`);

// JSON.stringify doesn't support BigInt, used by the bindings for integers
function toJson(value) {
    return JSON.stringify(value, (key, val) =>
        typeof val === "bigint" ? val.toString() : val,
    );
}

function mine(numBlocks) {
    try {
        execSync(`./rgb-lib/tests/regtest.sh mine ${numBlocks}`);
        console.log("Mined " + numBlocks + " blocks");
    } catch (e) {
        throw new Error(`Unable to mine: ${e}`);
    }
}

function sendToAddress(address, amt) {
    try {
        let res = execSync(
            `./rgb-lib/tests/regtest.sh sendtoaddress ${address} ${amt}`,
        );
        console.log("Sent, TXID: " + res.toString().trim());
    } catch (e) {
        throw new Error(`Unable to send bitcoins: ${e}`);
    }
}

function sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// run a command in the anvil container, returning its (trimmed) output
function anvilExec(args) {
    const res = spawnSync(
        "docker",
        ["compose", "-f", COMPOSE_FILE, "exec", "-T", "anvil", ...args],
        { encoding: "utf8" },
    );
    if (res.error || res.status !== 0) {
        throw new Error(
            `Unable to run ${args[0]} ${args[1]}: ${res.error || res.stderr}`,
        );
    }
    // forge may print to either stdout or stderr
    return `${res.stdout}\n${res.stderr}`.trim();
}

function cast(args) {
    return anvilExec(["cast", ...args, "--rpc-url", EVM_RPC_URL]).split(
        "\n",
    )[0];
}

function castSend(contract, sig, args) {
    cast(["send", contract, sig, ...args, "--private-key", EVM_PRIVATE_KEY]);
}

// deploy a contract from rgb-lib/tests/contracts, returning its address
function forgeCreate(target, constructorArgs) {
    let args = [
        "forge",
        "create",
        `/contracts/${target}`,
        "--rpc-url",
        EVM_RPC_URL,
        "--private-key",
        EVM_PRIVATE_KEY,
        "--cache-path",
        "/tmp/forge-cache",
        "--out",
        "/tmp/forge-out",
        "--root",
        "/tmp",
        "--contracts",
        "/contracts",
        "--remappings=@openzeppelin/=/tmp/lib/openzeppelin-contracts/",
        "--broadcast",
    ];
    if (constructorArgs.length > 0) {
        args.push("--constructor-args", ...constructorArgs);
    }
    const line = anvilExec(args)
        .split("\n")
        .find((l) => l.includes("Deployed to:"));
    if (!line) {
        throw new Error(`Unable to find the address of ${target}`);
    }
    return line.split("Deployed to:")[1].trim();
}

// deploy an ERC-20 token and a bridge contract locking it on anvil
function deployTokenAndBridge() {
    anvilExec([
        "sh",
        "-c",
        "test -f /tmp/lib/.openzeppelin-installed || { forge install OpenZeppelin/openzeppelin-contracts --root /tmp --no-git && touch /tmp/lib/.openzeppelin-installed; }",
    ]);
    // the bridge reads the block number of a lock from the Arbitrum system
    // precompile, which anvil doesn't have: install a mock in its place
    const arbSys = forgeCreate("MockArbSys.sol:MockArbSys", []);
    cast([
        "rpc",
        "anvil_setCode",
        "0x0000000000000000000000000000000000000064",
        cast(["code", arbSys]),
    ]);
    const token = forgeCreate("TestERC20.sol:TestERC20", [
        "Bridged Token",
        "BRG",
        "18",
        "1000000",
    ]);
    const bridge = forgeCreate("MinimalBridge.sol:MinimalBridge", [token]);
    console.log(`Deployed token ${token} and bridge ${bridge}`);
    return [token, bridge];
}

function evmBlockNumber() {
    return Number(cast(["block-number"]));
}

function evmMine(numBlocks) {
    cast(["rpc", "anvil_mine", `0x${numBlocks.toString(16)}`]);
    console.log("Mined " + numBlocks + " EVM blocks");
}

// lock tokens on the bridge for a mint, with no deadline of its own
function lockMint(token, bridge, amount, lockId) {
    castSend(token, "approve(address,uint256)", [bridge, amount.toString()]);
    castSend(bridge, "fundsIn(uint256,uint256,uint64)", [
        amount.toString(),
        `0x${lockId}`,
        "18446744073709551615",
    ]);
    console.log("Locked " + amount + " tokens for lock " + lockId);
}

// refresh until a transfer changes status, as the counterparty may need time
function waitForRefresh(wallet, online) {
    for (let i = 0; i < 30; i++) {
        const res = wallet.refresh(online, null, [], false);
        if (Object.values(res).some((t) => t.updatedStatus !== null)) {
            return;
        }
        sleep(1000);
    }
    throw new Error("Timeout waiting for refresh");
}

function mineAndRefresh(wallet, online) {
    mine(1);
    wallet.refresh(online, null, [], false);
}

function onlineOptions() {
    return {
        indexerConfig: { Electrum: { url: ELECTRUM_URL } },
        skipConsistencyCheck: false,
        vanillaSyncLookback: 20n,
        failedWitnessReceiveGraceSecs: 604800n,
        proxyAuthKeys: {},
        // the EVM chain to use for BFA mints, by EIP-155 chain ID
        evmChains: {
            [EVM_CHAIN_ID]: {
                rpcUrl: EVM_RPC_URL,
                minMintLockBlocks: 2n,
                maxMintLockBlocks: 1000000n,
            },
        },
    };
}

/* Run this method and monitor memory usage to check there are no memory leaks */
function checkMemoryLeak() {
    for (let i = 0; i < 50; i++) {
        let [wallet, online] = initWallet(null);
        wallet.drop();
    }
}

function initWallet(vanillaKeychain) {
    let bitcoinNetwork = rgblib.BitcoinNetwork.Regtest;
    let witnessVersion = rgblib.WitnessVersion.Taproot;
    let keys = rgblib.generateKeys(bitcoinNetwork, witnessVersion);
    console.log("Keys: " + toJson(keys));

    let restoredKeys = rgblib.restoreKeys(
        bitcoinNetwork,
        keys.mnemonic,
        witnessVersion,
    );
    console.log("Restored keys: " + toJson(restoredKeys));

    let singlesigKeys = {
        accountXpubVanilla: keys.accountXpubVanilla,
        accountXpubColored: keys.accountXpubColored,
        vanillaKeychain: vanillaKeychain,
        masterFingerprint: keys.masterFingerprint,
        mnemonic: keys.mnemonic,
    };
    let walletData = {
        dataDir: "./data",
        bitcoinNetwork: bitcoinNetwork,
        databaseType: rgblib.DatabaseType.Sqlite,
        maxAllocationsPerUtxo: 1n,
        supportedSchemas: [
            rgblib.AssetSchema.Cfa,
            rgblib.AssetSchema.Nia,
            rgblib.AssetSchema.Uda,
            rgblib.AssetSchema.Ifa,
            rgblib.AssetSchema.Bfa,
        ],
        allowRecklessSchemas: false,
    };
    console.log("Creating wallet...");
    let wallet = new rgblib.Wallet(
        new rgblib.WalletData(walletData),
        new rgblib.SinglesigKeys(singlesigKeys),
    );
    console.log("Wallet created");

    let btcBalance = wallet.getBtcBalance(null, true);
    console.log("BTC balance (no online): " + toJson(btcBalance));

    let address = wallet.getAddress();
    console.log("Address: " + address);

    sendToAddress(address, 1);

    console.log("Wallet is going online...");
    let online = wallet.goOnline(onlineOptions());
    console.log("Wallet went online");

    btcBalance = wallet.getBtcBalance(online, false);
    console.log("BTC balance: " + toJson(btcBalance));

    let created = wallet.createUtxos(online, false, 25n, null, 1n, false);
    console.log("Created " + toJson(created) + " UTXOs");

    return [wallet, online, walletData, singlesigKeys];
}

function main() {
    let protocol = rgblib.checkIndexerUrl(
        ELECTRUM_URL,
        null,
        rgblib.BitcoinNetwork.Regtest,
    );
    console.log("Indexer protocol: " + toJson(protocol));
    protocol = rgblib.checkIndexerUrl(
        BITCOIND_URL,
        BITCOIND_AUTH,
        rgblib.BitcoinNetwork.Regtest,
    );
    console.log("Indexer protocol: " + toJson(protocol));

    let [token, bridge] = deployTokenAndBridge();

    let [wallet, online, walletData, singlesigKeys] = initWallet(null);

    let asset1 = wallet.issueAssetNIA("USDT", "Tether", 2n, [777n, 66n]);
    console.log("Issued a NIA asset " + toJson(asset1));

    let asset2 = wallet.issueAssetCFA("Cfa", "desc", 2n, [777n], null);
    console.log("Issued a CFA asset: " + toJson(asset2));

    let asset3 = wallet.issueAssetUDA(
        "TKN",
        "Token",
        null,
        2n,
        "README.md",
        [],
    );
    console.log("Issued a UDA asset: " + toJson(asset3));

    // an IFA asset with an inflation right and a link right
    let asset4 = wallet.issueAssetIFA(
        "IFA",
        "Inflatable",
        2n,
        [1000n],
        [500n],
        null,
        true,
        null,
        false,
    );
    console.log("Issued an IFA asset: " + toJson(asset4));

    // a second IFA asset, linked from the first one (e.g. replacing it)
    let asset5 = wallet.issueAssetIFA(
        "IFAV2",
        "Inflatable v2",
        2n,
        [1000n],
        [],
        null,
        true,
        asset4.assetId,
        false,
    );
    console.log("Issued an IFA asset: " + toJson(asset5));

    // a BFA asset, bridged from the bridge contract on the EVM chain, with 2
    // mint rights as each mint spends one and the last one cannot be spent
    let asset6 = wallet.issueAssetBFA(
        "BFA",
        "Bridged",
        2n,
        2n,
        EVM_CHAIN_ID,
        bridge,
        null,
        false,
        asset5.assetId,
        false,
    );
    console.log("Issued a BFA asset: " + toJson(asset6));

    let assets1 = wallet.listAssets([
        rgblib.AssetSchema.Nia,
        rgblib.AssetSchema.Cfa,
    ]);
    console.log("Assets: " + toJson(assets1));

    let assets2 = wallet.listAssets([]);
    console.log("Assets: " + toJson(assets2));

    let [rcvWallet, rcvOnline, _rcvWalletData] = initWallet(3n);

    const now = BigInt(Math.floor(Date.now() / 1000));
    // invoices need at least 15 minutes left when sending
    const rcvExpirationTimestamp = now + 86400n;
    // the send must expire at least 5 minutes in the future and at least 10
    // minutes before the earliest invoice expiration
    const sendExpirationTimestamp = now + 3600n;
    let receiveData1 = rcvWallet.blindReceive(
        rcvOnline,
        null,
        { Fungible: 100n },
        rgblib.ReceiveAmountPolicy.Exact,
        rcvExpirationTimestamp,
        [PROXY_URL],
        1n,
        null,
        null,
    );
    console.log("Receive data: " + toJson(receiveData1));

    let receiveData2 = rcvWallet.witnessReceive(
        rcvOnline,
        null,
        { Fungible: 50n },
        rgblib.ReceiveAmountPolicy.Whatever,
        rcvExpirationTimestamp,
        [PROXY_URL],
        1n,
        rgblib.Encryption.Optional,
        null,
        null,
    );
    console.log("Receive data: " + toJson(receiveData2));

    let invoiceData1 = rgblib.invoiceData(receiveData1.invoice);
    console.log("Invoice data: " + toJson(invoiceData1));
    let invoiceData2 = rgblib.invoiceData(receiveData2.invoice);
    console.log("Invoice data: " + toJson(invoiceData2));

    let recipientMap = {
        [asset1.assetId]: [
            {
                recipientId: invoiceData1.recipientId,
                witnessData: null,
                assignment: { Fungible: 100n },
                transportEndpoints: invoiceData1.transportEndpoints,
                publicKey: invoiceData1.publicKey,
                encryption: invoiceData1.encryption,
                expirationTimestamp: invoiceData1.expirationTimestamp,
            },
        ],
        [asset2.assetId]: [
            {
                recipientId: invoiceData2.recipientId,
                witnessData: {
                    amountSat: 1500n,
                    blinding: null,
                },
                assignment: { Fungible: 50n },
                transportEndpoints: invoiceData2.transportEndpoints,
                publicKey: invoiceData2.publicKey,
                encryption: invoiceData2.encryption,
                expirationTimestamp: invoiceData2.expirationTimestamp,
            },
        ],
    };

    let sendResult = wallet.send(
        online,
        recipientMap,
        false,
        2n,
        1n,
        sendExpirationTimestamp,
        PROXY_URL,
    );
    console.log("Sent: " + toJson(sendResult));

    rcvWallet.refresh(rcvOnline, null, [], false);
    wallet.refresh(online, null, [], false);

    mine(1);

    rcvWallet.refresh(rcvOnline, null, [], false);
    wallet.refresh(online, null, [], false);

    let rcvAssets = rcvWallet.listAssets([]);
    console.log("Assets: " + toJson(rcvAssets));

    let rcvAssetBalance = rcvWallet.getAssetBalance(asset1.assetId);
    console.log("Asset balance: " + toJson(rcvAssetBalance));

    wallet.sync(online, {
        keychain: rgblib.SyncKeychain.Colored,
        strategy: rgblib.SyncStrategy.FullSync,
    });

    wallet.sync(online, {
        keychain: { Vanilla: { lookback: 20n } },
        strategy: rgblib.SyncStrategy.FastSync,
    });

    let transfers = wallet.listTransfers({ Id: asset1.assetId }, null);
    console.log("Transfers: " + toJson(transfers));
    transfers = wallet.listTransfers("AnyOrNone", {
        Txid: sendResult.txid,
    });
    console.log("Transfers (send TXID): " + toJson(transfers));

    // inspect and validate the sent consignment, without a wallet
    let consignmentPath = transfers.find(
        (t) => t.consignmentPath !== null,
    ).consignmentPath;
    let inspection = rgblib.inspectConsignment(consignmentPath, {
        Witness: sendResult.txid,
    });
    console.log("Consignment inspection: " + toJson(inspection));
    let validation = rgblib.validateConsignment(
        consignmentPath,
        { Electrum: { url: ELECTRUM_URL } },
        {},
        1n,
        { bitcoinNetwork: rgblib.BitcoinNetwork.Regtest, offchainTxid: null },
    );
    console.log("Consignment validation: " + toJson(validation));

    // inflate the IFA asset, first in steps then in one go
    let inflateBegin = wallet.inflateBegin(
        online,
        asset4.assetId,
        [100n],
        2n,
        1n,
        false,
    );
    console.log("Inflate begin: " + toJson(inflateBegin));
    // inspect the operation before signing it, without a wallet: the fascia
    // file holds the RGB data the PSBT commits to, and the schema of the asset
    // lets the structure of its transitions be checked too
    let fasciaInspection = rgblib.inspectFascia(
        inflateBegin.psbt,
        inflateBegin.details.fasciaPath,
        inflateBegin.details.entropy,
        // limits on the fascia size (1 MiB) and on the number of its bundles
        1048576n,
        10n,
        rgblib.BitcoinNetwork.Regtest,
        { [asset4.assetId]: rgblib.AssetSchema.Ifa },
    );
    console.log("Fascia inspection: " + toJson(fasciaInspection));
    let inflateResult = wallet.inflateEnd(
        online,
        wallet.signPsbt(inflateBegin.psbt),
    );
    console.log("Inflated: " + toJson(inflateResult));
    mineAndRefresh(wallet, online);
    inflateResult = wallet.inflate(online, asset4.assetId, [50n], 2n, 1n);
    console.log("Inflated: " + toJson(inflateResult));
    mineAndRefresh(wallet, online);

    // burn some of the IFA asset, first in steps then in one go
    let burnBegin = wallet.burnBegin(
        online,
        asset4.assetId,
        10n,
        // burn reason: 32 bytes, hex-encoded
        "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        2n,
        1n,
        false,
    );
    console.log("Burn begin: " + toJson(burnBegin));
    let burnResult = wallet.burnEnd(online, wallet.signPsbt(burnBegin.psbt));
    console.log("Burned: " + toJson(burnResult));
    mineAndRefresh(wallet, online);
    burnResult = wallet.burn(online, asset4.assetId, 5n, null, 2n, 1n);
    console.log("Burned: " + toJson(burnResult));
    mineAndRefresh(wallet, online);

    let ifaBalance = wallet.getAssetBalance(asset4.assetId);
    console.log("IFA asset balance: " + toJson(ifaBalance));

    // link the first IFA asset to the second one, in steps, and the second
    // one to the BFA asset, in one go
    let linkBegin = wallet.linkBegin(
        online,
        asset4.assetId,
        asset5.assetId,
        2n,
        1n,
        // check the contract to link to, and don't just simulate the link
        false,
        false,
    );
    console.log("Link begin: " + toJson(linkBegin));
    let linkResult = wallet.linkEnd(online, wallet.signPsbt(linkBegin.psbt));
    console.log("Linked: " + toJson(linkResult));
    mineAndRefresh(wallet, online);
    linkResult = wallet.link(
        online,
        asset5.assetId,
        asset6.assetId,
        2n,
        1n,
        false,
    );
    console.log("Linked: " + toJson(linkResult));
    mineAndRefresh(wallet, online);

    // not a mint receive, so nothing to lock for
    let receivedMints = rcvWallet.getReceivedMint(receiveData1.recipientId);
    console.log("Received mints: " + toJson(receivedMints));

    // mint BFA assets to the receiver wallet (which doesn't know the asset yet,
    // so it can't specify its ID)
    let mintReceiveData = rcvWallet.blindReceive(
        rcvOnline,
        null,
        { Fungible: 100n },
        rgblib.ReceiveAmountPolicy.Exact,
        rcvExpirationTimestamp,
        [PROXY_URL],
        1n,
        null,
        null,
    );
    let mintInvoiceData = rgblib.invoiceData(mintReceiveData.invoice);
    let mintBegin = wallet.mintBegin(
        online,
        asset6.assetId,
        {
            recipientId: mintInvoiceData.recipientId,
            witnessData: null,
            assignment: { Fungible: 100n },
            transportEndpoints: mintInvoiceData.transportEndpoints,
            publicKey: mintInvoiceData.publicKey,
            encryption: mintInvoiceData.encryption,
            // the mint expires with its before block, not with a timestamp
            expirationTimestamp: null,
        },
        // the lock has to be included on the EVM chain before this block
        BigInt(evmBlockNumber() + MINT_LOCK_BLOCKS),
        2n,
        1n,
        PROXY_URL,
    );
    console.log("Mint begin: " + toJson(mintBegin));

    // the recipient checks the mint right away and tells what the lock has to
    // match, while it waits for the lock to accept it
    rcvWallet.refresh(rcvOnline, null, [], false);
    // the invoice isn't reused, so a single mint pays it
    receivedMints = rcvWallet.getReceivedMint(mintInvoiceData.recipientId);
    console.log("Received mints: " + toJson(receivedMints));
    if (receivedMints.length !== 1) {
        throw new Error(
            "Expected 1 received mint, got " + receivedMints.length,
        );
    }
    let receivedMint = receivedMints[0];

    // lock the tokens on the bridge, then make the lock final
    lockMint(token, bridge, receivedMint.amount, receivedMint.lockId);
    evmMine(EVM_FINALITY_DEPTH);

    // the recipient accepts the mint, then the minter broadcasts it
    waitForRefresh(rcvWallet, rcvOnline);
    let mintResult = wallet.mintEnd(online, wallet.signPsbt(mintBegin.psbt));
    console.log("Minted: " + toJson(mintResult));
    mine(1);
    waitForRefresh(rcvWallet, rcvOnline);
    wallet.refresh(online, null, [], false);
    let bfaBalance = rcvWallet.getAssetBalance(asset6.assetId);
    console.log("BFA asset balance: " + toJson(bfaBalance));

    // export the UDA contract and import it into the receiver wallet, which
    // doesn't know the asset yet, providing the media files of the contract
    let contractsDir = "./data/contracts";
    fs.mkdirSync(contractsDir, { recursive: true });
    let contractPath = wallet.exportContract(asset3.assetId, contractsDir);
    console.log("Exported contract: " + contractPath);
    let udaMetadata = wallet.getAssetMetadata(asset3.assetId);
    rcvWallet.importContract(contractPath, [udaMetadata.token.media.filePath]);
    let udaBalance = rcvWallet.getAssetBalance(asset3.assetId);
    console.log("Imported UDA asset balance: " + toJson(udaBalance));

    let transactions = wallet.listTransactions(online, true);
    console.log("Transactions: " + toJson(transactions));
    transactions = wallet.listTransactions(null, true);
    console.log("Transactions (no online): " + toJson(transactions));

    let unspents = rcvWallet.listUnspents(rcvOnline, false, false);
    console.log("Unspents: " + toJson(unspents));
    unspents = rcvWallet.listUnspents(null, false, true);
    console.log("Unspents (no online): " + toJson(unspents));

    try {
        let feeEstimation = wallet.getFeeEstimation(online, 7n);
        console.log("Fee estimation: " + toJson(feeEstimation));
    } catch (e) {
        console.log("Error getting fee estimation: " + e);
    }

    let txid = wallet.sendBtc(online, rcvWallet.getAddress(), 700n, 3n, false);
    console.log("Sent BTC, txid: " + txid);

    // prepare a BTC send without persisting it, then sign and finalize it
    let sendBtcPsbt = wallet.sendBtcBegin(
        online,
        rcvWallet.getAddress(),
        800n,
        3n,
        false,
        true,
    );
    let finalizedPsbt = wallet.finalizePsbt(wallet.signPsbt(sendBtcPsbt));
    console.log("Finalized PSBT: " + finalizedPsbt);

    sendBtcPsbt = wallet.sendBtcBegin(
        online,
        rcvWallet.getAddress(),
        900n,
        3n,
        false,
        false,
    );
    txid = wallet.sendBtcEnd(online, wallet.signPsbt(sendBtcPsbt));
    console.log("Sent BTC in steps, txid: " + txid);

    // drain the receiver wallet, which is not used anymore after this
    let drainPsbt = rcvWallet.drainToBegin(
        rcvOnline,
        wallet.getAddress(),
        2n,
        false,
    );
    txid = rcvWallet.drainToEnd(rcvOnline, rcvWallet.signPsbt(drainPsbt));
    console.log("Drained receiver wallet, txid: " + txid);

    // backup
    let backupPath = "./data/backup.rgb-lib";
    let backupPass = "password";
    fs.unlink(backupPath, (_err) => {});
    console.log("Performing backup...");
    wallet.backup(backupPath, backupPass);

    // drop existing wallets and avoid memory leaks
    console.log("Dropping wallets...");
    wallet.drop();
    rcvWallet.drop();

    // load the wallet back from its data directory
    console.log("Loading wallet...");
    wallet = rgblib.Wallet.load(
        walletData.dataDir,
        singlesigKeys.masterFingerprint,
        singlesigKeys.mnemonic,
    );
    assets2 = wallet.listAssets([]);
    console.log("Assets (loaded wallet): " + toJson(assets2));
    wallet.drop();

    // restore
    console.log("Restoring backup...");
    let restoreDir = "./data/restored";
    fs.rmdir(restoreDir, (_err) => {});
    rgblib.restoreBackup(backupPath, backupPass, restoreDir);

    // check restored wallet
    console.log("Instantiating restored wallet...");
    walletData.dataDir = restoreDir;
    wallet = new rgblib.Wallet(
        new rgblib.WalletData(walletData),
        new rgblib.SinglesigKeys(singlesigKeys),
    );
    online = wallet.goOnline(onlineOptions());
    assets2 = wallet.listAssets([]);
    console.log("Assets: " + toJson(assets2));

    // these avoid memory leaks, unnecessary here since the program exits
    console.log("Dropping wallets...");
    wallet.drop();
}

try {
    main();
} catch (e) {
    console.error("Error running example: " + e);
    process.exit(1);
}
