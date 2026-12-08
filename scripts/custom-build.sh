#!/bin/zsh
# Fork build: removes old artifacts before and build caches after. Usage: scripts/custom-build.sh
set -eu
cd "$(dirname "$0")/.."
export PATH=$HOME/Library/pnpm/.tools/pnpm/12.14.0/node_modules/.bin:$HOME/.cargo/bin:$PWD/node_modules/.bin:$PATH
rm -rf release/* /tmp/t3-dmg.log
T3CODE_CLERK_PUBLISHABLE_KEY=pk_live_Y2xlcmsudDMuY29kZXMk \
T3CODE_CLERK_JWT_TEMPLATE=t3-relay \
T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=hzxSgY2cH10sDU2r \
T3CODE_RELAY_URL=https://relay.t3.codes \
  vp run dist:desktop:dmg:arm64 > /tmp/t3-dmg.log 2>&1
rm -rf apps/server/dist apps/web/dist apps/desktop/dist-electron \
  ~/Library/Caches/electron ~/Library/Caches/electron-builder
ls -lh release/*.zip
