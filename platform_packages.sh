#!/usr/bin/env bash
#
# build platform-specific packages

set -e

PLATFORM_DIR="platforms"
TEMPLATE_DIR="template"
CROSS_COMMIT="2870a0cef9308febf8b4b75a83542d9a3d319ffe"
CROSS_TOOLCHAIN_COMMIT="d139724ffa5d4bf5355e05eb9ada2b21cb2b9c44"
OSX_VERSION="12.3"

declare -A TARGETS
TARGETS["linux-x64"]="x86_64-unknown-linux-gnu"
TARGETS["linux-arm64"]="aarch64-unknown-linux-gnu"
TARGETS["darwin-x64"]="x86_64-apple-darwin"
TARGETS["darwin-arm64"]="aarch64-apple-darwin"
TARGETS["win32-x64"]="x86_64-pc-windows-gnu"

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
    echo "detecting package version"
    VERSION="$(jq -r '.version' package.json)"
}

_checkout_commit() {
    local commit="$1"
    # fetch the commit if missing (e.g. with shallow submodules), keeping the
    # clone shallow only if it already is
    if ! git cat-file -e "$commit^{commit}" 2>/dev/null; then
        if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
            git fetch --depth 1 origin "$commit"
        else
            git fetch origin "$commit"
        fi
    fi
    git reset --hard "$commit"
}

_reset_cross() {
    local clean="$1"
    _checkout_commit $CROSS_COMMIT
    pushd docker/cross-toolchains
    _checkout_commit $CROSS_TOOLCHAIN_COMMIT
    popd
    if [ -n "$clean" ]; then
        (git submodule update)
    fi
}

_patch_base_image_version() {
    local bump_ubuntu="$1"
    # patch base ubuntu image version, not for linux targets as the libc of the
    # base image sets the minimum glibc version required by the library
    if [ -n "$bump_ubuntu" ]; then
        for f in docker/Dockerfile* docker/cross-toolchains/docker/Dockerfile.* src/docker/shared.rs; do
            sed -i \
                -e 's/ubuntu:20/ubuntu:22/' \
                "$f"
        done
        # patch wine version for updated ubuntu
        sed -i \
            -e 's/version="9.0.0.0~focal-1"/version="10.0.0.0~jammy-1"/' \
            -e 's/focal/jammy/g' \
            docker/wine.sh
    fi
    # patch linux-image.sh for updated debian kernel
    sed -i \
        -e 's/kversion=5.10.0-26/kversion=6.1.0-48/' \
        -e 's/bullseye/bookworm/' \
        -e 's/archive-key-{7.0,8,9,10,11}/archive-key-12/' \
        -e 's/release-{7,8,9,10,11}/release-12/' \
        -e 's/archive_{2020,2021,2022,2023,2024}/archive_2025/' \
        docker/linux-image.sh
}

_build_docker_image() {
    # GITHUB_REF_* are unset as the cross xtask derives image tags from them
    # (failing on some refs, e.g. tags) even if --tag is passed.
    # CROSS_IMAGE_BUILD_OPTS (e.g. for layer caching) is only passed to the
    # image build, as CROSS_BUILD_OPTS is also used by cross for pre-build
    if [ -n "$CROSS_IMAGE_BUILD_OPTS" ]; then
        env -u GITHUB_REF_TYPE -u GITHUB_REF_NAME \
            CROSS_BUILD_OPTS="$CROSS_IMAGE_BUILD_OPTS" \
            cargo build-docker-image "$@"
    else
        env -u GITHUB_REF_TYPE -u GITHUB_REF_NAME \
            cargo build-docker-image "$@"
    fi
}

_build_cross_image() {
    local target="$1"
    local os="$2"

    pushd cross

    _reset_cross
    if [ "$os" = "linux" ]; then
        _patch_base_image_version
    else
        _patch_base_image_version 1
    fi

    _build_docker_image "$target" --tag local

    if [ -z "$KEEP" ]; then
        _reset_cross 1
    fi

    popd
}

_build_cross_image_darwin() {
    local target="$1"

    pushd cross

    _reset_cross
    _patch_base_image_version 1

    # patch darwin scripts
    sed -i \
        -e "s/OSX_VERSION_MIN=10.7/OSX_VERSION_MIN=$OSX_VERSION/" \
        docker/cross-toolchains/docker/darwin.sh
    sed -i \
        -e 's#-fuse-ld=#-fuse-ld=/opt/osxcross/bin/#' \
        docker/cross-toolchains/docker/darwin-entry.sh

    MACOS_SDK_URL="https://github.com/joseluisq/macosx-sdks/releases/download/$OSX_VERSION/MacOSX$OSX_VERSION.sdk.tar.xz"
    _build_docker_image "$target-cross" --tag local --build-arg "MACOS_SDK_URL=$MACOS_SDK_URL"

    if [ -z "$KEEP" ]; then
        _reset_cross 1
    fi

    popd
}

_ensure_napi_cli() {
    local napi_bin
    napi_bin="$(pwd)/node_modules/.bin/napi"
    [ -x "$napi_bin" ] || _die "@napi-rs/cli not found — run 'npm install' in the repo root first"
}

_ensure_cross() {
    command -v cross >/dev/null 2>&1 || _die "cross not found in PATH — install with 'cargo install cross' (also requires Docker)"
}

_build_package() {
    local os="$1"
    local cpu="$2"

    local platform platform_dir target
    platform="$os-$cpu"
    platform_dir="$PLATFORM_DIR/$platform"
    target=${TARGETS[$platform]}
    [ -z "$target" ] && _die "unsupported platform \"$os-$cpu\""
    echo
    echo
    echo "================================================"
    echo "building for $platform ($target)"
    echo "================================================"
    echo

    # napi names the .node file as rgb-lib-napi.{napi_triple}.node
    # the napi triple is derived from the cargo target triple
    local napi_triple
    case $os in
        linux)
            _build_cross_image "$target" "$os"
            napi_triple="$os-$cpu-gnu"
            ;;
        darwin)
            _build_cross_image_darwin "$target"
            napi_triple="$os-$cpu"
            ;;
        win32)
            _build_cross_image "$target" "$os"
            napi_triple="$os-$cpu-gnu"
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

    # configure cross (Cross.toml must live next to the Cargo.toml being built)
    cp Cross.toml "$platform_dir/rgb-lib/bindings/napi/"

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

    # build the napi crate via cross
    # napi CLI names the binary: rgb-lib-napi.{napi_triple}.node
    # and emits an auto-generated index.d.ts alongside it (from the
    # #[napi] annotations and /// doc comments in src/lib.rs), prepended with
    # the hand-written types in the dtsHeaderFile set in package.json.
    # Paths are relative to --cwd, the platform package directory.
    "$(pwd)/node_modules/.bin/napi" build \
        --cwd "$platform_dir" \
        --use-cross \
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
    _ensure_cross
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
    echo "                   \"all\": build for all supported platforms"
    echo "    install        takes no arguments"
    echo "    publish        <OS> and <CPU>: publish the package for the specifed platform"
    echo "                   \"all\": publish the packages for all supported platforms"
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
