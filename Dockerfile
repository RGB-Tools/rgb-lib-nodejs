FROM debian:trixie-slim

# dependencies
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates cmake pkg-config make g++ clang llvm git nasm curl jq \
        rsync xz-utils rustup \
    && apt-get clean && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*

# node
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && apt-get clean && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*

# versions of the build tools and checksums of the downloads
COPY build-tools.env /usr/local/share/build-tools.env

# zig, for the architecture of the image
RUN . /usr/local/share/build-tools.env \
    && arch="$(uname -m)" \
    && case "$arch" in \
        x86_64) sha256="$ZIG_SHA256_X86_64" ;; \
        aarch64) sha256="$ZIG_SHA256_AARCH64" ;; \
        *) echo "unsupported architecture: $arch" && exit 1 ;; \
    esac \
    && tarball="zig-$arch-linux-$ZIG_VERSION.tar.xz" \
    && curl -fLO "https://ziglang.org/download/$ZIG_VERSION/$tarball" \
    && echo "$sha256  $tarball" | sha256sum -c - \
    && tar xf "$tarball" -C /usr/local \
    && ln -s "/usr/local/zig-$arch-linux-$ZIG_VERSION/zig" /usr/local/bin/zig \
    && rm "$tarball"

# unprivileged user, owning the rust toolchain and the cargo directory
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH
RUN useradd -m -u 1000 user \
    && mkdir "$RUSTUP_HOME" "$CARGO_HOME" \
    && chown user:user "$RUSTUP_HOME" "$CARGO_HOME"
USER user
WORKDIR /home/user/rgb-lib-nodejs

# rust toolchain, cross-compilation targets and tools
RUN . /usr/local/share/build-tools.env \
    && rustup toolchain install "$RUST_VERSION" --profile minimal \
        --target x86_64-unknown-linux-gnu,aarch64-unknown-linux-gnu,x86_64-apple-darwin,aarch64-apple-darwin,x86_64-pc-windows-msvc \
    && rustup default "$RUST_VERSION"
RUN . /usr/local/share/build-tools.env \
    && cargo install --locked \
        "cargo-zigbuild@$CARGO_ZIGBUILD_VERSION" "cargo-xwin@$CARGO_XWIN_VERSION" \
    && rm -rf "$CARGO_HOME/registry" "$CARGO_HOME/git"

# pre-create user mountpoints so the named volumes inherit the ownership
RUN mkdir ~/.cache node_modules "$CARGO_HOME/registry" "$CARGO_HOME/git"

ENTRYPOINT ["/home/user/rgb-lib-nodejs/platform_packages.sh"]
CMD ["build", "all"]
