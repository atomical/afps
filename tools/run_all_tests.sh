#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLIENT_DIR="${CLIENT_DIR:-${ROOT_DIR}/client}"
SERVER_DIR="${SERVER_DIR:-${ROOT_DIR}/server}"
CONFIGURE_SERVER_BUILD_SCRIPT="${ROOT_DIR}/tools/configure_server_build.sh"
CLIENT_COVERAGE_MODE="${CLIENT_COVERAGE_MODE:-required}"

PORT_START="${UI_TEST_PORT:-5174}"
UI_TEST_PORT="$(python3 - <<PY
import socket
start = int("${PORT_START}")
for port in range(start, start + 50):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", port))
            print(port)
            raise SystemExit(0)
        except OSError:
            continue
raise SystemExit("no free port found")
PY
)"
TEST_BASE_URL="${TEST_BASE_URL:-http://127.0.0.1:${UI_TEST_PORT}/}"

DEV_PID=""
FAILED=0

cleanup() {
  if [[ -n "${DEV_PID}" ]] && kill -0 "${DEV_PID}" 2>/dev/null; then
    kill "${DEV_PID}" || true
  fi
  rm -f "${ROOT_DIR}/.ui_test_dev_server.pid"
}

trap cleanup EXIT INT TERM

run_client_unit_tests() {
  case "${CLIENT_COVERAGE_MODE}" in
    required)
      (
        cd "${CLIENT_DIR}"
        npm test
      )
      ;;
    optional)
      if ! (
        cd "${CLIENT_DIR}"
        npm test
      ); then
        echo "Client coverage gate failed; rerunning unit tests without coverage (CLIENT_COVERAGE_MODE=optional)"
        (
          cd "${CLIENT_DIR}"
          npx vitest run
        )
      fi
      ;;
    off)
      (
        cd "${CLIENT_DIR}"
        npx vitest run
      )
      ;;
    *)
      echo "Invalid CLIENT_COVERAGE_MODE='${CLIENT_COVERAGE_MODE}' (expected: required|optional|off)"
      return 1
      ;;
  esac
}

echo "==> Running server tests"
(
  cd "${SERVER_DIR}"
  "${CONFIGURE_SERVER_BUILD_SCRIPT}" "${SERVER_DIR}" "${SERVER_DIR}/build"
  cmake --build build
  ctest --test-dir build
) || FAILED=1

echo "==> Running map parity checks"
node "${ROOT_DIR}/tools/check_map_parity.mjs" || FAILED=1

echo "==> Running two players in a real match"
(
  cd "${CLIENT_DIR}"
  AFPS_SERVER_BIN="${SERVER_DIR}/build/afps_server" npm run test:match
) || FAILED=1

echo "==> Running client unit tests"
run_client_unit_tests || FAILED=1

echo "==> Starting client dev server for UI tests on port ${UI_TEST_PORT}"
(
  cd "${CLIENT_DIR}"
  VITE_SIGNALING_URL="${VITE_SIGNALING_URL:-http://localhost:7001}" \
  VITE_SIGNALING_AUTH_TOKEN="${VITE_SIGNALING_AUTH_TOKEN:-devtoken}" \
  VITE_DEBUG_AUDIO="${VITE_DEBUG_AUDIO:-true}" \
  VITE_DEBUG_HUD="${VITE_DEBUG_HUD:-true}" \
  VITE_DEBUG_MAP_STATS="${VITE_DEBUG_MAP_STATS:-true}" \
    npm run dev -- --host 127.0.0.1 --port "${UI_TEST_PORT}" --strictPort \
      >"${ROOT_DIR}/.ui_test_dev_server.log" 2>&1 &
  DEV_PID=$!
  echo "${DEV_PID}" >"${ROOT_DIR}/.ui_test_dev_server.pid"
)

DEV_PID="$(cat "${ROOT_DIR}/.ui_test_dev_server.pid")"

READY=0
for _ in $(seq 1 40); do
  if curl -fsS "${TEST_BASE_URL}" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.25
done

if [[ "${READY}" -ne 1 ]]; then
  echo "Dev server did not become ready at ${TEST_BASE_URL}"
  echo "Last 50 lines of ${ROOT_DIR}/.ui_test_dev_server.log:"
  tail -n 50 "${ROOT_DIR}/.ui_test_dev_server.log" || true
  exit 1
fi

echo "==> Running UI tests against ${TEST_BASE_URL}"
pushd "${CLIENT_DIR}" >/dev/null
PW_NO_WEB_SERVER=1 PW_BASE_URL="${TEST_BASE_URL}" npm run test:ui || FAILED=1
popd >/dev/null

echo "==> Running perf budget checks"
"${ROOT_DIR}/tools/perf_check.sh" || FAILED=1

if [[ "${FAILED}" -ne 0 ]]; then
  echo "==> Test suite completed with failures"
  exit 1
fi

echo "==> All tests completed"
