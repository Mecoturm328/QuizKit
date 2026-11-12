#!/usr/bin/env sh
# Amazon Linux 2023, Linux x86_64, existing Docker Engine (including Engine 25).
# Pinned official binaries; manual plugin installs require manual updates.
set -eu
[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] || { printf '%s\n' '此脚本用于 Linux x86_64。' >&2; exit 1; }
docker version >/dev/null
if [ -f /etc/yum.repos.d/docker-ce.repo ]; then
 sudo dnf config-manager --set-disabled docker-ce-stable
fi
quizkit_plugin_tmp=$(mktemp -d)
trap 'rm -rf "$quizkit_plugin_tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
sudo mkdir -p /usr/local/lib/docker/cli-plugins
if ! docker compose version >/dev/null 2>&1; then
 curl -fL --retry 3 https://github.com/docker/compose/releases/download/v2.40.3/docker-compose-linux-x86_64 -o "$quizkit_plugin_tmp/docker-compose"
 printf '%s  %s\n' dba9d98e1ba5bfe11d88c99b9bd32fc4a0624a30fafe68eea34d61a3e42fd372 "$quizkit_plugin_tmp/docker-compose" | sha256sum -c -
 sudo install -m 0755 "$quizkit_plugin_tmp/docker-compose" /usr/local/lib/docker/cli-plugins/docker-compose
fi
# Compose's Bake integration needs Buildx >= 0.17. Preserve a newer working plugin.
quizkit_buildx_version=$(docker buildx version 2>/dev/null | awk 'NR==1{v=$2;sub(/^v/,"",v);print v}')
if [ -z "$quizkit_buildx_version" ] || [ "$(printf '%s\n' 0.17.0 "$quizkit_buildx_version" | sort -V | head -n 1)" != 0.17.0 ]; then
 curl -fL --retry 3 https://github.com/docker/buildx/releases/download/v0.29.1/buildx-v0.29.1.linux-amd64 -o "$quizkit_plugin_tmp/docker-buildx"
 printf '%s  %s\n' 7d2d7d6d4680aa349614965aaa33ccec43f1a9a21e908a5ce4cb6adfa5ad5141 "$quizkit_plugin_tmp/docker-buildx" | sha256sum -c -
 sudo install -m 0755 "$quizkit_plugin_tmp/docker-buildx" /usr/local/lib/docker/cli-plugins/docker-buildx
fi
docker compose version
docker buildx version
printf '%s\n' '插件已就绪，可以在 QuizKit 目录重新执行 --prepare。'
