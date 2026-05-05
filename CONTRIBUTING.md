# RGB Lib Node.js bindings development

## Build

In order to build the bindings, clone the project (`git clone
https://github.com/RGB-Tools/rgb-lib-nodejs --recurse-submodules`), enter the
project root (`cd rgb-lib-nodejs`) and follow the next instructions.

Always make sure the submodule is up-to-date:

```shell
git submodule update --init --recursive
```

The procedure will build the [napi-rs] binding crate located at
`rgb-lib/bindings/napi/` using [cross] (submodule, with some patches).

The following platforms are supported:

- linux-x64
- linux-arm64
- darwin-x64
- darwin-arm64
- win32-x64

Each platform is built inside the `platforms` directory, where each one uses a
directory named `<OS>-<arch>` (e.g. `platforms/linux-x64`).

The build process produces:

- `rgb-lib-napi.<platform>.node` — the native Node.js addon (e.g. `rgb-lib-napi.linux-x64-gnu.node`)
- `index.js` — the module entry point (platform-specific path already baked in)
- `index.d.ts` — TypeScript declarations

### Requirements

General:

- [Docker]
- [cargo]
- [cross] (`cargo install cross`)
- [Node.js] and npm (for `@napi-rs/cli`)

### Procedure

Install Node.js devDependencies (includes `@napi-rs/cli`, needed by the build):

```sh
npm install
```

To build the package for the current host platform, from the project root run:

```sh
./platform_packages.sh build
```

To build the packages for all the supported platforms, from the project root
run:

```sh
./platform_packages.sh build all
```

To build the package for a specific platform (e.g. linux-arm64), from the
project root run:

```sh
./platform_packages.sh build linux arm64
```

## Install

Run these steps **in order** from the project root.

Install Node.js devDependencies (includes `@napi-rs/cli`, needed by the build):

```sh
npm install
```

Build the native package for the current host platform:

```sh
./platform_packages.sh build
```

Install the locally built package (`./platform_packages.sh install` must come
**after** `npm install`, otherwise `npm install` would overwrite it with the
published registry version):

```sh
./platform_packages.sh install
```

The install also lists the addon exports in the main package's `index.js`
(via `node update-index-exports.js`), so that ES modules can import them by
name: Node.js only exposes to ES modules the CommonJS exports it detects by
reading the source. Commit the updated `index.js` when the exports change.

## Run the example

To try the bindings, first complete the Install steps above, then from the
project root run:

```sh
npm run regtest_start   # to start regtest services
node example/example.ts
npm run regtest_stop    # to stop regtest services
```

The example lives in the `example` directory and stores its wallet data in
`example/data`. It is written in TypeScript and requires Node.js 24 or later,
which runs it directly, `await using` declarations included (on older versions
use e.g. `npx tsx example/example.ts`).

To type-check the example against the generated type definitions (which
requires having built a platform-specific package, see [Build](#build)), from
the project root run:

```sh
npm run check-example
```

## Format

To format the code, install the package then, from the project root, run:

```sh
npm run format
```

To only check the formatting (as done in CI), run:

```sh
npm run format:check
```

## CI

GitHub Actions workflows (in `.github/workflows`) run on pushes to `master`
and on pull requests:

- `lint.yml`: formatting check, `optionalDependencies` version check
  (`node update-opt-dep-version.js --check`) and shellcheck
- `build.yml`: builds the native packages for all supported platforms (on
  linux, with cross), then installs each one on a runner of its platform and
  checks the addon loads, both with `require` and from an ES module, where
  every export must be importable by name, and that an async call rejects with
  the rgb-lib error code (smoke tests). On linux-x64, the example is
  type-checked and run against the regtest services instead. The linux
  packages are also smoke tested in an Ubuntu 20.04 container, to check
  compatibility with it

The cross Docker image layers are cached in the GitHub Actions cache (written
by pushes to `master` only), via the `CROSS_IMAGE_BUILD_OPTS` variable, which
`platform_packages.sh` passes as extra `docker buildx build` options when
building the cross images.

To access the cache, the build job exposes the GitHub Actions runtime token to
the build steps. To avoid cache poisoning, the cache must only be written by
trusted code: pull requests only read it and the workflow must never be
triggered by `pull_request_target`.

## Version update

To update the version of the main package use `npm version`.
```sh
npm version --no-git-tag-version <new_version>
```

The postversion script will take care of updating versions for all
`optionalDependencies`.

The version for the native packages is automatically set by the
`platform_packages.sh` script (to the version of the main package) when setting
them up for the build.

## Publish

Publishing does not build the packages, so make sure you have already built
the platform-specific package(s) you want to publish (see [Build](#build)).

You also need to be authenticated with the npm registry. If a publish command
fails with a 404 error, it most likely means you are not logged in: run
`npm login` and then retry.

To publish all the platform-specific packages to the npm registry, from the
root of the project, run:

```sh
./platform_packages.sh publish all
```

To publish the package for a specific platform (e.g. linux-arm64), from the
project root run:

```sh
./platform_packages.sh publish linux arm64
```

To publish the main package to the npm registry, from the root of the project,
run (the build of any platform-specific package also copies the type
definitions it generates, which are the same for all platforms, to the project
root, where the main package ships them from):

```sh
npm publish --access public
```

For prerelease versions (e.g. `0.3.0-beta.7`), npm requires an explicit tag.
To publish as `latest`, use:

```sh
npm publish --access public --tag latest
```

The platform-specific publish script does this automatically for prerelease
versions.

[Docker]: https://docs.docker.com/engine/install/
[napi-rs]: https://napi.rs
[cargo]: https://github.com/rust-lang/cargo
[cross]: https://github.com/cross-rs/cross
[Node.js]: https://nodejs.org
