const binding = require("./rgb-lib-napi.%NAPI_TRIPLE%.node");

// make wallets async disposable, so an `await using` declaration closes the
// wallet when leaving its scope. This can't be done in the addon, as N-API
// classes can't define symbol-named methods. Old Node.js versions have no
// Symbol.asyncDispose
if (typeof Symbol.asyncDispose === "symbol") {
    for (const cls of [binding.Wallet, binding.MultisigWallet]) {
        Object.defineProperty(cls.prototype, Symbol.asyncDispose, {
            value: function () {
                return this.close();
            },
            writable: true,
            configurable: true,
        });
    }
}

module.exports = binding;
