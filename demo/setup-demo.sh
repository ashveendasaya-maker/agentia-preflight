#!/bin/sh
# Creates the demo story repository: a baseline on main (what is already in the target org) and the
# feature/US-247 branch with the story's change, plus the preflight skill for Claude Code.
#   ./setup-demo.sh ../../preflight-demo-repo
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
TARGET="${1:-$HERE/../../preflight-demo-repo}"
if [ -d "$TARGET" ] && [ -n "$(ls -A "$TARGET")" ]; then echo "$TARGET is not empty" >&2; exit 1; fi
mkdir -p "$TARGET"
cp -R "$HERE/org/." "$TARGET/"
printf '.sf/\n.sfdx/\n.preflight/\nnode_modules/\n' > "$TARGET/.gitignore"
git -C "$TARGET" init -q -b main
git -C "$TARGET" add -A
git -C "$TARGET" commit -q -m 'Baseline: fields already in the target org'
git -C "$TARGET" checkout -q -b feature/US-247
cp -R "$HERE/story/." "$TARGET/"
mkdir -p "$TARGET/.claude/skills/preflight"
cp "$HERE/../skills/preflight/SKILL.md" "$TARGET/.claude/skills/preflight/"
git -C "$TARGET" add -A
git -C "$TARGET" commit -q -m 'US-247 renewal reminders for key accounts'
echo "Demo repo ready at $TARGET (branch feature/US-247)."
echo "Try: cd $TARGET && agentia preflight run --target-org <seeded-org> --base main"
