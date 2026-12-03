#!/usr/bin/env bash
# Setup script for Claude Code on the web (cloud environment, Ubuntu 24.04, runs as root).
# Paste this file's contents into the environment's "Setup script" box at claude.ai/code,
# or point the box at it: bash scripts/cloud-setup.sh
#
# What it does: installs Node 24 (the project's .nvmrc), pnpm at the version pinned in
# package.json, then the repo's dependencies (which include the Supabase CLI, a devDependency).
# It never reads or writes .env files and needs no keys.
#
# Network: works on "Limited" access with "Allow package managers" ticked, because Node 24
# comes from the npm registry. If that step fails, add nodejs.org to Allowed domains.
set -euo pipefail

cd "${CLAUDE_PROJECT_DIR:-$(pwd)}"

want_node="$(cat .nvmrc 2>/dev/null || echo 24)"

if ! node -v 2>/dev/null | grep -q "^v${want_node}\."; then
  echo "Installing Node ${want_node} from the npm registry"
  if ! npm install -g "node@${want_node}"; then
    echo "npm route failed; trying the official tarball from nodejs.org"
    arch="$(uname -m)"; case "$arch" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; esac
    ver="$(curl -fsSL "https://nodejs.org/dist/latest-v${want_node}.x/SHASUMS256.txt" \
      | grep -o "node-v${want_node}\.[0-9.]*-linux-${arch}\.tar\.xz" | head -1)"
    curl -fsSL "https://nodejs.org/dist/latest-v${want_node}.x/${ver}" -o /tmp/node.tar.xz
    tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
  fi
  hash -r
fi
echo "Node $(node -v)"

# pnpm at the exact version in package.json "packageManager".
pnpm_ver="$(node -p "require('./package.json').packageManager.split('@')[1]")"
corepack enable
corepack prepare "pnpm@${pnpm_ver}" --activate
echo "pnpm $(pnpm -v)"

# Dependencies, including the Supabase CLI (devDependency "supabase").
pnpm install --frozen-lockfile
pnpm exec supabase --version

# The local Supabase stack needs Docker and is started per session, not here:
#   pnpm exec supabase start -x studio,imgproxy,edge-runtime,logflare,vector,supavisor,realtime
# CI runs the full rls and e2e suites on every PR, so a session can rely on CI if Docker is slow.
echo "Cloud setup done"
