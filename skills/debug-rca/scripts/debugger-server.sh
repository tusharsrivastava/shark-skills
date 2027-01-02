#!/bin/sh
# Runs one version of the mcp-debugger server in the current folder.
#
#   sh debugger-server.sh [--installed] <version> <argument of the server>...
#
# npx starts in the folder of this script: in a project folder, npm stops when the project needs another Node version
# (devEngines, EBADDEVENGINES). The server and the programs that it starts do not get the npm settings of that npx.
#
# --installed: runs only a server that npx has installed already; else exits 1 and installs nothing. An offline install
# leaves out the CodeLLDB package without an error, and npx then uses that incomplete folder each time.
install=-y
if [ "$1" = --installed ]; then install="--offline --no"; shift; fi
version=$1
shift
SHARK_PROJECT=$PWD
export SHARK_PROJECT
cd "$(dirname "$0")" || exit 1
exec npx $install -p "@debugmcp/mcp-debugger@$version" -c "cd \"\$SHARK_PROJECT\" && unset SHARK_PROJECT INIT_CWD npm_package_json npm_config_call npm_config_package npm_config_yes npm_config_offline npm_config_local_prefix && exec mcp-debugger $*"
