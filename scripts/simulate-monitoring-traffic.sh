#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  printf 'Usage: %s [count] [interval-seconds]\n' "${0##*/}" >&2
}

count="${1:-20}"
interval_seconds="${2:-2}"

if [[ $# -gt 2 || ! "$count" =~ ^[0-9]+$ || ${#count} -gt 5 ]]; then
  usage
  exit 2
fi

count=$((10#$count))
if ((count < 1 || count > 10000)); then
  printf 'Count must be between 1 and 10000.\n' >&2
  exit 2
fi

if [[ ! "$interval_seconds" =~ ^([0-9]+([.][0-9]*)?|[.][0-9]+)$ ]] ||
  ! awk -v interval="$interval_seconds" 'BEGIN { exit !(interval >= 0 && interval <= 3600) }'; then
  printf 'Interval seconds must be between 0 and 3600.\n' >&2
  exit 2
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
compose_file="$script_dir/../docker-compose.yml"
env_file="$script_dir/../.env"

if ! command -v docker >/dev/null 2>&1; then
  printf 'Docker is unavailable. Start Docker and the Compose stack before simulating traffic.\n' >&2
  exit 1
fi

if [[ ! -f "$env_file" ]]; then
  printf 'Missing .env file. Copy .env.example to .env and configure it first.\n' >&2
  exit 1
fi

if ! docker info --format '{{.ServerVersion}}' >/dev/null 2>&1; then
  printf 'Docker is unavailable. Start Docker before simulating traffic.\n' >&2
  exit 1
fi

compose=(docker compose --env-file "$env_file" -f "$compose_file")
if ! running_services="$("${compose[@]}" ps --status running --services 2>&1)"; then
  printf 'Unable to inspect Docker Compose services:\n%s\n' "$running_services" >&2
  exit 1
fi

required_services=(gateway catalog kafka price-event-worker)
missing_services=()
for service in "${required_services[@]}"; do
  if ! grep -Fxq -- "$service" <<<"$running_services"; then
    missing_services+=("$service")
  fi
done

if ((${#missing_services[@]} > 0)); then
  printf 'Required services are not running: %s\n' "${missing_services[*]}" >&2
  printf 'Start the full stack with: docker compose --env-file .env up -d\n' >&2
  exit 1
fi

if ! "${compose[@]}" exec -T gateway node - "$count" "$interval_seconds" <<'NODE'
const count = Number(process.argv[2]);
const intervalSeconds = Number(process.argv[3]);
const requests = [
  ["gateway", "http://gateway:3000/api/health"],
  ["gateway", "http://gateway:3000/api/items"],
  ["catalog", "http://catalog:3001/health"],
  ["catalog", "http://catalog:3001/api/items"],
  ["price-event-worker", "http://price-event-worker:3003/health"],
];

const delay = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

async function main() {
  for (let iteration = 1; iteration <= count; iteration += 1) {
    for (const [service, url] of requests) {
      const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
      await response.arrayBuffer();
      console.log(`[${iteration}/${count}] ${service} ${url} -> ${response.status}`);
      if (!response.ok) {
        throw new Error(`${service} request failed with HTTP ${response.status}`);
      }
    }

    const itemUrl = "http://catalog:3001/api/items/1";
    const itemResponse = await fetch(itemUrl, {
      signal: AbortSignal.timeout(10000),
    });
    if (!itemResponse.ok) {
      throw new Error(`Catalog item lookup failed with HTTP ${itemResponse.status}`);
    }

    const item = await itemResponse.json();
    const firstPrice = Number(item.price) <= 80 ? 140 : 80;
    for (const newPrice of [firstPrice, firstPrice === 80 ? 140 : 80]) {
      const updateResponse = await fetch(itemUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...item, price: newPrice }),
        signal: AbortSignal.timeout(10000),
      });
      await updateResponse.arrayBuffer();
      console.log(
        `[${iteration}/${count}] catalog item ${item.id} price -> ${newPrice} (${updateResponse.status})`,
      );
      if (!updateResponse.ok) {
        throw new Error(`Item update failed with HTTP ${updateResponse.status}`);
      }
    }

    if (iteration < count && intervalSeconds > 0) {
      await delay(intervalSeconds * 1000);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
NODE
then
  printf 'Traffic simulation failed.\n' >&2
  exit 1
fi
