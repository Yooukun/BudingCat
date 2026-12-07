#!/usr/bin/env bash
# Keep the designated requirement stable so macOS recognizes BudingCat updates.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ID="com.budingcat.desktop"
CERT_NAME="BudingCat Code Signing"
SIGNING_DIR="${BUDINGCAT_MAC_SIGNING_DIR:-$HOME/Library/Application Support/BudingCat Signing}"
REQUIREMENT_FILE="$SCRIPT_DIR/macos-signing.requirement"
RCODESIGN_VERSION="0.29.0"
RCODESIGN_URL="https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/${RCODESIGN_VERSION}/apple-codesign-${RCODESIGN_VERSION}-macos-universal.tar.gz"
RCODESIGN_SHA256="d98372d5524226ccf9dc0eda03d4e4f5826182dabb2fc3f2bd303ed9113a748d"
WORK_DIR=""
MOUNT_POINT=""

usage() {
  cat <<'EOF'
Usage:
  scripts/macos-codesign.sh create-cert [output-dir]
  scripts/macos-codesign.sh build
  scripts/macos-codesign.sh package <BudingCat.app> <output.zip>
  scripts/macos-codesign.sh sign <BudingCat.app>
  scripts/macos-codesign.sh requirement <BudingCat.app>
  scripts/macos-codesign.sh verify <BudingCat.app> [designated-requirement]
  scripts/macos-codesign.sh verify-artifact <file.zip|file.dmg|file.app.tar.gz> [designated-requirement]
EOF
  exit "${1:-2}"
}

die() {
  echo "error: $*" >&2
  if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
    echo "::error::$*"
  fi
  exit 1
}

step_summary() {
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    printf '%s\n' "$*" >> "$GITHUB_STEP_SUMMARY"
  fi
}

cleanup() {
  if [[ -n "$MOUNT_POINT" ]]; then
    hdiutil detach "$MOUNT_POINT" >/dev/null 2>&1 ||
      hdiutil detach -force "$MOUNT_POINT" >/dev/null 2>&1 || true
  fi
  if [[ -n "$WORK_DIR" ]]; then
    rm -rf "$WORK_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT

bundle_id() {
  /usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist"
}

designated_requirement() {
  codesign -d -r- "$1" 2>&1 | sed -n 's/^#* *designated => //p'
}

print_requirement() {
  local requirement
  requirement="$(designated_requirement "$1")"
  [[ -n "$requirement" ]] || die "$1 has no designated requirement"
  echo "$requirement"
}

verify_app() {
  local app="$1" requirement="$2"
  [[ "$(bundle_id "$app")" == "$APP_ID" ]] || die "unexpected bundle identifier in $app"
  codesign --verify --deep --strict --all-architectures --verbose=2 -R "=$requirement" "$app" || return 1
  [[ "$(designated_requirement "$app")" == "$requirement" ]] ||
    die "$app has a different designated requirement"
}

expected_requirement() {
  [[ -s "$REQUIREMENT_FILE" ]] || die "missing public signing requirement: $REQUIREMENT_FILE"
  cat "$REQUIREMENT_FILE"
}

new_work_dir() {
  mktemp -d "${TMPDIR:-/tmp}/budingcat-sign.XXXXXX"
}

find_app() {
  find "$1" -maxdepth 1 -name '*.app' -type d -print -quit
}

ensure_rcodesign() {
  if command -v rcodesign >/dev/null 2>&1; then
    command -v rcodesign
    return 0
  fi
  local tgz="$WORK_DIR/rcodesign.tar.gz" extract="$WORK_DIR/rcodesign-bin" bin
  mkdir -p "$extract"
  curl -fsSL "$RCODESIGN_URL" -o "$tgz" || die "failed to download rcodesign ${RCODESIGN_VERSION}"
  printf '%s  %s\n' "$RCODESIGN_SHA256" "$tgz" | shasum -a 256 -c - >/dev/null ||
    die "rcodesign ${RCODESIGN_VERSION} SHA-256 checksum mismatch"
  tar -xzf "$tgz" -C "$extract"
  bin="$(find "$extract" -name rcodesign -type f -print -quit)"
  [[ -n "$bin" ]] || die "rcodesign binary not found inside archive"
  chmod +x "$bin"
  echo "$bin"
}

check_identity() {
  local p12="${MACOS_SIGNING_CERT_P12_BASE64:-}" password="${MACOS_SIGNING_CERT_PASSWORD:-}"
  expected_requirement >/dev/null
  if [[ -n "$p12" || -n "$password" ]]; then
    [[ -n "$p12" && -n "$password" ]] || die "the CI signing certificate and its password must both be configured"
  elif [[ -z "${MACOS_SIGNING_IDENTITY:-}" ]]; then
    [[ -s "$SIGNING_DIR/budingcat-signing.p12" && -s "$SIGNING_DIR/budingcat-signing.password" ]] ||
      die "BudingCat's signing identity was not found in $SIGNING_DIR"
  fi
}

sign_app() {
  local app="$1" requirement rcodesign_bin p12_file password_file
  [[ -d "$app" && ! -L "$app" ]] || die "app bundle not found: $app"
  [[ "$(bundle_id "$app")" == "$APP_ID" ]] || die "unexpected bundle identifier in $app"
  check_identity
  requirement="$(expected_requirement)"
  umask 077
  WORK_DIR="$(new_work_dir)"

  if [[ -n "${MACOS_SIGNING_IDENTITY:-}" && -z "${MACOS_SIGNING_CERT_P12_BASE64:-}" ]]; then
    ditto "$app" "$WORK_DIR/signed.app"
    codesign --force --sign "$MACOS_SIGNING_IDENTITY" --identifier "$APP_ID" \
      --requirements "designated => $requirement" --timestamp=none "$WORK_DIR/signed.app"
  else
    p12_file="$SIGNING_DIR/budingcat-signing.p12"
    password_file="$SIGNING_DIR/budingcat-signing.password"
    if [[ -n "${MACOS_SIGNING_CERT_P12_BASE64:-}" ]]; then
      p12_file="$WORK_DIR/signing.p12"
      password_file="$WORK_DIR/signing.password"
      printf '%s' "$MACOS_SIGNING_CERT_P12_BASE64" | tr -d '[:space:]' | base64 --decode > "$p12_file"
      printf '%s' "$MACOS_SIGNING_CERT_PASSWORD" > "$password_file"
    fi
    # Sign directly with the private key. No Keychain trust change is needed.
    rcodesign_bin="$(ensure_rcodesign)"
    csreq -r "=$requirement" -b "$WORK_DIR/dr.csreq"
    "$rcodesign_bin" sign --p12-file "$p12_file" --p12-password-file "$password_file" \
      --code-requirements-file "$WORK_DIR/dr.csreq" --timestamp-url none "$app" "$WORK_DIR/signed.app"
  fi

  verify_app "$WORK_DIR/signed.app" "$requirement"
  mv "$app" "$WORK_DIR/original.app"
  if ! mv "$WORK_DIR/signed.app" "$app"; then
    mv "$WORK_DIR/original.app" "$app"
    die "could not replace the app bundle with the verified signed copy"
  fi
  step_summary "macOS signing: $requirement"
}

package_app() {
  local app="$1" output="$2" candidate
  [[ "$output" == *.zip && ! -e "$output" ]] || die "expected a new ZIP path: $output"
  # The signing and verification stages each use their own temporary workspace.
  bash "$SCRIPT_DIR/macos-codesign.sh" sign "$app"
  WORK_DIR="$(new_work_dir)"
  candidate="$WORK_DIR/package.zip"
  ditto -c -k --keepParent "$app" "$candidate"
  bash "$SCRIPT_DIR/macos-codesign.sh" verify-artifact "$candidate"
  mv "$candidate" "$output"
  shasum -a 256 "$output"
}

build_app() {
  check_identity
  cd "$SCRIPT_DIR/.."
  npm run tauri:build -- --bundles app -- --locked
  local app="src-tauri/target/release/bundle/macos/BudingCat.app" version
  version="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")"
  package_app "$app" "src-tauri/target/release/bundle/BudingCat-${version}-macOS-$(uname -m).zip"
}

verify_artifact() {
  local file="$1" requirement="$2" app="" mounted="" attempt
  [[ -f "$file" ]] || die "release artifact not found: $file"
  [[ -n "$requirement" ]] || die "no designated requirement given for $file"
  WORK_DIR="$(new_work_dir)"

  case "$file" in
    *.zip)
      ditto -x -k "$file" "$WORK_DIR"
      app="$(find_app "$WORK_DIR")"
      ;;
    *.dmg)
      MOUNT_POINT="$WORK_DIR/mnt"
      mkdir -p "$MOUNT_POINT"
      for attempt in 1 2 3; do
        if hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$MOUNT_POINT" "$file" >/dev/null; then
          mounted=1
          break
        fi
        sleep $((attempt * 3))
      done
      [[ -n "$mounted" ]] || die "could not mount $file"
      app="$(find_app "$MOUNT_POINT")"
      ;;
    *.tar.gz | *.tgz)
      tar -xzf "$file" -C "$WORK_DIR"
      app="$(find_app "$WORK_DIR")"
      ;;
    *)
      die "unsupported release artifact: $file"
      ;;
  esac

  [[ -n "$app" ]] || die "no .app bundle found in $file"
  verify_app "$app" "$requirement" || die "the app in $file is not signed as expected"
  echo "$file: verified"
}

create_cert() {
  local out="$1" fingerprint
  [[ ! -e "$out" ]] || die "$out already exists. Reuse the existing signing identity."
  command -v openssl >/dev/null || die "openssl is required"

  umask 077
  [[ -d "$(dirname "$out")" ]] || die "signing directory parent does not exist"
  if git -C "$(dirname "$out")" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    die "$out is inside a git work tree; keep the private key outside the repository"
  fi
  WORK_DIR="$(new_work_dir)"
  local identity="$WORK_DIR/identity"
  mkdir -m 700 "$identity"
  cat > "$WORK_DIR/openssl.cnf" <<EOF
[ req ]
distinguished_name = dn
x509_extensions = codesign
prompt = no
[ dn ]
CN = $CERT_NAME
[ codesign ]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
EOF
  openssl req -new -x509 -newkey rsa:2048 -nodes -days 7300 -sha256 \
    -config "$WORK_DIR/openssl.cnf" \
    -keyout "$WORK_DIR/signing.key" -out "$identity/budingcat-signing.crt" >/dev/null 2>&1 ||
    die "openssl could not create the certificate"

  BUDINGCAT_P12_PASSWORD="$(openssl rand -base64 24)"
  export BUDINGCAT_P12_PASSWORD
  # 3DES / SHA-1 keeps the PKCS#12 file importable by the macOS security tool.
  openssl pkcs12 -export -name "$CERT_NAME" \
    -inkey "$WORK_DIR/signing.key" -in "$identity/budingcat-signing.crt" \
    -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 \
    -passout env:BUDINGCAT_P12_PASSWORD -out "$identity/budingcat-signing.p12"
  printf '%s' "$BUDINGCAT_P12_PASSWORD" > "$identity/budingcat-signing.password"
  unset BUDINGCAT_P12_PASSWORD
  fingerprint="$(openssl x509 -in "$identity/budingcat-signing.crt" -noout -fingerprint -sha1 |
    cut -d= -f2 | tr -d ':' | tr '[:upper:]' '[:lower:]')"
  [[ "$fingerprint" =~ ^[0-9a-f]{40}$ ]] || die "invalid signing certificate fingerprint"
  printf 'identifier "%s" and certificate leaf = H"%s"\n' "$APP_ID" "$fingerprint" > "$identity/requirement"
  mv "$identity" "$out"
  printf 'Created the BudingCat signing identity in %s\n' "$out"
  printf 'Public designated requirement: '
  cat "$out/requirement"
}

case "${1:-}" in
  create-cert) [[ $# -le 2 ]] || usage; create_cert "${2:-$SIGNING_DIR}" ;;
  build) [[ $# -eq 1 ]] || usage; build_app ;;
  package) [[ $# -eq 3 ]] || usage; package_app "$2" "$3" ;;
  sign) [[ $# -eq 2 ]] || usage; sign_app "$2" ;;
  requirement) [[ $# -eq 2 ]] || usage; print_requirement "$2" ;;
  verify) [[ $# -ge 2 && $# -le 3 ]] || usage; verify_app "$2" "${3:-$(expected_requirement)}" ;;
  verify-artifact) [[ $# -ge 2 && $# -le 3 ]] || usage; verify_artifact "$2" "${3:-$(expected_requirement)}" ;;
  -h | --help | help) usage 0 ;;
  *) usage ;;
esac
