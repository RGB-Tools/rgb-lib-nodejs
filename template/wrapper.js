const lib = require("./rgblib");

// integers are BigInt, both as arguments and in the results
const integerRanges = {
    u8: [0n, 255n],
    u16: [0n, 65535n],
    u32: [0n, 4294967295n],
    u64: [0n, 18446744073709551615n],
    i8: [-128n, 127n],
    i16: [-32768n, 32767n],
    i32: [-2147483648n, 2147483647n],
    i64: [-9223372036854775808n, 9223372036854775807n],
};

function isIntegerType(type) {
    return type in integerRanges;
}

function fitsIntegerType(value, type) {
    const [min, max] = integerRanges[type];
    return typeof value === "bigint" && value >= min && value <= max;
}

function checkInteger(value, type, name) {
    if (!fitsIntegerType(value, type)) {
        throw new Error(`${name} must be a BigInt in the ${type} range`);
    }
}

function trueTypeOf(obj) {
    return Object.prototype.toString.call(obj).slice(8, -1).toLowerCase();
}

function validateArrayElements(array, expectedElementType, name) {
    array.forEach((item, index) => {
        if (isIntegerType(expectedElementType)) {
            checkInteger(item, expectedElementType, `${name}[${index}]`);
            return;
        }
        const actualType = trueTypeOf(item);
        if (actualType !== expectedElementType) {
            throw new Error(
                `${name}[${index}] must be of type ${expectedElementType}, but got ${actualType}`,
            );
        }
    });
}

function validateEnumValues(object, enumValidValues, prefix = "") {
    Object.keys(enumValidValues).forEach((key) => {
        const allowedValues = Object.values(enumValidValues[key]);
        const name = `${prefix}${key}`;
        const value = object[key];
        if (Array.isArray(value)) {
            value.forEach((item, index) => {
                if (!allowedValues.includes(item)) {
                    throw new Error(
                        `${name}[${index}] is invalid. Expected one of: ${allowedValues.join(", ")}`,
                    );
                }
            });
        } else if (!allowedValues.includes(value)) {
            throw new Error(
                `${name} is invalid. Expected one of: ${allowedValues.join(", ")}`,
            );
        }
    });
}

function validateTypes(values, expectedTypes, prefix = "") {
    // only own enumerable properties are serialized, so an inherited or
    // non-enumerable one would be validated but not sent to the library
    const fields = Object.keys(values);
    Object.keys(expectedTypes).forEach((key) => {
        const name = `${prefix}${key}`;
        if (!fields.includes(key)) {
            throw new Error(`${name} must be defined`);
        }
        const type = expectedTypes[key];
        const isOptional = type.endsWith("?");
        const val = values[key];
        const actualType = trueTypeOf(val);
        const baseType = isOptional ? type.slice(0, -1) : type;

        if (isIntegerType(baseType)) {
            if (
                !(isOptional && val === null) &&
                !fitsIntegerType(val, baseType)
            ) {
                throw new Error(
                    `${name} must be a BigInt in the ${baseType} range${isOptional ? " or null" : ""}`,
                );
            }
            return;
        }

        const arrayMatch = baseType.match(/^array\[(.*)\]$/);
        if (arrayMatch) {
            if (actualType !== "array") {
                throw new Error(`${name} must be an array`);
            }
            const elementType = arrayMatch[1];
            validateArrayElements(val, elementType, name);
        } else if (actualType !== baseType && !(isOptional && val === null)) {
            throw new Error(
                `${name} type must be ${baseType}${isOptional ? " or null" : ""}`,
            );
        }
    });
}

// an assignment is either the name of a variant without value or an object with
// a single variant holding a u64 value
function validateAssignment(assignment, name) {
    if (typeof assignment === "string") {
        const unitVariants = ["NonFungible", "LinkRight", "MintRight", "Any"];
        if (!unitVariants.includes(assignment)) {
            throw new Error(
                `${name} must be one of ${unitVariants.join(", ")} if a string`,
            );
        }
        return;
    }
    if (trueTypeOf(assignment) !== "object") {
        throw new Error(`${name} must be a string or an object`);
    }
    const variants = Object.keys(assignment);
    if (
        variants.length !== 1 ||
        !["Fungible", "InflationRight"].includes(variants[0])
    ) {
        throw new Error(
            `${name} must have a single Fungible or InflationRight key`,
        );
    }
    checkInteger(assignment[variants[0]], "u64", `${name}.${variants[0]}`);
}

// check the assignment and the integers of a recipient
function validateRecipient(recipient, name) {
    if (trueTypeOf(recipient) !== "object") {
        throw new Error(`${name} must be an object`);
    }
    const prefix = `${name}.`;
    // the assignment is a tagged enum, so only its presence is checked here:
    // only own enumerable properties are serialized, so an inherited or
    // non-enumerable one would be validated but not sent to the library
    if (!Object.keys(recipient).includes("assignment")) {
        throw new Error(`${prefix}assignment must be defined`);
    }
    validateAssignment(recipient.assignment, `${prefix}assignment`);
    validateTypes(
        recipient,
        {
            recipientId: "string",
            witnessData: "object?",
            transportEndpoints: "array[string]",
            publicKey: "string?",
            encryption: "string",
            expirationTimestamp: "u64?",
        },
        prefix,
    );
    validateEnumValues(recipient, { encryption: Encryption }, prefix);
    if (recipient.witnessData === null) {
        return;
    }
    validateTypes(
        recipient.witnessData,
        { amountSat: "u64", blinding: "u64?" },
        `${prefix}witnessData.`,
    );
}

// check the recipients of a recipient map
function validateRecipientMap(recipientMap) {
    Object.entries(recipientMap).forEach(([assetId, recipients]) => {
        if (!Array.isArray(recipients)) {
            throw new Error(`recipientMap.${assetId} must be an array`);
        }
        recipients.forEach((recipient, index) => {
            validateRecipient(recipient, `recipientMap.${assetId}[${index}]`);
        });
    });
}

// whether a value of a result is a byte array: the data of an embedded media
// or the proof of a proof of reserves
function isByteArray(key, value, holder) {
    return (
        Array.isArray(value) &&
        ((key === "data" && "mime" in holder) ||
            (key === "proof" && "utxo" in holder))
    );
}

// parse a JSON result, returning all the integers as BigInt, except for the
// bytes of byte arrays, which stay numbers
function parseJson(raw) {
    return JSON.parse(raw, function (key, value, context) {
        if (typeof value === "number" && /^-?\d+$/.test(context.source)) {
            return BigInt(context.source);
        }
        if (isByteArray(key, value, this)) {
            return value.map(Number);
        }
        return value;
    });
}

// serialize to JSON, writing BigInt values as numbers
function stringifyJson(value) {
    return JSON.stringify(value, (key, val) =>
        typeof val === "bigint" ? JSON.rawJSON(val.toString()) : val,
    );
}

// integers are passed to the C++ library as strings
function serializeInteger(value) {
    return value === null || value === undefined ? null : value.toString();
}

function parseOnline(raw) {
    const online = parseJson(raw);
    if (typeof online?.id !== "bigint") {
        throw new Error("Invalid online object");
    }
    return { id: online.id };
}

function serializeOnline(online) {
    if (online === null || online === undefined) {
        return null;
    }
    checkInteger(online.id, "u64", "online.id");
    return `{"id":${online.id}}`;
}

// validate an optional enum value (null is allowed) and serialize it to JSON
function serializeOptionalEnum(name, value, enumValues) {
    if (value === null || value === undefined) {
        return null;
    }
    validateEnumValues({ [name]: value }, { [name]: enumValues });
    return stringifyJson(value);
}

// validate the data of an enum variant against its expected shape, given as a
// type string if the variant holds a single value, an object mapping field
// names to their expected shapes if it holds named fields or a function if it
// holds another tagged enum
function validateVariantData(name, data, shape) {
    if (typeof shape === "function") {
        shape(name, data);
        return;
    }
    if (trueTypeOf(shape) === "object") {
        validateTypes({ [name]: data }, { [name]: "object" });
        // only own enumerable properties are serialized, so an inherited or
        // non-enumerable one would be validated but not sent to the library
        const fields = Object.keys(data);
        Object.keys(shape).forEach((field) => {
            if (!fields.includes(field)) {
                throw new Error(`${name}.${field} must be defined`);
            }
            validateVariantData(`${name}.${field}`, data[field], shape[field]);
        });
        return;
    }
    validateTypes({ [name]: data }, { [name]: shape });
}

// validate a value of an externally-tagged enum, given as either a unit variant
// name (string) or a single-key object mapping a data variant name to its data,
// which is validated against the shape dataVariants maps that name to
function validateTaggedEnum(name, value, unitVariants, dataVariants) {
    const dataVariantNames = Object.keys(dataVariants);
    const expected = unitVariants
        .concat(dataVariantNames.map((v) => `{ ${v}: ... }`))
        .join(", ");
    if (typeof value === "string") {
        if (!unitVariants.includes(value)) {
            throw new Error(`${name} is invalid. Expected one of: ${expected}`);
        }
        return;
    }
    const keys =
        value !== null && trueTypeOf(value) === "object"
            ? Object.keys(value)
            : [];
    if (keys.length !== 1 || !dataVariantNames.includes(keys[0])) {
        throw new Error(`${name} is invalid. Expected one of: ${expected}`);
    }
    const variant = keys[0];
    validateVariantData(
        `${name}.${variant}`,
        value[variant],
        dataVariants[variant],
    );
}

// the data of the variants of the BitcoindAuth enum
const bitcoindAuthVariants = {
    UserPass: { username: "string", password: "string" },
    CookieFile: { path: "string" },
};

// the data of the variants of the IndexerConfig enum
const indexerConfigVariants = {
    Bitcoind: {
        url: "string",
        auth: (name, value) =>
            validateTaggedEnum(name, value, [], bitcoindAuthVariants),
    },
    Electrum: { url: "string" },
    Esplora: { url: "string" },
};

exports.AssetSchema = AssetSchema = {
    Nia: "Nia",
    Cfa: "Cfa",
    Uda: "Uda",
    Ifa: "Ifa",
    Bfa: "Bfa",
};

exports.BitcoinNetwork = BitcoinNetwork = {
    Mainnet: "Mainnet",
    Testnet: "Testnet",
    Testnet4: "Testnet4",
    Signet: "Signet",
    SignetCustom: "SignetCustom",
    Regtest: "Regtest",
};

exports.DatabaseType = DatabaseType = {
    Sqlite: "Sqlite",
};

exports.Encryption = Encryption = {
    Required: "Required",
    Unsupported: "Unsupported",
    Optional: "Optional",
};

exports.ReceiveAmountPolicy = ReceiveAmountPolicy = {
    Whatever: "Whatever",
    Exact: "Exact",
    AtLeast: "AtLeast",
};

exports.SyncKeychain = SyncKeychain = {
    Colored: "Colored",
};

exports.SyncStrategy = SyncStrategy = {
    FullScan: "FullScan",
    FullSync: "FullSync",
    FastSync: "FastSync",
};

exports.WitnessVersion = WitnessVersion = {
    SegWitV0: "SegWitV0",
    Taproot: "Taproot",
};

exports.checkIndexerUrl = function checkIndexerUrl(
    indexerUrl,
    bitcoindAuth,
    bitcoinNetwork,
) {
    const params = { indexerUrl, bitcoindAuth };
    const expectedTypes = {
        indexerUrl: "string",
        bitcoindAuth: "object?",
    };
    validateTypes(params, expectedTypes);
    if (bitcoindAuth !== null) {
        validateTaggedEnum(
            "bitcoindAuth",
            bitcoindAuth,
            [],
            bitcoindAuthVariants,
        );
    }
    validateEnumValues({ bitcoinNetwork }, { bitcoinNetwork: BitcoinNetwork });
    return parseJson(
        lib.rgblib_check_indexer_url(
            indexerUrl,
            bitcoindAuth === null ? null : stringifyJson(bitcoindAuth),
            bitcoinNetwork,
        ),
    );
};

exports.generateKeys = function generateKeys(bitcoinNetwork, witnessVersion) {
    validateEnumValues(
        { bitcoinNetwork, witnessVersion },
        {
            bitcoinNetwork: BitcoinNetwork,
            witnessVersion: WitnessVersion,
        },
    );
    return parseJson(lib.rgblib_generate_keys(bitcoinNetwork, witnessVersion));
};

// bundleFilter: "All", "Terminals" or { Witness: <TXID> }
exports.inspectConsignment = function inspectConsignment(
    consignmentPath,
    bundleFilter,
) {
    validateTypes({ consignmentPath }, { consignmentPath: "string" });
    if (bundleFilter === undefined) {
        throw new Error("bundleFilter must be defined");
    }
    validateTaggedEnum("bundleFilter", bundleFilter, ["All", "Terminals"], {
        Witness: "string",
    });
    return parseJson(
        lib.rgblib_inspect_consignment(
            consignmentPath,
            stringifyJson(bundleFilter),
        ),
    );
};

// assetSchemas: object mapping asset IDs to their AssetSchema, or null to skip
//               the checks of the transitions against the schemas
exports.inspectFascia = function inspectFascia(
    psbt,
    fasciaPath,
    entropy,
    maxFasciaSize,
    maxBundles,
    bitcoinNetwork,
    assetSchemas,
) {
    const params = {
        psbt,
        fasciaPath,
        entropy,
        maxFasciaSize,
        maxBundles,
        bitcoinNetwork,
        assetSchemas,
    };
    const expectedTypes = {
        psbt: "string",
        fasciaPath: "string",
        entropy: "u64?",
        maxFasciaSize: "u64",
        maxBundles: "u32",
        bitcoinNetwork: "string",
        assetSchemas: "object?",
    };
    validateTypes(params, expectedTypes);
    validateEnumValues(params, { bitcoinNetwork: BitcoinNetwork });
    if (assetSchemas !== null) {
        validateEnumValues(
            assetSchemas,
            Object.fromEntries(
                Object.keys(assetSchemas).map((assetId) => [
                    assetId,
                    AssetSchema,
                ]),
            ),
            "assetSchemas.",
        );
    }
    return parseJson(
        lib.rgblib_inspect_fascia(
            psbt,
            fasciaPath,
            serializeInteger(entropy),
            serializeInteger(maxFasciaSize),
            serializeInteger(maxBundles),
            bitcoinNetwork,
            assetSchemas === null ? null : stringifyJson(assetSchemas),
        ),
    );
};

exports.invoiceData = function invoiceData(invoiceString) {
    validateTypes({ invoiceString }, { invoiceString: "string" });
    return parseJson(lib.rgblib_invoice_data(invoiceString));
};

exports.restoreBackup = function (backupPath, password, targetDir) {
    const params = { backupPath, password, targetDir };
    const expectedTypes = {
        backupPath: "string",
        password: "string",
        targetDir: "string",
    };
    validateTypes(params, expectedTypes);
    lib.rgblib_restore_backup(backupPath, password, targetDir);
};

exports.restoreKeys = function (bitcoinNetwork, mnemonic, witnessVersion) {
    validateEnumValues(
        { bitcoinNetwork, witnessVersion },
        {
            bitcoinNetwork: BitcoinNetwork,
            witnessVersion: WitnessVersion,
        },
    );
    validateTypes({ mnemonic }, { mnemonic: "string" });
    return parseJson(
        lib.rgblib_restore_keys(bitcoinNetwork, mnemonic, witnessVersion),
    );
};

// indexerConfig: { Bitcoind: { url, auth } }, { Electrum: { url } } or
//                { Esplora: { url } }
// evmRpcUrls: object mapping EIP-155 chain IDs to EVM JSON-RPC URLs
// options: { bitcoinNetwork, offchainTxid }
exports.validateConsignment = function validateConsignment(
    consignmentPath,
    indexerConfig,
    evmRpcUrls,
    minConfirmations,
    options,
) {
    const params = {
        consignmentPath,
        indexerConfig,
        evmRpcUrls,
        minConfirmations,
        options,
    };
    const expectedTypes = {
        consignmentPath: "string",
        indexerConfig: "object",
        evmRpcUrls: "object",
        minConfirmations: "u8?",
        options: "object",
    };
    validateTypes(params, expectedTypes);
    validateTaggedEnum(
        "indexerConfig",
        indexerConfig,
        [],
        indexerConfigVariants,
    );
    validateTypes(options, {
        bitcoinNetwork: "string",
        offchainTxid: "string?",
    });
    validateEnumValues(options, { bitcoinNetwork: BitcoinNetwork });
    return parseJson(
        lib.rgblib_validate_consignment(
            consignmentPath,
            stringifyJson(indexerConfig),
            stringifyJson(evmRpcUrls),
            serializeInteger(minConfirmations),
            stringifyJson(options),
        ),
    );
};

exports.SinglesigKeys = class SinglesigKeys {
    constructor(singlesigKeys) {
        const expectedTypes = {
            accountXpubVanilla: "string",
            accountXpubColored: "string",
            vanillaKeychain: "u8?",
            masterFingerprint: "string",
            mnemonic: "string?",
        };
        validateTypes(singlesigKeys, expectedTypes);
        return singlesigKeys;
    }
};

exports.WalletData = class WalletData {
    constructor(walletData) {
        const expectedTypes = {
            dataDir: "string",
            bitcoinNetwork: "string",
            databaseType: "string",
            maxAllocationsPerUtxo: "u32",
            supportedSchemas: "array[string]",
            allowRecklessSchemas: "boolean",
        };
        validateTypes(walletData, expectedTypes);
        validateEnumValues(walletData, {
            bitcoinNetwork: BitcoinNetwork,
            databaseType: DatabaseType,
            supportedSchemas: AssetSchema,
        });
        return walletData;
    }
};

exports.Wallet = class Wallet {
    constructor(walletData, singlesigKeys) {
        this.wallet = lib.rgblib_new_wallet(
            stringifyJson(walletData),
            stringifyJson(singlesigKeys),
        );
    }

    static load(dataDir, masterFingerprint, mnemonic) {
        const params = { dataDir, masterFingerprint, mnemonic };
        const expectedTypes = {
            dataDir: "string",
            masterFingerprint: "string",
            mnemonic: "string?",
        };
        validateTypes(params, expectedTypes);
        const wallet = Object.create(this.prototype);
        wallet.wallet = lib.rgblib_load_wallet(
            dataDir,
            masterFingerprint,
            mnemonic,
        );
        return wallet;
    }

    drop() {
        lib.free_wallet(this.wallet);
        this.wallet = null;
    }

    backup(backupPath, password) {
        const params = { backupPath, password };
        const expectedTypes = {
            backupPath: "string",
            password: "string",
        };
        validateTypes(params, expectedTypes);
        lib.rgblib_backup(this.wallet, backupPath, password);
    }

    backupInfo() {
        return parseJson(lib.rgblib_backup_info(this.wallet));
    }

    blindReceive(
        online,
        assetId,
        assignment,
        receiveAmountPolicy,
        expirationTimestamp,
        transportEndpoints,
        minConfirmations,
        encryption,
        quota,
    ) {
        const params = {
            online,
            assetId,
            assignment,
            receiveAmountPolicy,
            expirationTimestamp,
            transportEndpoints,
            minConfirmations,
            encryption,
            quota,
        };
        const expectedTypes = {
            online: "object?",
            assetId: "string?",
            receiveAmountPolicy: "string",
            expirationTimestamp: "u64",
            transportEndpoints: "array[string]",
            minConfirmations: "u8",
            encryption: "string?",
            quota: "u32?",
        };
        validateTypes(params, expectedTypes);
        validateEnumValues(params, {
            receiveAmountPolicy: ReceiveAmountPolicy,
        });
        validateAssignment(assignment, "assignment");
        return parseJson(
            lib.rgblib_blind_receive(
                this.wallet,
                serializeOnline(online),
                assetId,
                stringifyJson(assignment),
                stringifyJson(receiveAmountPolicy),
                serializeInteger(expirationTimestamp),
                stringifyJson(transportEndpoints),
                serializeInteger(minConfirmations),
                serializeOptionalEnum("encryption", encryption, Encryption),
                serializeInteger(quota),
            ),
        );
    }

    burn(online, assetId, amount, burnReason, feeRate, minConfirmations) {
        const params = {
            online,
            assetId,
            amount,
            burnReason,
            feeRate,
            minConfirmations,
        };
        const expectedTypes = {
            online: "object",
            assetId: "string",
            amount: "u64",
            burnReason: "string?",
            feeRate: "u64",
            minConfirmations: "u8",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_burn(
                this.wallet,
                serializeOnline(online),
                assetId,
                serializeInteger(amount),
                burnReason,
                serializeInteger(feeRate),
                serializeInteger(minConfirmations),
            ),
        );
    }

    burnBegin(
        online,
        assetId,
        amount,
        burnReason,
        feeRate,
        minConfirmations,
        dryRun,
    ) {
        const params = {
            online,
            assetId,
            amount,
            burnReason,
            feeRate,
            minConfirmations,
            dryRun,
        };
        const expectedTypes = {
            online: "object",
            assetId: "string",
            amount: "u64",
            burnReason: "string?",
            feeRate: "u64",
            minConfirmations: "u8",
            dryRun: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_burn_begin(
                this.wallet,
                serializeOnline(online),
                assetId,
                serializeInteger(amount),
                burnReason,
                serializeInteger(feeRate),
                serializeInteger(minConfirmations),
                dryRun,
            ),
        );
    }

    burnEnd(online, signedPsbt) {
        const params = { online, signedPsbt };
        const expectedTypes = {
            online: "object",
            signedPsbt: "string",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_burn_end(
                this.wallet,
                serializeOnline(online),
                signedPsbt,
            ),
        );
    }

    createUtxos(online, upTo, num, size, feeRate, skipSync) {
        const params = { online, upTo, num, size, feeRate, skipSync };
        const expectedTypes = {
            online: "object",
            upTo: "boolean",
            num: "u8?",
            size: "u32?",
            feeRate: "u64",
            skipSync: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_create_utxos(
                this.wallet,
                serializeOnline(online),
                upTo,
                serializeInteger(num),
                serializeInteger(size),
                serializeInteger(feeRate),
                skipSync,
            ),
        );
    }

    createUtxosBegin(online, upTo, num, size, feeRate, skipSync, dryRun) {
        const params = { online, upTo, num, size, feeRate, skipSync, dryRun };
        const expectedTypes = {
            online: "object",
            upTo: "boolean",
            num: "u8?",
            size: "u32?",
            feeRate: "u64",
            skipSync: "boolean",
            dryRun: "boolean",
        };
        validateTypes(params, expectedTypes);
        return lib.rgblib_create_utxos_begin(
            this.wallet,
            serializeOnline(online),
            upTo,
            serializeInteger(num),
            serializeInteger(size),
            serializeInteger(feeRate),
            skipSync,
            dryRun,
        );
    }

    createUtxosEnd(online, signedPsbt) {
        const params = { online, signedPsbt };
        const expectedTypes = {
            online: "object",
            signedPsbt: "string",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_create_utxos_end(
                this.wallet,
                serializeOnline(online),
                signedPsbt,
            ),
        );
    }

    deleteTransfers(batchTransferIdx, noAssetOnly) {
        const params = {
            batchTransferIdx,
            noAssetOnly,
        };
        const expectedTypes = {
            batchTransferIdx: "i32?",
            noAssetOnly: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_delete_transfers(
                this.wallet,
                serializeInteger(batchTransferIdx),
                noAssetOnly,
            ),
        );
    }

    drainToBegin(online, address, feeRate, dryRun) {
        const params = { online, address, feeRate, dryRun };
        const expectedTypes = {
            online: "object",
            address: "string",
            feeRate: "u64",
            dryRun: "boolean",
        };
        validateTypes(params, expectedTypes);
        return lib.rgblib_drain_to_begin(
            this.wallet,
            serializeOnline(online),
            address,
            serializeInteger(feeRate),
            dryRun,
        );
    }

    drainToEnd(online, signedPsbt) {
        const params = { online, signedPsbt };
        const expectedTypes = {
            online: "object",
            signedPsbt: "string",
        };
        validateTypes(params, expectedTypes);
        return lib.rgblib_drain_to_end(
            this.wallet,
            serializeOnline(online),
            signedPsbt,
        );
    }

    // returns the path of the exported contract file
    exportContract(assetId, destinationDir) {
        const params = { assetId, destinationDir };
        const expectedTypes = {
            assetId: "string",
            destinationDir: "string",
        };
        validateTypes(params, expectedTypes);
        return lib.rgblib_export_contract(this.wallet, assetId, destinationDir);
    }

    failTransfers(online, batchTransferIdx, noAssetOnly, skipSync) {
        const params = {
            online,
            batchTransferIdx,
            noAssetOnly,
            skipSync,
        };
        const expectedTypes = {
            online: "object",
            batchTransferIdx: "i32?",
            noAssetOnly: "boolean",
            skipSync: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_fail_transfers(
                this.wallet,
                serializeOnline(online),
                serializeInteger(batchTransferIdx),
                noAssetOnly,
                skipSync,
            ),
        );
    }

    finalizePsbt(signedPsbt) {
        const params = { signedPsbt };
        const expectedTypes = {
            signedPsbt: "string",
        };
        validateTypes(params, expectedTypes);
        return lib.rgblib_finalize_psbt(this.wallet, signedPsbt);
    }

    getAddress() {
        return lib.rgblib_get_address(this.wallet);
    }

    getAssetBalance(assetId) {
        const params = { assetId };
        const expectedTypes = {
            assetId: "string",
        };
        validateTypes(params, expectedTypes);
        return parseJson(lib.rgblib_get_asset_balance(this.wallet, assetId));
    }

    getAssetMetadata(assetId) {
        const params = { assetId };
        const expectedTypes = {
            assetId: "string",
        };
        validateTypes(params, expectedTypes);
        return parseJson(lib.rgblib_get_asset_metadata(this.wallet, assetId));
    }

    getBtcBalance(online, skipSync) {
        const params = { online, skipSync };
        const expectedTypes = {
            online: "object?",
            skipSync: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_get_btc_balance(
                this.wallet,
                serializeOnline(online),
                skipSync,
            ),
        );
    }

    getFeeEstimation(online, blocks) {
        const params = { online, blocks };
        const expectedTypes = {
            online: "object",
            blocks: "u16",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_get_fee_estimation(
                this.wallet,
                serializeOnline(online),
                serializeInteger(blocks),
            ),
        );
    }

    getReceivedMint(recipientId) {
        const params = { recipientId };
        const expectedTypes = {
            recipientId: "string",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_get_received_mint(this.wallet, recipientId),
        );
    }

    goOnline(onlineOptions) {
        const params = { onlineOptions };
        const expectedTypes = {
            onlineOptions: "object",
        };
        validateTypes(params, expectedTypes);
        validateTypes(onlineOptions, {
            indexerConfig: "object",
            skipConsistencyCheck: "boolean",
            vanillaSyncLookback: "u32",
            failedWitnessReceiveGraceSecs: "u32",
            proxyAuthKeys: "object",
            evmChains: "object",
        });
        Object.values(onlineOptions.evmChains).forEach((evmChain) => {
            validateTypes(evmChain, {
                rpcUrl: "string",
                minMintLockBlocks: "u64",
                maxMintLockBlocks: "u64",
            });
        });
        validateTaggedEnum(
            "indexerConfig",
            onlineOptions.indexerConfig,
            [],
            indexerConfigVariants,
        );
        return parseOnline(
            lib.rgblib_go_online(this.wallet, stringifyJson(onlineOptions)),
        );
    }

    importContract(contractPath, mediaFilePaths) {
        const params = { contractPath, mediaFilePaths };
        const expectedTypes = {
            contractPath: "string",
            mediaFilePaths: "array[string]",
        };
        validateTypes(params, expectedTypes);
        lib.rgblib_import_contract(
            this.wallet,
            contractPath,
            stringifyJson(mediaFilePaths),
        );
    }

    inflate(online, assetId, inflationAmounts, feeRate, minConfirmations) {
        const params = {
            online,
            assetId,
            inflationAmounts,
            feeRate,
            minConfirmations,
        };
        const expectedTypes = {
            online: "object",
            assetId: "string",
            inflationAmounts: "array[u64]",
            feeRate: "u64",
            minConfirmations: "u8",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_inflate(
                this.wallet,
                serializeOnline(online),
                assetId,
                stringifyJson(inflationAmounts.map(serializeInteger)),
                serializeInteger(feeRate),
                serializeInteger(minConfirmations),
            ),
        );
    }

    inflateBegin(
        online,
        assetId,
        inflationAmounts,
        feeRate,
        minConfirmations,
        dryRun,
    ) {
        const params = {
            online,
            assetId,
            inflationAmounts,
            feeRate,
            minConfirmations,
            dryRun,
        };
        const expectedTypes = {
            online: "object",
            assetId: "string",
            inflationAmounts: "array[u64]",
            feeRate: "u64",
            minConfirmations: "u8",
            dryRun: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_inflate_begin(
                this.wallet,
                serializeOnline(online),
                assetId,
                stringifyJson(inflationAmounts.map(serializeInteger)),
                serializeInteger(feeRate),
                serializeInteger(minConfirmations),
                dryRun,
            ),
        );
    }

    inflateEnd(online, signedPsbt) {
        const params = { online, signedPsbt };
        const expectedTypes = {
            online: "object",
            signedPsbt: "string",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_inflate_end(
                this.wallet,
                serializeOnline(online),
                signedPsbt,
            ),
        );
    }

    issueAssetBFA(
        ticker,
        name,
        precision,
        mintRights,
        chainId,
        contractAddress,
        rejectListAddress,
        linkRight,
        linkedFromContract,
        skipContractChecks,
    ) {
        const params = {
            ticker,
            name,
            precision,
            mintRights,
            chainId,
            contractAddress,
            rejectListAddress,
            linkRight,
            linkedFromContract,
            skipContractChecks,
        };
        const expectedTypes = {
            ticker: "string",
            name: "string",
            precision: "u8",
            mintRights: "u8",
            chainId: "u64",
            contractAddress: "string",
            rejectListAddress: "string?",
            linkRight: "boolean",
            linkedFromContract: "string?",
            skipContractChecks: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_issue_asset_bfa(
                this.wallet,
                ticker,
                name,
                serializeInteger(precision),
                serializeInteger(mintRights),
                serializeInteger(chainId),
                contractAddress,
                rejectListAddress,
                linkRight,
                linkedFromContract,
                skipContractChecks,
            ),
        );
    }

    issueAssetCFA(name, details, precision, amounts, filePath) {
        const params = {
            name,
            details,
            precision,
            amounts,
            filePath,
        };
        const expectedTypes = {
            name: "string",
            details: "string?",
            precision: "u8",
            amounts: "array[u64]",
            filePath: "string?",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_issue_asset_cfa(
                this.wallet,
                name,
                details,
                serializeInteger(precision),
                stringifyJson(amounts.map(serializeInteger)),
                filePath,
            ),
        );
    }

    issueAssetIFA(
        ticker,
        name,
        precision,
        amounts,
        inflationAmounts,
        rejectListUrl,
        linkRight,
        linkedFromContract,
        skipContractChecks,
    ) {
        const params = {
            ticker,
            name,
            precision,
            amounts,
            inflationAmounts,
            rejectListUrl,
            linkRight,
            linkedFromContract,
            skipContractChecks,
        };
        const expectedTypes = {
            ticker: "string",
            name: "string",
            precision: "u8",
            amounts: "array[u64]",
            inflationAmounts: "array[u64]",
            rejectListUrl: "string?",
            linkRight: "boolean",
            linkedFromContract: "string?",
            skipContractChecks: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_issue_asset_ifa(
                this.wallet,
                ticker,
                name,
                serializeInteger(precision),
                stringifyJson(amounts.map(serializeInteger)),
                stringifyJson(inflationAmounts.map(serializeInteger)),
                rejectListUrl,
                linkRight,
                linkedFromContract,
                skipContractChecks,
            ),
        );
    }

    issueAssetNIA(ticker, name, precision, amounts) {
        const params = {
            ticker,
            name,
            precision,
            amounts,
        };
        const expectedTypes = {
            ticker: "string",
            name: "string",
            precision: "u8",
            amounts: "array[u64]",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_issue_asset_nia(
                this.wallet,
                ticker,
                name,
                serializeInteger(precision),
                stringifyJson(amounts.map(serializeInteger)),
            ),
        );
    }

    issueAssetUDA(
        ticker,
        name,
        details,
        precision,
        mediaFilePath,
        attachmentsFilePaths,
    ) {
        const params = {
            ticker,
            name,
            details,
            precision,
            mediaFilePath,
            attachmentsFilePaths,
        };
        const expectedTypes = {
            ticker: "string",
            name: "string",
            details: "string?",
            precision: "u8",
            mediaFilePath: "string?",
            attachmentsFilePaths: "array[string]",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_issue_asset_uda(
                this.wallet,
                ticker,
                name,
                details,
                serializeInteger(precision),
                mediaFilePath,
                stringifyJson(attachmentsFilePaths),
            ),
        );
    }

    link(
        online,
        assetId,
        linkedToContract,
        feeRate,
        minConfirmations,
        skipContractChecks,
    ) {
        const params = {
            online,
            assetId,
            linkedToContract,
            feeRate,
            minConfirmations,
            skipContractChecks,
        };
        const expectedTypes = {
            online: "object",
            assetId: "string",
            linkedToContract: "string",
            feeRate: "u64",
            minConfirmations: "u8",
            skipContractChecks: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_link(
                this.wallet,
                serializeOnline(online),
                assetId,
                linkedToContract,
                serializeInteger(feeRate),
                serializeInteger(minConfirmations),
                skipContractChecks,
            ),
        );
    }

    linkBegin(
        online,
        assetId,
        linkedToContract,
        feeRate,
        minConfirmations,
        skipContractChecks,
        dryRun,
    ) {
        const params = {
            online,
            assetId,
            linkedToContract,
            feeRate,
            minConfirmations,
            skipContractChecks,
            dryRun,
        };
        const expectedTypes = {
            online: "object",
            assetId: "string",
            linkedToContract: "string",
            feeRate: "u64",
            minConfirmations: "u8",
            skipContractChecks: "boolean",
            dryRun: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_link_begin(
                this.wallet,
                serializeOnline(online),
                assetId,
                linkedToContract,
                serializeInteger(feeRate),
                serializeInteger(minConfirmations),
                skipContractChecks,
                dryRun,
            ),
        );
    }

    linkEnd(online, signedPsbt) {
        const params = { online, signedPsbt };
        const expectedTypes = {
            online: "object",
            signedPsbt: "string",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_link_end(
                this.wallet,
                serializeOnline(online),
                signedPsbt,
            ),
        );
    }

    listAssets(filterAssetSchemas) {
        const params = {
            filterAssetSchemas,
        };
        const expectedTypes = {
            filterAssetSchemas: "array[string]",
        };
        validateTypes(params, expectedTypes);
        validateEnumValues(params, {
            filterAssetSchemas: AssetSchema,
        });
        return parseJson(
            lib.rgblib_list_assets(
                this.wallet,
                stringifyJson(filterAssetSchemas),
            ),
        );
    }

    listTransactions(online, skipSync) {
        const params = { online, skipSync };
        const expectedTypes = {
            online: "object?",
            skipSync: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_list_transactions(
                this.wallet,
                serializeOnline(online),
                skipSync,
            ),
        );
    }

    // assetFilter: "AnyOrNone", "None" or { Id: <asset ID> }
    // scope: null (all transfers), "All", { Txid: <TXID> } or
    //        { BatchTransfer: <batch transfer idx> }
    listTransfers(assetFilter, scope) {
        if (assetFilter === undefined) {
            throw new Error("assetFilter must be defined");
        }
        if (scope === undefined) {
            throw new Error("scope must be defined");
        }
        validateTaggedEnum("assetFilter", assetFilter, ["AnyOrNone", "None"], {
            Id: "string",
        });
        if (scope !== null) {
            validateTaggedEnum("scope", scope, ["All"], {
                Txid: "string",
                BatchTransfer: "i32",
            });
        }
        return parseJson(
            lib.rgblib_list_transfers(
                this.wallet,
                stringifyJson(assetFilter),
                scope === null ? null : stringifyJson(scope),
            ),
        );
    }

    listUnspents(online, settledOnly, skipSync) {
        const params = {
            online,
            settledOnly,
            skipSync,
        };
        const expectedTypes = {
            online: "object?",
            settledOnly: "boolean",
            skipSync: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_list_unspents(
                this.wallet,
                serializeOnline(online),
                settledOnly,
                skipSync,
            ),
        );
    }

    mintBegin(
        online,
        assetId,
        recipient,
        beforeBlock,
        feeRate,
        minConfirmations,
        senderTransportEndpoint,
    ) {
        const params = {
            online,
            assetId,
            recipient,
            beforeBlock,
            feeRate,
            minConfirmations,
            senderTransportEndpoint,
        };
        const expectedTypes = {
            online: "object",
            assetId: "string",
            recipient: "object",
            beforeBlock: "u64",
            feeRate: "u64",
            minConfirmations: "u8",
            senderTransportEndpoint: "string",
        };
        validateTypes(params, expectedTypes);
        validateRecipient(recipient, "recipient");
        return parseJson(
            lib.rgblib_mint_begin(
                this.wallet,
                serializeOnline(online),
                assetId,
                stringifyJson(recipient),
                serializeInteger(beforeBlock),
                serializeInteger(feeRate),
                serializeInteger(minConfirmations),
                senderTransportEndpoint,
            ),
        );
    }

    mintEnd(online, signedPsbt) {
        const params = { online, signedPsbt };
        const expectedTypes = {
            online: "object",
            signedPsbt: "string",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_mint_end(
                this.wallet,
                serializeOnline(online),
                signedPsbt,
            ),
        );
    }

    refresh(online, assetId, filter, skipSync) {
        const params = {
            online,
            assetId,
            filter,
            skipSync,
        };
        const expectedTypes = {
            online: "object",
            assetId: "string?",
            filter: "array[string]",
            skipSync: "boolean",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_refresh(
                this.wallet,
                serializeOnline(online),
                assetId,
                stringifyJson(filter),
                skipSync,
            ),
        );
    }

    send(
        online,
        recipientMap,
        donation,
        feeRate,
        minConfirmations,
        expirationTimestamp,
        senderTransportEndpoint,
    ) {
        const params = {
            online,
            recipientMap,
            donation,
            feeRate,
            minConfirmations,
            expirationTimestamp,
            senderTransportEndpoint,
        };
        const expectedTypes = {
            online: "object",
            recipientMap: "object",
            donation: "boolean",
            feeRate: "u64",
            minConfirmations: "u8",
            expirationTimestamp: "u64",
            senderTransportEndpoint: "string?",
        };
        validateTypes(params, expectedTypes);
        validateRecipientMap(recipientMap);
        return parseJson(
            lib.rgblib_send(
                this.wallet,
                serializeOnline(online),
                stringifyJson(recipientMap),
                donation,
                serializeInteger(feeRate),
                serializeInteger(minConfirmations),
                serializeInteger(expirationTimestamp),
                senderTransportEndpoint,
            ),
        );
    }

    sendBegin(
        online,
        recipientMap,
        donation,
        feeRate,
        minConfirmations,
        expirationTimestamp,
        senderTransportEndpoint,
        dryRun,
    ) {
        const params = {
            online,
            recipientMap,
            donation,
            feeRate,
            minConfirmations,
            expirationTimestamp,
            senderTransportEndpoint,
            dryRun,
        };
        const expectedTypes = {
            online: "object",
            recipientMap: "object",
            donation: "boolean",
            feeRate: "u64",
            minConfirmations: "u8",
            expirationTimestamp: "u64",
            senderTransportEndpoint: "string?",
            dryRun: "boolean",
        };
        validateTypes(params, expectedTypes);
        validateRecipientMap(recipientMap);
        return parseJson(
            lib.rgblib_send_begin(
                this.wallet,
                serializeOnline(online),
                stringifyJson(recipientMap),
                donation,
                serializeInteger(feeRate),
                serializeInteger(minConfirmations),
                serializeInteger(expirationTimestamp),
                senderTransportEndpoint,
                dryRun,
            ),
        );
    }

    sendBtc(online, address, amount, feeRate, skipSync) {
        const params = {
            online,
            address,
            amount,
            feeRate,
            skipSync,
        };
        const expectedTypes = {
            online: "object",
            address: "string",
            amount: "u64",
            feeRate: "u64",
            skipSync: "boolean",
        };
        validateTypes(params, expectedTypes);
        return lib.rgblib_send_btc(
            this.wallet,
            serializeOnline(online),
            address,
            serializeInteger(amount),
            serializeInteger(feeRate),
            skipSync,
        );
    }

    sendBtcBegin(online, address, amount, feeRate, skipSync, dryRun) {
        const params = {
            online,
            address,
            amount,
            feeRate,
            skipSync,
            dryRun,
        };
        const expectedTypes = {
            online: "object",
            address: "string",
            amount: "u64",
            feeRate: "u64",
            skipSync: "boolean",
            dryRun: "boolean",
        };
        validateTypes(params, expectedTypes);
        return lib.rgblib_send_btc_begin(
            this.wallet,
            serializeOnline(online),
            address,
            serializeInteger(amount),
            serializeInteger(feeRate),
            skipSync,
            dryRun,
        );
    }

    sendBtcEnd(online, signedPsbt) {
        const params = { online, signedPsbt };
        const expectedTypes = {
            online: "object",
            signedPsbt: "string",
        };
        validateTypes(params, expectedTypes);
        return lib.rgblib_send_btc_end(
            this.wallet,
            serializeOnline(online),
            signedPsbt,
        );
    }

    sendEnd(online, signedPsbt) {
        const params = {
            online,
            signedPsbt,
        };
        const expectedTypes = {
            online: "object",
            signedPsbt: "string",
        };
        validateTypes(params, expectedTypes);
        return parseJson(
            lib.rgblib_send_end(
                this.wallet,
                serializeOnline(online),
                signedPsbt,
            ),
        );
    }

    signPsbt(psbt) {
        const params = { psbt };
        const expectedTypes = {
            psbt: "string",
        };
        validateTypes(params, expectedTypes);
        return lib.rgblib_sign_psbt(this.wallet, psbt);
    }

    sync(online, options) {
        const params = { online, options };
        const expectedTypes = {
            online: "object",
            options: "object",
        };
        validateTypes(params, expectedTypes);
        validateEnumValues(options, {
            strategy: SyncStrategy,
        });
        if (trueTypeOf(options.keychain) === "object") {
            validateTypes(options.keychain, { Vanilla: "object" });
            validateTypes(options.keychain.Vanilla, { lookback: "u32" });
        }
        lib.rgblib_sync(
            this.wallet,
            serializeOnline(online),
            stringifyJson(options),
        );
    }

    witnessReceive(
        online,
        assetId,
        assignment,
        receiveAmountPolicy,
        expirationTimestamp,
        transportEndpoints,
        minConfirmations,
        encryption,
        quota,
        address,
    ) {
        const params = {
            online,
            assetId,
            assignment,
            receiveAmountPolicy,
            expirationTimestamp,
            transportEndpoints,
            minConfirmations,
            encryption,
            quota,
            address,
        };
        const expectedTypes = {
            online: "object?",
            assetId: "string?",
            receiveAmountPolicy: "string",
            expirationTimestamp: "u64",
            transportEndpoints: "array[string]",
            minConfirmations: "u8",
            encryption: "string?",
            quota: "u32?",
            address: "string?",
        };
        validateTypes(params, expectedTypes);
        validateEnumValues(params, {
            receiveAmountPolicy: ReceiveAmountPolicy,
        });
        validateAssignment(assignment, "assignment");
        return parseJson(
            lib.rgblib_witness_receive(
                this.wallet,
                serializeOnline(online),
                assetId,
                stringifyJson(assignment),
                stringifyJson(receiveAmountPolicy),
                serializeInteger(expirationTimestamp),
                stringifyJson(transportEndpoints),
                serializeInteger(minConfirmations),
                serializeOptionalEnum("encryption", encryption, Encryption),
                serializeInteger(quota),
                address,
            ),
        );
    }
};
