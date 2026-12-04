#!/bin/sh
# Installs the Typst release binary that shark tested, and checks its SHA-256 before it is unpacked.
#
#   sh install-typst.sh [<directory>]     (default: ~/.local/bin)
#
# Typst typesets the documents of the shark-overdrive reader (Claude Code only). The shark kit itself never needs
# it. The sums are the GitHub release digests of v0.15.1 (released 2026-07-17, pinned 2026-11-27).
set -eu

version=v0.15.1
dest="${1:-$HOME/.local/bin}"

os="$(uname -s)"
arch="$(uname -m)"
case "$os/$arch" in
  Darwin/arm64)               asset=typst-aarch64-apple-darwin ;;
  Darwin/x86_64)              asset=typst-x86_64-apple-darwin ;;
  Linux/x86_64)               asset=typst-x86_64-unknown-linux-musl ;;
  Linux/aarch64|Linux/arm64)  asset=typst-aarch64-unknown-linux-musl ;;
  *) echo "install-typst: no release binary for $os/$arch" >&2; exit 1 ;;
esac
case "$asset" in
  typst-aarch64-apple-darwin)        sum=48f62ed034aa3a7978309579ac6ca00045e2ef0da73114e8af27cfd8e74dc05a ;;
  typst-x86_64-apple-darwin)         sum=7f9fdd9584866245de9a79e0add8f9236fae6f40a8a45e2c4771ccc14db4e0fa ;;
  typst-x86_64-unknown-linux-musl)   sum=a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c ;;
  typst-aarch64-unknown-linux-musl)  sum=5aa8d74a3d906e60ea12a66ac2f37f8eef1b14cbad7182a745e393a10c23dcee ;;
esac

if command -v sha256sum >/dev/null 2>&1; then hash() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then hash() { shasum -a 256 "$1" | cut -d' ' -f1; }
else echo "install-typst: no sha256sum or shasum" >&2; exit 1; fi

mkdir -p "$dest"
tmp="$(mktemp -d "$dest/.typst.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/$asset.tar.xz" "https://github.com/typst/typst/releases/download/$version/$asset.tar.xz"
got="$(hash "$tmp/$asset.tar.xz")"
if [ "$got" != "$sum" ]; then
  echo "install-typst: SHA-256 mismatch for $asset: got $got, expected $sum. Nothing installed." >&2
  exit 1
fi
tar -xJf "$tmp/$asset.tar.xz" -C "$tmp"
chmod 755 "$tmp/$asset/typst"
mv "$tmp/$asset/typst" "$dest/typst"
echo "install-typst: installed $version ($asset) at $dest/typst"
case ":$PATH:" in *":$dest:"*) ;; *) echo "install-typst: add $dest to PATH" ;; esac
