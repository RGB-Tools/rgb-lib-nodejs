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
`rgb-lib/bindings/napi/` using [cargo-zigbuild] (Linux/macOS) or
[cargo-xwin] (Windows) for cross-compilation.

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

### Docker

#### Requirements

- [docker]
- [docker-compose]

#### Procedure

To build the docker image required to build the bindings, run:

```sh
docker compose build
```

Before the first build, create the `node_modules` directory on the host, if
missing, so that it's owned by the host user (otherwise Docker creates it as
root, to mount the `node_modules` volume on it, and a later local
`npm install` fails):

```sh
mkdir -p node_modules
```

To build packages for all supported platforms, run:

```sh
docker compose run --rm builder
```

The output is stored in the `platforms/` directory on the host.

The container runs as an unprivileged user with UID 1000 to match the host
user's ownership, so that produced files are accessible. If the host user has
an uid other than 1000, local changes are required to match that.

A named Docker volume `rgb-lib-nodejs_node_modules` is used for `node_modules`
to prevent `npm install` output from conflating with the host's workspace.
Others cache the cargo registry and git dependencies, and the downloads of
the cross-compilation tools (in `~/.cache`).

To build packages for a specific platform (e.g. linux-arm64), run:

```sh
docker compose run --rm builder build linux arm64
```

To cleanup cached data, run:

```sh
docker volume rm rgb-lib-nodejs_node_modules
docker volume rm rgb-lib-nodejs_cargo_registry
docker volume rm rgb-lib-nodejs_cargo_git
docker volume rm rgb-lib-nodejs_user_cache
```

### Local

#### Requirements

- [rustup], with the [rust target] of each platform to build
- [node.js] and npm
- jq
- rsync, only to rebuild keeping the platform directory (`KEEP=1`)

For linux and macOS:

- [cargo-zigbuild]
- [zig]

For macOS, to download the macOS SDK:

- curl
- xz
- sha256sum

For windows:

- [cargo-xwin]
- clang
- llvm
- [nasm]

The build only checks the tools needed by the platform it builds. The versions
used by CI and the Docker builder are in [build-tools.env](build-tools.env).

#### Procedure

Install Node.js devDependencies (includes `@napi-rs/cli`, needed by the build).

```sh
npm install
```

Note: the macOS SDK is automatically downloaded to `.cache/macos-sdk/` (inside
the project root) on the first darwin build, and checked against its checksum
in [build-tools.env](build-tools.env).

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
  (`node update-opt-dep-version.js --check`) and shellcheck (`-x`, to follow
  `build-tools.env`)
- `build.yml`: builds the native packages for all supported platforms (on
  linux, cross-compiling as the local procedure does), then installs each one
  on a runner of its platform and checks the addon loads, both with `require`
  and from an ES module, where every export must be importable by name, and
  that an async call rejects with the rgb-lib error code (smoke tests). On
  linux-x64, the example is type-checked and run against the regtest services
  instead. The linux packages are also smoke tested in an Ubuntu 20.04
  container, to check compatibility with it

The build job installs the cross-compilation tools needed by the platform it
builds on the runner (it does not use the Docker builder, which runs as UID
1000), at the versions in [build-tools.env](build-tools.env), shared with the
[Dockerfile](Dockerfile), verifying the checksums of the downloads. The
win32 build also checks the addon doesn't import the Visual C++ runtime, which
it links statically, as the windows runners have the Redistributable
installed.

The cargo registry and git dependencies, the macOS SDK and the windows CRT and
SDK headers are cached in the GitHub Actions cache (written by pushes to
`master` only). The crate's target directory is not, as each run builds it in
a fresh per-platform copy of the project.

To avoid cache poisoning, the cache must only be written by trusted code: pull
requests only read it and the workflow must never be triggered by
`pull_request_target`.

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
root, where the main package ships them from; before publishing,
`check-index-dts.js` checks they match the ones of the platform packages built,
and that those are of the version being published):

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

[napi-rs]: https://napi.rs
[cargo-zigbuild]: https://github.com/rust-cross/cargo-zigbuild
[cargo-xwin]: https://github.com/messense/cargo-xwin
[docker]: https://docs.docker.com/engine/install/
[docker-compose]: https://docs.docker.com/compose/install/
[nasm]: https://nasm.us
[zig]: https://ziglang.org
[node.js]: https://nodejs.org
[rust target]: https://rust-lang.github.io/rustup/cross-compilation.html
[rustup]: https://rustup.rs
