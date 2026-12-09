param(
  [ValidateRange(1, 10000)]
  [int]$Count = 20,

  [ValidateRange(0, 3600)]
  [double]$IntervalSeconds = 2
)

$ErrorActionPreference = "Stop"
$composeFile = Join-Path $PSScriptRoot "..\docker-compose.yml"

$dockerInfo = & docker info --format '{{.ServerVersion}}' 2>&1
if ($LASTEXITCODE -ne 0) {
  $details = $dockerInfo -join " "
  throw "Docker is unavailable. Start Docker Desktop and run 'docker compose up -d' before simulating traffic. Details: $details"
}

$runningServices = & docker compose -f $composeFile ps --status running --services 2>&1
if ($LASTEXITCODE -ne 0) {
  $details = $runningServices -join " "
  throw "Unable to inspect Docker Compose services. Details: $details"
}

$runningServices = @($runningServices | ForEach-Object { "$_".Trim() })
$missingServices = @("gateway", "catalog", "cart" | Where-Object { $_ -notin $runningServices })
if ($missingServices.Count -gt 0) {
  throw "Required services are not running: $($missingServices -join ', '). Start them with 'docker compose up -d'."
}

$javascript = @'
const count = Number(process.argv[1]);
const intervalSeconds = Number(process.argv[2]);
const requests = [
  ["gateway", "http://gateway:3000/api/health"],
  ["gateway", "http://gateway:3000/api/items"],
  ["catalog", "http://catalog:3001/health"],
  ["catalog", "http://catalog:3001/api/items"],
  ["cart", "http://cart:3002/health"],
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

    if (iteration < count && intervalSeconds > 0) {
      await delay(intervalSeconds * 1000);
    }
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
'@

& docker compose -f $composeFile exec -T gateway node -e $javascript "$Count" "$IntervalSeconds"
if ($LASTEXITCODE -ne 0) {
  throw "Traffic simulation failed (docker compose exit code $LASTEXITCODE)."
}
