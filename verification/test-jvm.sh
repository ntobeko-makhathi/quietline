#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
signal_jar="$(realpath -- "${1:?Supply the path to libsignal-client-0.109.1.jar}")"
kotlin_jar="$(realpath -- "${2:?Supply the path to kotlin-stdlib-2.2.20.jar}")"
tmp_classes="$(mktemp -d)"
trap 'rm -rf -- "$tmp_classes"' EXIT
dependencies="$signal_jar:$kotlin_jar"
java tools/Compile.java -classpath "$dependencies" -d "$tmp_classes" \
    ../android/app/src/main/java/com/quietline/mobile/*.java test/com/quietline/mobile/*.java
for test_class in QuietlineSignalSmoke QuietlineEndpointSmoke RelayOriginSmoke QuietlinePairingSmoke; do
    java -classpath "$tmp_classes:$dependencies" "com.quietline.mobile.$test_class"
done
QUIETLINE_TEST_CLASSPATH="$tmp_classes:$dependencies" node --test node/interop.test.mjs node/device-replay.test.mjs
