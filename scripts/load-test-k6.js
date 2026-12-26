/**
 * Hamame — Progressive 1,000-User Load Test (Grafana k6)
 *
 * How to run safely from GitHub Codespaces or a staging runner:
 *   1. Install k6 (Ubuntu/Codespaces):
 *        sudo gpg -k && sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg \
 *          --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
 *        echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
 *        sudo apt-get update && sudo apt-get install -y k6
 *   2. Start small and step up progressively:
 *        k6 run -e PEAK_VUS=100 scripts/load-test-k6.js
 *        k6 run -e PEAK_VUS=500 scripts/load-test-k6.js
 *        k6 run -e PEAK_VUS=1000 scripts/load-test-k6.js
 *   3. Optional environment variables:
 *        TARGET_URL  (default: "https://hamame.app")
 *        PEAK_VUS    (default: 1000)
 *        TEST_TOKEN  (optional Bearer JWT to include GET /api/users/me in the mix)
 */

import http from "k6/http";
import { check, sleep } from "k6";
import { Trend } from "k6/metrics";

const facultiesDuration = new Trend("faculties_duration", true);
const simulationsDuration = new Trend("simulations_duration", true);
const coverageDuration = new Trend("coverage_duration", true);

const TARGET_URL = (__ENV.TARGET_URL || "https://hamame.app").replace(/\/+$/, "");
const PEAK_VUS = Number(__ENV.PEAK_VUS || 1000);
const TEST_TOKEN = __ENV.TEST_TOKEN || "";

const STAGE1_VUS = Math.min(100, PEAK_VUS);
const STAGE2_VUS = Math.min(500, PEAK_VUS);

export const options = {
  stages: [
    { duration: "1m", target: STAGE1_VUS },
    { duration: "2m", target: STAGE2_VUS },
    { duration: "2m", target: PEAK_VUS },
    { duration: "30s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<500"],
  },
};

function randomThinkTime() {
  // Realistic student think time: 3 to 8 seconds
  return 3 + Math.random() * 5;
}

export default function () {
  const baseHeaders = {
    Accept: "application/json",
    "Accept-Encoding": "gzip, deflate",
  };

  // 1. Public curriculum catalog (cached at Edge + server)
  const facRes = http.get(`${TARGET_URL}/api/faculties?selectable=true`, {
    headers: baseHeaders,
    tags: { endpoint: "faculties" },
  });
  facultiesDuration.add(facRes.timings.duration);
  check(facRes, {
    "faculties status 200": (r) => r.status === 200,
  });

  sleep(randomThinkTime());

  // 2. Scheduled simulations catalog
  const simRes = http.get(`${TARGET_URL}/api/simulations`, {
    headers: baseHeaders,
    tags: { endpoint: "simulations" },
  });
  simulationsDuration.add(simRes.timings.duration);
  check(simRes, {
    "simulations status 200": (r) => r.status === 200,
  });

  sleep(randomThinkTime());

  // 3. Heavy question-bank aggregate counts (public coverage / counts)
  const countsRes = http.get(`${TARGET_URL}/api/questions/coverage`, {
    headers: baseHeaders,
    tags: { endpoint: "questions_coverage" },
  });
  coverageDuration.add(countsRes.timings.duration);
  check(countsRes, {
    "questions coverage status 200": (r) => r.status === 200,
  });

  // 4. Optional authenticated profile check when TEST_TOKEN is provided
  if (TEST_TOKEN) {
    sleep(randomThinkTime());
    const meRes = http.get(`${TARGET_URL}/api/users/me`, {
      headers: {
        ...baseHeaders,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
      tags: { endpoint: "users_me" },
    });
    check(meRes, {
      "users/me status 200": (r) => r.status === 200,
    });
  }

  sleep(randomThinkTime());
}
