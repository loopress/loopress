#!/usr/bin/env bash
# Writes the inherited child theme `<parent>-acme` on the wpbox site and activates it.
# Usage: build.sh [storefront|astra|twentyseventeen]
set -euo pipefail
parent="${1:-storefront}"
[[ "$parent" =~ ^(storefront|astra|twentyseventeen)$ ]] || { echo "unknown parent: $parent" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
code="$(sed "s/@@PARENT@@/$parent/" "$here/fixture.php" | base64 -w0)"
wpbox wp theme is-installed "$parent" || wpbox wp theme install "$parent"
wpbox wp eval "eval('?>' . base64_decode('$code'));"
[ -n "${FIXTURE_NO_ACTIVATE:-}" ] || wpbox wp theme activate "$parent-acme"
