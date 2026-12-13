#!/usr/bin/env bash
#
# Checks an OKF bundle (`.okf.zip`) with the official OKF validator.
#
# Usage: scripts/okf-validate.sh <bundle.okf.zip>
#
# - Fetches `validate.py` from open-knowledge-format at the pinned commit and
#   runs it with `--strict`: any error or warning exits 1.
# - The validator needs PyYAML: it runs in a throwaway venv with PyYAML from
#   `okf-validate-requirements.txt` (pinned wheels, checked by hash).
# - Needs python3 (with venv) and curl.
set -euo pipefail

OKF_VALIDATOR_COMMIT=dfef2d1572aba0f9a1b7d305f6cf02836b62cce1

requirements_file="$(dirname "$0")/okf-validate-requirements.txt"
validator_url="https://raw.githubusercontent.com/open-knowledge-format/open-knowledge-format/$OKF_VALIDATOR_COMMIT/skills/okf-generate/scripts/validate.py"

if [ $# -ne 1 ] || [ ! -f "$1" ]; then
  echo "Usage: $0 <bundle.okf.zip>" >&2
  exit 2
fi
bundle_zip=$1

work_dir=$(mktemp -d)
trap 'rm -rf "$work_dir"' EXIT

# python's zipfile, not `unzip`: it strips `..` and absolute paths.
python3 -m zipfile -e "$bundle_zip" "$work_dir/unpacked"

# An OpenKB export holds the bundle in one folder: that folder is the root.
bundle_root="$work_dir/unpacked"
top_level_entries=("$bundle_root"/*)
if [ ${#top_level_entries[@]} -eq 1 ] && [ -d "${top_level_entries[0]}" ]; then
  bundle_root=${top_level_entries[0]}
fi

curl -fsSL --retry 3 -o "$work_dir/validate.py" "$validator_url"

python3 -m venv "$work_dir/venv"
"$work_dir/venv/bin/pip" install --quiet --disable-pip-version-check \
  --only-binary :all: --require-hashes -r "$requirements_file"

echo "OKF validator at ${OKF_VALIDATOR_COMMIT:0:7}, --strict, on $bundle_zip:"
"$work_dir/venv/bin/python" "$work_dir/validate.py" --strict "$bundle_root"
