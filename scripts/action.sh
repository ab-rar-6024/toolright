#!/usr/bin/env bash
# The GitHub Action's logic. Reads TR_* variables set by action.yml; test/action.test.ts runs it locally.
# Exit: 0 ok, 1 failed or untrustworthy, 2 tool selection regressed.
set -uo pipefail

out="${RUNNER_TEMP:?}/toolright"
mkdir -p "$out"
rm -f "$out/report.md"
die() { echo "::error::$1"; exit 1; }

if [ -n "${TOOLRIGHT_CLI:-}" ]; then
  cli="$TOOLRIGHT_CLI"
else
  # A private folder, not npx: npx misbehaves inside a checkout whose own package is called toolright.
  npm install --prefix "$out/engine" --ignore-scripts --no-audit --no-fund --loglevel=error "toolright@${TR_VERSION:?}" || die "Could not install toolright@$TR_VERSION"
  cli="$out/engine/node_modules/toolright/dist/cli.js"
fi
toolright() { node "$cli" "$@"; }
summary() { if [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -f "$out/report.md" ]; then cat "$out/report.md" >>"$GITHUB_STEP_SUMMARY"; fi; }

case "${TR_MODE:-lint}" in
lint)
  if [ -n "${TR_TOOLS:-}" ]; then
    src=(--tools "$TR_TOOLS")
  elif [ -n "${TR_SERVER:-}" ]; then
    read -ra words <<<"$TR_SERVER"
    src=(-- "${words[@]}")
  else
    die "Set the tools or server input."
  fi
  # Options go before the source: everything after -- belongs to the server command.
  toolright lint --markdown --fail-on "${TR_FAIL_ON:-error}" "${src[@]}" >"$out/report.md"
  code=$?
  cat "$out/report.md"
  summary
  exit $code
  ;;
eval)
  [ -n "${TR_TOOLS:-}" ] || die "eval mode needs the tools input (a snapshot file)."
  [ -n "${TR_PROMPTS:-}" ] || die "eval mode needs the prompts input."
  base="${TR_BASELINE:-}"
  if [ -z "$base" ] && [ -n "${TR_BASE_SHA:-}" ]; then
    git cat-file -e "$TR_BASE_SHA^{commit}" 2>/dev/null || git fetch --quiet --depth=1 origin "$TR_BASE_SHA" || die "Could not fetch the base commit."
    # ./ makes git resolve the path from the current folder, as the tools input is.
    if git show "$TR_BASE_SHA:./${TR_TOOLS#./}" >"$out/base-tools.json" 2>/dev/null; then base="$out/base-tools.json"; fi
  fi
  score() { toolright eval --tools "$1" --prompts "$TR_PROMPTS" -m "${TR_MODEL:?}" --repeats "${TR_REPEATS:-1}" --yes -o "$2" "${@:3}"; }
  score "$TR_TOOLS" "$out/current" || exit 1
  if [ -z "$base" ]; then
    echo "No baseline tools found, so there is nothing to compare with yet."
    cp "$out/current/eval.md" "$out/report.md"
    summary
    exit 0
  fi
  # The base branch may lack tools this pull request adds; their prompts can't be compared.
  score "$base" "$out/baseline" --skip-unknown-tools || exit 1
  toolright compare "$out/baseline/eval.json" "$out/current/eval.json" --max-drop "${TR_MAX_DROP:-0.05}" -o "$out/report.md"
  code=$?
  summary
  exit $code
  ;;
*) die "mode must be lint or eval (got \"$TR_MODE\")." ;;
esac
