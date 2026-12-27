#!/usr/bin/env bash
# Makes what the AUR needs out of the Debian packages of a release, and tries it out:
#
#   1. fills the version and the checksums of those packages into packaging/aur/PKGBUILD,
#   2. builds the Arch package from it, installs it and starts the application,
#   3. leaves the finished PKGBUILD in the output directory, and next to it an archive of
#      the PKGBUILD and its .SRCINFO: the two files an AUR repository consists of.
#
#   scripts/arch-package.sh <version> <directory with the .deb files> <output directory>
#
# This runs on Arch Linux as root, in a system that may be changed: a container. It installs
# the packages Silverload depends on, and Silverload itself. Besides base-devel it needs
# namcap, pacman-contrib and xorg-server-xvfb.
set -euo pipefail

version=${1:?usage: arch-package.sh <version> <directory with the .deb files> <output directory>}
debs=$(realpath "${2:?the directory with the .deb files is missing}")
# Made absolute here, because the work below happens in a directory of its own.
mkdir -p "${3:?the output directory is missing}"
output=$(realpath "$3")
root=$(realpath "$(dirname "$0")/..")
user=silverload-build

for name in "Silverload_${version}_amd64.deb" "Silverload_${version}_arm64.deb"; do
  if [ ! -f "$debs/$name" ]; then
    echo "$debs/$name is missing: the checksums of both architectures are needed." >&2
    exit 1
  fi
done

# makepkg refuses to work as root, so the package is built by a user made for it.
id "$user" >/dev/null 2>&1 || useradd --create-home "$user"
work=$(mktemp -d)
cp "$root/packaging/aur/PKGBUILD" "$debs"/Silverload_"$version"_*.deb "$work"
# The licence is a download from the release's tag, which a draft release does not have yet.
# With the file in place makepkg takes it as that download.
cp "$root/LICENSE" "$work/silverload-bin-$version-LICENSE"
chown -R "$user" "$work"
cd "$work"
as_user() { runuser -u "$user" -- "$@"; }

sed -i "s/^pkgver=.*/pkgver=$version/; s/^pkgrel=.*/pkgrel=1/" PKGBUILD
as_user updpkgsums
as_user makepkg --printsrcinfo >.SRCINFO
chown "$user" .SRCINFO

echo "== Checking the PKGBUILD"
namcap PKGBUILD

echo "== Building the package"
# Everything it depends on has to exist in the repositories, or this is where it shows.
mapfile -t depends < <(sed -n 's/^\tdepends = //p' .SRCINFO)
pacman -S --noconfirm --needed "${depends[@]}"
as_user makepkg --force
package=$(ls "$work"/silverload-bin-"$version"-*.pkg.tar.zst)

echo "== Checking the package"
# namcap reports what it finds as E (error) or W (warning). An error fails the run.
findings=$(namcap "$package")
echo "$findings"
if grep -q ' E: ' <<<"$findings"; then
  exit 1
fi

echo "== Installing and starting it"
pacman -U --noconfirm "$package"
# WebKit's sandbox cannot be set up by root inside a container.
WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 "$root/scripts/smoke-test.sh" /usr/bin/silverload

cp PKGBUILD "$output"
# An archive, because a release on GitHub cannot hold a file called .SRCINFO.
tar -czf "$output/silverload-bin-$version.aur.tar.gz" PKGBUILD .SRCINFO
echo "== The PKGBUILD for $version and the archive for the AUR are in $output"
