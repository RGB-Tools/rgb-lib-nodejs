// import the installed package from the project root as an ES module, which
// only sees the CommonJS exports Node.js detects by reading index.js
import { createRequire } from "node:module";

import * as rgblibNs from "../../index.js";
import rgblib, { generateKeys, Wallet } from "../../index.js";

const binding = createRequire(import.meta.url)("../../index.js");

// every export of the addon must be importable by name
const missing = Object.keys(binding).filter((name) => !(name in rgblibNs));
if (missing.length) {
    throw new Error(
        `exports not importable by name from an ES module: ${missing.join(", ")}` +
            " (run `node update-index-exports.js` to list them in index.js)",
    );
}

if (rgblib !== binding) {
    throw new Error("the default import is not the CommonJS module");
}
if (typeof Wallet !== "function") {
    throw new Error("the named import of Wallet is not a class");
}

const keys = await generateKeys("Regtest", "Taproot");
if (!keys.mnemonic) {
    throw new Error("generateKeys returned no mnemonic");
}
console.log(
    `native addon imported as an ES module, ${Object.keys(binding).length} named exports`,
);
