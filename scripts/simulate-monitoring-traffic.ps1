param(
  [ValidateRange(1, 10000)]
  [int]$Count = 20,

  [ValidateRange(0, 3600)]
  [double]$IntervalSeconds = 2
)

$ErrorActionPreference = "Stop"
$composeFile = Join-Path $PSScriptRoot "..\docker-compose.yml"
$envFile = Join-Path $PSScriptRoot "..\.env"

$dockerInfo = & docker info --format '{{.ServerVersion}}' 2>&1
if ($LASTEXITCODE -ne 0) {
  $details = $dockerInfo -join " "
  throw "Docker is unavailable. Start Docker Desktop and run 'docker compose --env-file .env up -d' before simulating traffic. Details: $details"
}

$runningServices = & docker compose --env-file $envFile -f $composeFile ps --status running --services 2>&1
if ($LASTEXITCODE -ne 0) {
  $details = $runningServices -join " "
  throw "Unable to inspect Docker Compose services. Details: $details"
}

$runningServices = @($runningServices | ForEach-Object { "$_".Trim() })
$requiredServices = @("gateway", "catalog", "kafka", "price-event-worker")
$missingServices = @($requiredServices | Where-Object { $_ -notin $runningServices })
if ($missingServices.Count -gt 0) {
  throw "Required services are not running: $($missingServices -join ', '). Start them with 'docker compose --env-file .env up -d'."
}

$javascript = @'
const count = Number(process.argv[1]);
const intervalSeconds = Number(process.argv[2]);
const requests = [
  ["gateway", "http://gateway:3000/api/health"],
  ["gateway", "http://gateway:3000/api/items"],
  ["catalog", "http://catalog:3001/health"],
  ["catalog", "http://catalog:3001/api/items"],
  ["price-event-worker", "http://price-event-worker:3003/health"],
];

const delay = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

(async () => {
  for (let iteration = 1; iteration <= count; iteration += 1) {
    for (const [service, url] of requests) {
      const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
      await response.arrayBuffer();
      console.log(
        `[${iteration}/${count}] ${service} ${url} -> ${response.status}`,
      );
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
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
'@

& docker compose --env-file $envFile -f $composeFile exec -T gateway node -e $javascript "$Count" "$IntervalSeconds"
if ($LASTEXITCODE -ne 0) {
  throw "Traffic simulation failed (docker compose exit code $LASTEXITCODE)."
}
