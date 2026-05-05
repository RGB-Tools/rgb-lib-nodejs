// load the installed package from the project root and call the native addon
const path = require("path");

const rgblib = require(path.resolve("."));

async function main() {
    const keys = await rgblib.generateKeys("Regtest", "Taproot");
    if (!keys.mnemonic) {
        throw new Error("generateKeys returned no mnemonic");
    }
    console.log("native addon loaded, keys generated");

    // check an async call rejects with the rgb-lib error code (an invalid PSBT
    // fails before any I/O)
    try {
        await rgblib.inspectFascia(
            "invalid",
            "missing",
            null,
            1n,
            1n,
            "Regtest",
            {},
        );
    } catch (e) {
        if (e.code !== "InvalidPsbt") {
            throw new Error(`inspectFascia rejected with code ${e.code}: ${e}`);
        }
        console.log("async call rejected with the rgb-lib error code");
        return;
    }
    throw new Error("inspectFascia of an invalid PSBT resolved");
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
