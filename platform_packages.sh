#!/usr/bin/env bash
#
# build platform-specific packages

set -e

if [ -n "$DOCKER_BUILD" ]; then
    npm install
fi

PLATFORM_DIR="platforms"
TEMPLATE_DIR="template"

# versions of the build tools and checksums of the downloads
# shellcheck source=build-tools.env
. ./build-tools.env

declare -A TARGETS
TARGETS["linux-x64"]="x86_64-unknown-linux-gnu"
TARGETS["linux-arm64"]="aarch64-unknown-linux-gnu"
TARGETS["darwin-x64"]="x86_64-apple-darwin"
TARGETS["darwin-arm64"]="aarch64-apple-darwin"
TARGETS["win32-x64"]="x86_64-pc-windows-msvc"

# link the windows addon to the static C runtime, so that it doesn't need the
# Visual C++ Redistributable installed. cargo-xwin keeps these target-specific
# flags, adding its own
export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS="${CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS:+$CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS }-C target-feature=+crt-static"

_die() {
    echo "ERR: $*"
    exit 1
}

_detect_platform() {
    echo "detecting current host platform"
    OS=$(node -e 'const os = require("os"); console.log(os.platform());')
    CPU=$(node -e 'const os = require("os"); console.log(os.arch());')
}

_detect_version() {
    _ensure_command jq "install with e.g. 'apt install jq'"
    echo "detecting package version"
    VERSION="$(jq -r '.version' package.json)"
}

_ensure_napi_cli() {
    local napi_bin
    napi_bin="$(pwd)/node_modules/.bin/napi"
    [ -x "$napi_bin" ] || _die "@napi-rs/cli not found: run 'npm install' in the project root first"
}

_ensure_command() {
    command -v "$1" >/dev/null 2>&1 || _die "$1 not found: $2"
}

# check the tools needed to build for the given OS and Rust target
_ensure_build_tools() {
    local os="$1"
    local target="$2"

    _ensure_command rustup "install with e.g. 'apt install rustup'"
    case $os in
        linux | darwin)
            _ensure_command cargo-zigbuild "install with 'cargo install cargo-zigbuild'"
            _ensure_command zig "install it from https://ziglang.org/download/"
            ;;
        win32)
            _ensure_command cargo-xwin "install with 'cargo install cargo-xwin'"
            _ensure_command clang "install with e.g. 'apt install clang'"
            _ensure_command llvm-lib "install with e.g. 'apt install llvm'"
            _ensure_command nasm "install with e.g. 'apt install nasm'"
            ;;
    esac
    if [ "$os" = "darwin" ]; then
        # to download the macOS SDK
        _ensure_command curl "install with e.g. 'apt install curl'"
        _ensure_command xz "install with e.g. 'apt install xz-utils'"
        _ensure_command sha256sum "install with e.g. 'apt install coreutils'"
    fi
    if [ -n "$KEEP" ]; then
        _ensure_command rsync "install with e.g. 'apt install rsync'"
    fi

    rustup target list --installed 2>/dev/null | grep -qFx "$target" \
        || _die "missing Rust target $target: install with 'rustup target add $target'"
}

_ensure_macos_sdk() {
    local sdk_dir sdk_path sdk_url tmp_dir
    sdk_dir="$(pwd)/.cache/macos-sdk"
    sdk_path="$sdk_dir/MacOSX$MACOS_SDK_VERSION.sdk"
    [ -d "$sdk_path" ] && return
    echo "downloading macOS SDK version $MACOS_SDK_VERSION to $sdk_path"
    sdk_url="https://github.com/joseluisq/macosx-sdks/releases/download/$MACOS_SDK_VERSION/MacOSX$MACOS_SDK_VERSION.sdk.tar.xz"
    mkdir -p "$sdk_dir"
    # download and extract to a temporary directory, moving the SDK in place
    # only once complete, so that a failed download doesn't leave a partial SDK
    # (removing the leftovers of earlier failed downloads)
    rm -rf "$sdk_dir"/.download.*
    tmp_dir="$(mktemp -d "$sdk_dir/.download.XXXXXX")"
    curl -fL -o "$tmp_dir/sdk.tar.xz" "$sdk_url"
    echo "$MACOS_SDK_SHA256  $tmp_dir/sdk.tar.xz" | sha256sum -c --quiet - \
        || _die "the checksum of the downloaded macOS SDK doesn't match"
    tar xJf "$tmp_dir/sdk.tar.xz" -C "$tmp_dir"
    mv "$tmp_dir/MacOSX$MACOS_SDK_VERSION.sdk" "$sdk_path"
    rm -rf "$tmp_dir"
    echo "successfully downloaded macOS SDK"
}

_build_package() {
    local os="$1"
    local cpu="$2"

    local platform platform_dir target
    platform="$os-$cpu"
    platform_dir="$PLATFORM_DIR/$platform"
    target=${TARGETS[$platform]}
    [ -z "$target" ] && _die "unsupported platform \"$os-$cpu\""
    _ensure_build_tools "$os" "$target"
    echo
    echo
    echo "================================================"
    echo "building for $platform ($target)"
    echo "================================================"
    echo

    # the napi triple is derived from the cargo target triple
    local napi_triple
    case $os in
        linux)
            napi_triple="$os-$cpu-gnu"
            ;;
        darwin)
            napi_triple="$os-$cpu"
            ;;
        win32)
            napi_triple="$os-$cpu-msvc"
            ;;
        *)
            _die "unsupported OS: $os"
            ;;
    esac

    # platform files initial setup
    if [ -z "$KEEP" ]; then
        # clear platform data then setup template files and rgb-lib submodule
        rm -rf "$platform_dir"
        mkdir -p "$PLATFORM_DIR"
        cp -a $TEMPLATE_DIR "$platform_dir"
        cp -a rgb-lib "$platform_dir/"
    else
        # only sync template files, keeping everything else as it is
        [ -d "$platform_dir" ] || _die "missing template dir, cannot sync"
        rsync -av $TEMPLATE_DIR/ "$platform_dir/"
    fi

    # include the repository LICENSE in each per-platform package
    cp LICENSE "$platform_dir/"

    # set platform-specific bits and version in package.json
    _detect_version
    sed -i \
        -e "s/%PLATFORM%/$platform/" \
        -e "s/%OS%/$os/" \
        -e "s/%CPU%/$cpu/" \
        -e "s/%VERSION%/$VERSION/" \
        "$platform_dir/package.json"

    # the linux addons link to glibc: declare it, so that npm skips the package
    # on other C libraries (e.g. musl), instead of installing one that fails to
    # load
    if [ "$os" = "linux" ]; then
        jq --indent 2 '.libc = ["glibc"]' "$platform_dir/package.json" >"$platform_dir/package.json.tmp"
        mv "$platform_dir/package.json.tmp" "$platform_dir/package.json"
    fi

    # set platform-specific bits in README.md
    sed -i \
        -e "s/%OS%/$os/" \
        -e "s/%CPU%/$cpu/" \
        "$platform_dir/README.md"

    # set the binary name in the index.js loader (napi CLI's default loader
    # does the same thing with extra ceremony we don't need since each
    # per-platform package only ships its own .node)
    sed -i \
        -e "s/%NAPI_TRIPLE%/$napi_triple/" \
        "$platform_dir/index.js"

    # build the napi crate via cargo-zigbuild (linux/darwin) or cargo-xwin (win32)
    #
    # napi names the .node file as "rgb-lib-napi.{napi_triple}.node"
    # and emits an auto-generated index.d.ts alongside it (from the #[napi]
    # annotations and /// doc comments in src/lib.rs), prepended with the
    # hand-written types in the dtsHeaderFile set in package.json.
    # Paths are relative to --cwd, the platform package directory.
    #
    # cargo-xwin and cargo-zigbuild download files to $HOME/.cache/{tool}/

    # for darwin cross-compilation, set the SDK path and the minimum macOS
    # version. zig links for macOS 13.0 at least, whatever the deployment
    # target (a zig upgrade can raise this), so the objects target it too
    if [ "$os" = "darwin" ]; then
        _ensure_macos_sdk
        export SDKROOT="${SDKROOT:-$(pwd)/.cache/macos-sdk/MacOSX$MACOS_SDK_VERSION.sdk}"
        export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
    fi

    "$(pwd)/node_modules/.bin/napi" build \
        --cwd "$platform_dir" \
        --cross-compile \
        --release \
        --manifest-path rgb-lib/bindings/napi/Cargo.toml \
        --package-json-path package.json \
        --target "$target" \
        --platform \
        --no-js \
        -o .

    # the type definitions are the same for all platforms, ship them with the
    # main package too
    cp "$platform_dir/index.d.ts" index.d.ts
}

_publish_package() {
    local os="$1"
    local cpu="$2"

    local platform platform_dir target
    platform="$os-$cpu"
    platform_dir="$PLATFORM_DIR/$platform"
    target=${TARGETS[$platform]}
    [ -z "$target" ] && _die "unsupported platform \"$os-$cpu\""
    echo "publishing package for $platform ($target)"

    pushd "$platform_dir"
    local is_prerelease
    is_prerelease="$(node -pe "require('./package.json').version.includes('-')")"
    if [ "$is_prerelease" = "true" ]; then
        npm publish --access public --tag latest
    else
        npm publish --access public
    fi
    popd
}

# package builds
_build() {
    _ensure_napi_cli
    case "$1" in
        "")
            _detect_platform
            _build_package "$OS" "$CPU"
            ;;
        all)
            echo "building for all platforms"
            _build_package "linux" "x64"
            _build_package "linux" "arm64"
            _build_package "darwin" "x64"
            _build_package "darwin" "arm64"
            _build_package "win32" "x64"
            ;;
        *)
            echo "building for the specified platform"
            _build_package "$1" "$2"
            ;;
    esac
}

# local platform package installation
_install() {
    local platform_dir
    _detect_platform
    echo "installing package for $OS-$CPU"
    platform_dir="$PLATFORM_DIR/$OS-$CPU"
    _detect_version
    pushd "$platform_dir"
    npm pack
    popd
    npm install --no-save "$platform_dir/rgb-tools-rgb-lib-$OS-$CPU-$VERSION.tgz"
    # list the exports of the installed addon in the main package's index.js
    node update-index-exports.js
}

# package publishing
_publish() {
    case "$1" in
        all)
            echo "publishing packages for all platforms"
            _publish_package "linux" "x64"
            _publish_package "linux" "arm64"
            _publish_package "darwin" "x64"
            _publish_package "darwin" "arm64"
            _publish_package "win32" "x64"
            ;;
        *)
            echo "publishing the package for the specified platform"
            _publish_package "$1" "$2"
            ;;
    esac
}

_help() {
    echo "$(basename "$0") [build|install|publish] [<OS> <CPU>|all|]"
    echo ""
    echo "commands:"
    echo "    build          build the native library for the specifed platform(s)"
    echo "    install        installs the package for the current host platform"
    echo "    publish        publish the package for the specified platform(s)"
    echo ""
    echo "arguments:"
    echo "    build          none: build for the current host platform"
    echo "                   <OS> and <CPU>: build for the specifed platform"
    echo '                   "all": build for all supported platforms'
    echo "    install        takes no arguments"
    echo "    publish        <OS> and <CPU>: publish the package for the specifed platform"
    echo '                   "all": publish the packages for all supported platforms'
}

case $1 in
    build)
        _build "$2" "$3"
        ;;
    install)
        _install
        ;;
    publish)
        _publish "$2" "$3"
        ;;
    *)
        _help
        ;;
esac
