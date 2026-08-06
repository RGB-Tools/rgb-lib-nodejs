# RGB Lib Node.js bindings development

## Build

In order to build the bindings, clone the project (`git clone
https://github.com/RGB-Tools/rgb-lib-nodejs --recurse-submodules`), enter the
project root (`cd rgb-lib-nodejs`) and follow the next instructions.

Always make sure the submodule is up-to-date:

```shell
git submodule update --init --recursive
```

The procedure will build the [rgb-lib C++ bindings] using [cross] (submodule,
with some changes), which will be used to generate the native Node.js addon
upon installation on the target system.

The following platforms are supported:

- linux-x64
- linux-arm64
- darwin-x64
- darwin-arm64
- win32-x64

Each platform needs a different setup (native library name, node-gyp
configuration, etc.) which is taken care of via the `platform_packakes.sh` bash
script. Platform-specific packages are built inside the `platforms` directory,
where each one uses a directory named `<OS>-<arch>` (e.g.
`platforms/linux-x64`).

The build process will generate the following files (paths relative to the
native package):

- the native library in `rgb-lib/bindings/c-ffi/target/<target-triple>/release/`
- `rgblib.hpp` in `rgb-lib/bindings/c-ffi/`
- `swig_wrap.cxx` in the root directory

### Requirements

General:

- [Docker]
- [cargo]
- [cross] (`cargo install cross`)
- [Swig] 4.3+

Windows only:

- dlltool (binutils-mingw-w64-x86-64)
- gendef (mingw-w64-tools)

### Procedure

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

To install the native package for the current host platform, from the project
root run:

```sh
./platform_packages.sh install
```

To install the main package, from the project root run:

```sh
npm install
```

## Run the example

To try the bindings, first build the native package for the current host
platform and install it, then from the project root run:

```sh
mkdir data
npm run regtest_start   # to start regtest services
node example.js
npm run regtest_stop    # to stop regtest services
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
  checks the addon loads (smoke test). On linux-x64, `example.js` is run
  against the regtest services instead. The linux packages are also smoke
  tested in an Ubuntu 20.04 container, to check compatibility with it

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
run:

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
[Swig]: https://github.com/swig/swig
[cargo]: https://github.com/rust-lang/cargo
[cross]: https://github.com/cross-rs/cross
[rgb-lib C++ bindings]: https://github.com/RGB-Tools/rgb-lib/tree/master/bindings/c-ffi
