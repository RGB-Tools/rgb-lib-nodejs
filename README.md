# RGB Lib Node.js bindings

[![npm version](https://badge.fury.io/js/rgb-lib.svg)](https://badge.fury.io/js/rgb-lib)

This project builds Node.js packages for the [rgb-lib] Rust library, which is
included as a git submodule. The bindings are created using [napi-rs], which
compiles the Rust code directly into a native Node.js addon (`.node` file) with
no C layer, no SWIG, and no node-gyp required.

TypeScript declarations are included out of the box.

## Platform-specific packages

Bindings are platform-specific and are published into dedicated packages (under
the @rgb-tools namespace). The main package is a thin layer that depends on the
correct platform-specific package for the platform where it's being installed.

## Requirements

- Node.js 20.3 or later
- one of the supported platforms:
  - Linux (x64 or arm64) with glibc (musl-based distributions, such as Alpine,
    are not supported)
  - macOS 13 or later (x64 or arm64)
  - Windows (x64)

## Installation

Install the package with npm:

```sh
npm install rgb-lib
```

## Usage

Import the package with:

```javascript
const rgblib = require("rgb-lib");
```

or, from an ES module or TypeScript:

```typescript
import * as rgblib from "rgb-lib";
// or import only what's needed, e.g.
import { generateKeys, Wallet } from "rgb-lib";
```

Then call its exported functions. As an example:

```javascript
const keys = await rgblib.generateKeys("Regtest", "Taproot");
console.log(keys);
```

The functions and the wallet methods are async:

```javascript
const wallet = await rgblib.Wallet.create(walletData, singlesigKeys);
const address = await wallet.getAddress();
await wallet.close();
```

### API changes from the SWIG-based binding

- **Async**: all the functions (e.g. `generateKeys`) and the methods of
  `Wallet` and `MultisigWallet` return a `Promise` and run rgb-lib on another
  thread, so they don't block the event loop. The calls on the same wallet run
  one at a time, in the order they were made, while the calls on different
  wallets run in parallel. The other classes (e.g. `Invoice` and `Address`) are
  sync, as they only parse their data.
- **Wallet creation**: wallets are created (or opened, if their data already
  exists) with `await Wallet.create(walletData, keys)` and
  `await MultisigWallet.create(walletData, keys)` instead of `new`, and loaded
  from their data directory with `await Wallet.load(...)`.
- **Numbers**: all integers (amounts, fee rates, timestamps, indexes, etc.)
  are still `BigInt` values (e.g. `1000n`), including those inside enums
  carrying data (e.g. `{ Fungible: 100n }`). Passing a `number` instead throws
  an `InvalidArg` error. As before, the fee estimation (`getFeeEstimation`) is
  a floating-point `number`.
- **Byte arrays**: the embedded media data and the proofs of reserves are
  `Uint8Array` values, instead of arrays of numbers.
- **Enums**: simple enums are strings (e.g. `"Regtest"`), enums carrying data
  are objects (e.g. `{ Fungible: 100n }`).
- **Objects**: data objects are plain JavaScript objects, there are no wrapper
  classes for them (e.g. `new rgblib.WalletData(...)`) anymore.
- **Optional fields**: object fields with no value are `null`. When passing an
  object, its optional fields must be present (set them to `null` if there's
  no value), otherwise an `InvalidArg` error is thrown.
- **Memory management**: the `drop()` method on `Wallet` and `dropOnline()`
  are gone — memory is released automatically by the garbage collector. A
  wallet (`Wallet` or `MultisigWallet`) keeps its data directory locked while
  it's open, so call `await wallet.close()` to release it right away (e.g. to
  load the wallet again), or declare it with `await using` (Node.js 24+) to
  close it when leaving its scope. Closing a wallet waits for the calls already
  made on it. Using a closed wallet rejects with a `WalletClosed` error.
- **Errors**: thrown (or rejected with) `Error` objects have the rgb-lib error
  variant name as `code` (e.g. `InsufficientAllocationSlots`, or `InvalidArg`
  for invalid arguments) and its description as `message`, so callers can
  distinguish error kinds without string parsing. The arguments of an async
  call are converted before it starts, so an argument of the wrong type throws
  right away instead of rejecting: `await` the call in a `try` block to handle
  both. A panic in rgb-lib, which signals a bug, throws (or rejects with) an
  error with the `Panic` code instead of aborting the process, and closes the
  wallet it happened in (create or load it again to keep using it).
- **New APIs**: the binding covers the same API as rgb-lib's other language
  bindings, so it adds `MultisigWallet`, the `Address`, `Cosigner`, `Invoice`,
  `RecipientInfo` and `TransportEndpoint` classes, and `Wallet` methods such as
  `getKeys`, `inspectPsbt` and `listPendingVanillaTxs`.

[napi-rs]: https://napi.rs
[rgb-lib]: https://github.com/RGB-Tools/rgb-lib
