#!/bin/sh
# Full-system TCG test only. This is not a production deployment or native x64 test.
set -eu
runtime=${1:?Pass the exact local amd64 runtime image tag}
work=${2:?Pass a new absolute artifact directory}
case "$work" in /*) ;; *) echo 'Use an absolute artifact directory' >&2; exit 1;; esac
[ ! -e "$work" ] || { echo 'Artifact directory must be new' >&2; exit 1; }
mkdir -p "$work/docker-config"
cp artifacts/platform/security/docker-public/config.json "$work/docker-config/config.json"
DOCKER_HOST=$(docker --context desktop-linux context inspect desktop-linux --format '{{.Endpoints.docker.Host}}')
case "$DOCKER_HOST" in unix://*) ;; *) echo 'Local Unix Docker required' >&2; exit 1;; esac
export DOCKER_HOST
DOCKER_CONFIG="$work/docker-config"
export DOCKER_CONFIG
prefix=agentlane-fullguest-$$
created=''
cleanup() { for name in $created; do docker rm -f "$name" >/dev/null 2>&1 || true; done; }
trap cleanup EXIT INT TERM
root=$(pwd)
docker image inspect "$runtime" > "$work/runtime-inspect.json"
docker build --platform linux/amd64 -t "$prefix-kernel" -f deploy/amd64-test/kernel.Dockerfile deploy/amd64-test > "$work/kernel-build.log" 2>&1
docker build --platform linux/arm64 -t "$prefix-runner" -f deploy/amd64-test/runner.Dockerfile deploy/amd64-test > "$work/runner-build.log" 2>&1
docker create --name "$prefix-root" "$runtime" >/dev/null
created="$prefix-root"
docker export "$prefix-root" > "$work/rootfs.tar"
docker create --name "$prefix-kernel-export" "$prefix-kernel" >/dev/null
created="$created $prefix-kernel-export"
docker cp "$prefix-kernel-export:/boot/vmlinuz-6.1.0-59-cloud-amd64" "$work/vmlinuz"
docker cp "$prefix-kernel-export:/boot/initrd.img-6.1.0-59-cloud-amd64" "$work/initrd"
docker cp "$prefix-kernel-export:/usr/bin/busybox" "$work/guest-busybox"
cp deploy/amd64-test/guest-init deploy/amd64-test/guest-launch.c "$work/"
docker run --rm --network none --user 0 --cap-drop ALL --security-opt no-new-privileges:true --mount "type=bind,source=$work,target=/work" "$prefix-kernel" gcc -static -O2 /work/guest-launch.c -o /work/guest-launch
docker run --rm --network none --user 0 --cap-drop ALL --security-opt no-new-privileges:true --mount "type=bind,source=$work,target=/work" "$prefix-runner" sh -ec 'mkdir /work/rootfs; tar --no-same-owner -xf /work/rootfs.tar -C /work/rootfs --exclude=dev --exclude="dev/*" --exclude=proc --exclude="proc/*" --exclude=sys --exclude="sys/*"; mkdir -p /work/rootfs/dev /work/rootfs/proc /work/rootfs/sys /work/rootfs/guest; cp /work/guest-busybox /work/rootfs/guest/busybox; cp /work/guest-init /work/guest-launch /work/rootfs/; chmod 755 /work/rootfs/guest/busybox /work/rootfs/guest-init /work/rootfs/guest-launch; truncate -s 1536M /work/guest.ext4; mke2fs -q -t ext4 -d /work/rootfs -F /work/guest.ext4'
created="$created $prefix-run"
set +e
docker run --name "$prefix-run" --network none --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true --read-only --memory 3g --cpus 2 --pids-limit 128 --tmpfs /var/tmp:rw,nosuid,nodev,size=128m,uid=1000,gid=1000 --tmpfs /tmp:rw,nosuid,nodev,size=64m,uid=1000,gid=1000 --mount "type=bind,source=$work,target=/work,readonly" "$prefix-runner" timeout 900 qemu-system-x86_64 -accel tcg,thread=single,tb-size=64 -machine q35 -cpu Nehalem -smp 1 -m 1536 -nic none -display none -serial stdio -no-reboot -sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny -kernel /work/vmlinuz -initrd /work/initrd -append 'console=ttyS0 root=/dev/vda rw init=/guest-init panic=5' -drive file=/work/guest.ext4,if=virtio,format=raw,snapshot=on > "$work/guest.log" 2>&1
status=$?
set -e
docker inspect "$prefix-run" > "$work/guest-inspect.json"
[ "$status" -eq 0 ]
grep -q 'GUEST_SANDBOX_EXIT=0' "$work/guest.log"
grep -q 'GUEST_COLLECTION_EXIT=0' "$work/guest.log"
grep -q 'sandbox_fixture_passed' "$work/guest.log"
grep -q 'synthetic_collection_passed' "$work/guest.log"
echo 'Full-system guest sandbox and synthetic collection passed'
