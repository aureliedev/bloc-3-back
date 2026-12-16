# Collector.shop - Backend

Backend Node.js compose d'une passerelle API, d'un service catalogue et d'un service panier. Le front React est dans `bloc-3-front`.

## Sommaire

- [Architecture](#architecture)
- [Demarrage](#demarrage)
- [Keycloak (authentification)](#keycloak-authentification)
- [Routes API](#routes-api-via-la-passerelle)
- [Metriques Prometheus](#metriques-prometheus)
- [Swagger / OpenAPI](#swagger--openapi)
- [Tests](#tests)
- [Analyse locale SonarQube](#analyse-locale-sonarqube)
- [CI](#ci)

## Architecture

- `api-gateway.js` expose `http://localhost:3000`, gere CORS et valide les jetons Keycloak pour le panier.
- `catalog-service.js` fournit la liste et le detail des items. Ses donnees sont dans sa propre base PostgreSQL.
- Une modification de prix (reservee au role Keycloak `admin`) publie un evenement Kafka `collector.item-price-changed`. Le worker consomme cet evenement pour demander une notification aux acheteurs interesses et signaler les hausses d'au moins 25 % au controle antifraude.
- `cart-service.js` gere les paniers par identifiant Keycloak (`sub`). Il utilise une base PostgreSQL distincte et conserve un instantane des items.
- Keycloak est le seul service d'identite. Il n'y a pas de table utilisateur ni de route locale d'inscription.

Les services catalogue et panier ne sont pas exposes directement sur la machine hote. Le navigateur appelle la passerelle, qui route les requetes vers le service concerne.
Le service catalogue conserve `/health` pour verifier que le processus repond et expose `/ready` pour verifier l'acces a PostgreSQL; la sonde Kubernetes de disponibilite utilise cette derniere route.

## Demarrage

Copier `.env.example` vers `.env`, puis lancer les services et leurs bases isolees. Le fichier `.env` est obligatoire : Compose echoue si le fichier ou une variable requise manque.

```bash
cp .env.example .env
docker compose --env-file .env up --build -d
```

### Variables d'environnement

| Variable | Usage |
| -------- | ----- |
| `CORS_ORIGIN` | Origines autorisees par la passerelle |
| `CATALOG_DB_PASSWORD` | Mot de passe PostgreSQL du catalogue |
| `CART_DB_PASSWORD` | Mot de passe PostgreSQL du panier |
| `KEYCLOAK_DB_PASSWORD` | Mot de passe PostgreSQL de Keycloak |
| `KEYCLOAK_ADMIN` / `KEYCLOAK_ADMIN_PASSWORD` | Compte administrateur Keycloak |
| `KEYCLOAK_USER_PASSWORD` | Mot de passe du compte de demonstration `user` |
| `KEYCLOAK_ADMIN_ACCOUNT_PASSWORD` | Mot de passe du compte de demonstration `admin` |
| `GF_SECURITY_ADMIN_USER` / `GF_SECURITY_ADMIN_PASSWORD` | Compte administrateur Grafana |
| `PROMETHEUS_RETENTION` | Duree de retention des donnees Prometheus |

Les valeurs de `.env.example` sont reserves au developpement. Remplacez tous les mots de passe avant tout deploiement.

Le front utilise `VITE_API_URL=http://localhost:3000` et Keycloak `http://localhost:8180`. Le catalogue, le panier et Keycloak ont chacun leur base PostgreSQL et leur volume, disponibles localement sur les ports `5433`, `5434` et `5435`. Kafka fonctionne en mode KRaft sur un seul broker de developpement (`localhost:9092`); Compose cree le topic `collector.item-price-changed` avant de demarrer le catalogue et le worker, qui communiquent avec le broker via le reseau Docker. Les schemas applicatifs (`database/catalog.sql`, `database/cart.sql`) restent propres a chaque service.

Commandes Compose utiles :

```bash
docker compose --env-file .env ps
docker compose --env-file .env logs -f gateway catalog cart price-event-worker
docker compose --env-file .env restart prometheus grafana loki promtail
docker compose --env-file .env down
docker compose --env-file .env down --volumes
```

`docker compose down --volumes` supprime egalement toutes les donnees applicatives, Kafka, Prometheus, Grafana, Loki et les bases PostgreSQL. Utiliser cette commande uniquement pour repartir d'une installation vierge.

Pour lancer un processus Node individuellement hors Docker, utiliser `npm run start:gateway`, `npm run start:catalog` ou `npm run start:cart` et renseigner les variables de connexion correspondantes.

## Keycloak (authentification)

Keycloak gere la connexion et l'inscription ; le backend ne stocke pas de comptes. La passerelle verifie la signature du jeton, son emetteur, son audience et son expiration avant de transmettre l'identifiant `sub` au service panier.

- Console d'administration : http://localhost:8180 ; identifiants configures par `KEYCLOAK_ADMIN` et `KEYCLOAK_ADMIN_PASSWORD` dans `.env`
- Realm `collector-shop`, client `collector-front`, audience API `collector-api`, role `membre`
- Les mots de passe des comptes de demonstration `user` et `admin` sont configures par `KEYCLOAK_USER_PASSWORD` et `KEYCLOAK_ADMIN_ACCOUNT_PASSWORD` dans `.env` (valeurs de demonstration dans `.env.example`).
- Comptes : console > realm `collector-shop` > Users
- Pour tester la modification de prix, attribuez le role realm `admin` a un utilisateur : console > Users > utilisateur > Role mapping > Assign role. Si le realm existait avant l'ajout du role, creez d'abord le role realm `admin` dans Realm roles. Dans Swagger, appelez `PUT /api/items/{id}/price?price=175`. Le worker Kafka affiche une demande de notification ; une hausse d'au moins 25 % (ou le passage de zero a un prix positif) genere aussi un evenement de revue antifraude dans ses logs.

Le realm est importe depuis `keycloak/collector-shop-realm.json` au premier demarrage seulement. Les comptes de demonstration disposent d'un prenom et d'un nom dans les nouveaux imports. Pour un realm deja existant, renseignez ces champs dans la console Keycloak pour chaque compte si necessaire : modifier le fichier ne met pas a jour les comptes existants.

Pour reimporter integralement le realm, il faut repartir de zero, **ce qui supprime tous les comptes** :

```bash
docker compose --env-file .env stop keycloak keycloak-db
docker volume rm bloc-3-back_keycloak_db
docker compose --env-file .env up -d keycloak
```

Cette configuration (`start-dev`, HTTP, mots de passe de demonstration) est reservee au developpement.

## Routes API (via la passerelle)

| Methode | Route | Description |
| ------- | ----- | ----------- |
| GET | `/api/health` | Etat de la passerelle |
| GET | `/api/items` | Liste publique des items |
| GET | `/api/items/:id` | Detail public d'un item |
| GET | `/api/cart` | Lignes du panier (jeton Keycloak requis) |
| POST | `/api/cart` | Ajoute `{ "itemId": 1 }` (jeton requis) |
| DELETE | `/api/cart/:lineId` | Supprime une ligne du panier (jeton requis) |
| DELETE | `/api/cart` | Vide le panier (jeton requis) |
| PUT | `/api/items/:id/price?price=<nombre>` | Modifie le prix d'un item (role `admin` requis) |

## Metriques Prometheus

La stack integre Prometheus, Grafana, Loki et Promtail dans `docker-compose.yml`.

- **Prometheus** collecte les metriques toutes les 15 secondes.
- **Grafana** affiche les metriques Prometheus et les logs Loki dans un dashboard provisionne.
- **Loki** conserve les logs collectes.
- **Promtail** decouvre les conteneurs Docker, ajoute les labels `container`, `service` et `project`, puis envoie leurs sorties stdout/stderr a Loki.

### Interfaces locales

| Service | URL locale | Configuration |
| ------- | ---------- | ------------- |
| Prometheus | http://localhost:9090 | Regles de scraping dans `monitoring/prometheus.yml` |
| Grafana | http://localhost:3100 | Identifiants `GF_SECURITY_ADMIN_USER` / `GF_SECURITY_ADMIN_PASSWORD` |
| Loki | http://localhost:3101 | Stocke les logs envoyes par Promtail |

Les trois ports sont lies a `127.0.0.1`. Ils ne sont pas directement accessibles depuis toute autre interface reseau. Grafana, Prometheus, Loki et Promtail communiquent sur le reseau Docker Compose.

### Sources scrapees

Prometheus utilise `/metrics` sur chaque endpoint suivant :

| Job | Cible Compose | Contenu |
| --- | ------------- | ------- |
| `gateway` | `gateway:3000/metrics` | Metriques HTTP et metriques par defaut du processus Node.js |
| `catalog` | `catalog:3001/metrics` | Metriques HTTP et metriques par defaut du processus Node.js |
| `cart` | `cart:3002/metrics` | Metriques HTTP et metriques par defaut du processus Node.js |
| `prometheus` | `prometheus:9090` | Sante et metriques internes de Prometheus |

La passerelle, le catalogue et le panier enregistrent notamment :

- `http_requests_total{service,method,status}` : nombre de requetes completees ;
- `http_request_duration_seconds` : histogramme de duree des requetes ;
- `process_resident_memory_bytes` : memoire residente du processus ;
- les metriques par defaut de `prom-client`, notamment CPU, uptime et event loop.

La route `/metrics` est exclue du compteur HTTP. La route n'est pas authentifiee, mais elle reste accessible uniquement depuis le reseau Docker ou via les ports locaux reserves aux outils de supervision. Le worker conserve un endpoint interne `/health` pour les sondes Kubernetes et n'expose pas de metriques Prometheus.

Le worker Kafka signale dans ses logs les augmentations de prix d'au moins 25 % pour revue antifraude. Le passage d'un prix nul vers un prix positif est egalement signale.

### Dashboard Grafana provisionne

Le dashboard **Collector.shop - API overview** est charge automatiquement depuis `monitoring/grafana/dashboards/api-overview.json`. Il contient :

- requetes HTTP par seconde, regroupees par service ;
- latence HTTP p95 par service ;
- nombre d'erreurs HTTP 5xx par seconde ;
- memoire residente des processus ;
- repartition des requetes par code HTTP ;

La periode affichée par defaut est la derniere heure et l'actualisation est de 30 secondes. Les sources Prometheus (`uid: prometheus`) et Loki (`uid: loki`) sont provisionnees automatiquement depuis `monitoring/grafana/provisioning/datasources/datasources.yml`.

Pour consulter les logs, ouvrir Grafana puis **Explore**, selectionner Loki et utiliser par exemple :

```logql
{service="gateway"}
{service="catalog"}
{service="cart"}
{service="price-event-worker"}
{project="bloc-3-back"}
{service="price-event-worker"} |= "Flag item"
```

Les labels sont derives des metadonnees Docker Compose. Promtail monte `/var/run/docker.sock` pour la decouverte des conteneurs; ce socket donne un acces privilegie au daemon Docker et doit etre reserve a un environnement de confiance.

### Generer du trafic de monitoring

Demarrer les services requis, puis lancer le script adapte depuis le dossier `bloc-3-back` :

```bash
docker compose --env-file .env up -d
```

Sous PowerShell :

```powershell
.\scripts\simulate-monitoring-traffic.ps1
.\scripts\simulate-monitoring-traffic.ps1 -Count 100 -IntervalSeconds 1
```

Sous Bash :

```bash
./scripts/simulate-monitoring-traffic.sh
./scripts/simulate-monitoring-traffic.sh 100 1
```

Les arguments sont le nombre de cycles et l'intervalle en secondes. Les valeurs par defaut sont 20 cycles et 2 secondes. Chaque cycle appelle la passerelle, le catalogue, le panier et le worker, puis met deux fois a jour le prix de l'item 1 afin de produire des evenements Kafka. Les scripts verifient que Docker et les services requis sont disponibles avant d'executer les requetes.

### Constantes utiles

```promql
sum by (service) (rate(http_requests_total[1m]))
histogram_quantile(0.95, sum by (le, service) (rate(http_request_duration_seconds_bucket[5m])))
sum by (service) (rate(http_requests_total{status=~"5.."}[5m]))
process_resident_memory_bytes / 1024 / 1024
```

Dans Prometheus, l'interface **Status > Targets** permet de verifier que les quatre jobs sont `UP`. Le volume Docker `prometheus_data` conserve les donnees selon la duree `${PROMETHEUS_RETENTION}` (`15d` dans `.env.example`) et les volumes `grafana_data` / `loki_data` conservent respectivement les donnees Grafana et Loki.

## Swagger / OpenAPI

- Interface Swagger UI : http://localhost:3000/api/docs
- Specification OpenAPI : http://localhost:3000/api/openapi.json

Les operations du panier necessitent un jeton d'acces Keycloak. Dans Swagger UI, cliquer sur **Authorize** et fournir le jeton.

## Tests

Verification syntaxique et tests unitaires :

```bash
npm run check
npm test
```

### Tester les operations CRUD de l'API

Le script `scripts/test-api-crud.js` verifie les lectures catalogue, la mise a jour de prix protegee par le role `admin`, ainsi que la creation, lecture et suppression des lignes de panier via la passerelle. Les jetons Keycloak sont facultatifs : sans `CRUD_USER_TOKEN`, les tests CRUD du panier et le test du refus pour un non-admin sont signales comme ignores; sans `CRUD_ADMIN_TOKEN`, le test de modification de prix est ignore. Les tests publics et la verification de refus d'acces au panier sans jeton continuent de s'executer. Le script ne journalise pas ces jetons.

Quand Keycloak est demarre, `npm run tokens:test` obtient les jetons des comptes de demonstration `user` et `admin` via le flux authorization code avec PKCE du client `collector-front`. Le script lit leurs mots de passe dans `.env` (`KEYCLOAK_USER_PASSWORD` et `KEYCLOAK_ADMIN_ACCOUNT_PASSWORD`) ou dans l'environnement ; il n'active pas le flux mot de passe. Il affiche les deux jetons : ne partagez pas sa sortie. Keycloak est contacte sur `http://localhost:8180` par defaut ; `KEYCLOAK_URL` permet de choisir une autre origine HTTPS ou une origine HTTP locale. Le script utilise le formulaire de connexion Keycloak standard et ne gere pas les etapes supplementaires comme le MFA.

Utilisez un compte membre de test dont le panier est vide : le script refuse de continuer si le panier contient deja des lignes, puis le vide pour tester la suppression de tout le panier. Il modifie temporairement le prix du premier article puis le restaure; ces deux modifications peuvent publier des evenements Kafka.

Sous PowerShell :

```powershell
$secureUserToken = Read-Host "Jeton d'acces membre" -AsSecureString
$env:CRUD_USER_TOKEN = [System.Net.NetworkCredential]::new("", $secureUserToken).Password
$secureAdminToken = Read-Host "Jeton d'acces administrateur" -AsSecureString
$env:CRUD_ADMIN_TOKEN = [System.Net.NetworkCredential]::new("", $secureAdminToken).Password
npm run test:api
Remove-Item Env:CRUD_USER_TOKEN, Env:CRUD_ADMIN_TOKEN
```

Le service catalogue ne propose pas de routes de creation ou de suppression d'articles, et le panier ne propose pas de mise a jour d'une ligne. Le script teste les operations correspondantes effectivement exposees par l'API. Il peut cibler une autre passerelle avec `API_BASE_URL`.

### Tests d'integration

Les tests unitaires `npm test` utilisent des doubles pour les bases de donnees. Les tests d'integration utilisent deux bases PostgreSQL dediees et ne touchent pas aux bases de developpement de la stack principale.

Demarrer les bases dediees avec Docker Compose, puis lancer la suite :

```bash
docker compose -f docker-compose.integration.yml up -d --wait
npm run test:integration
docker compose -f docker-compose.integration.yml down
```

Les tests utilisent les ports `15433` et `15434`, et exigent les bases `collector_catalog_test` et `collector_cart_test`. Ils reutilisent les schemas et les donnees de depart de `database/`; ils suppriment les lignes creees pour les comptes de test pendant le nettoyage. Ne configurez pas ces tests pour pointer vers des bases de donnees contenant des donnees reelles. GitHub Actions execute la suite avec des conteneurs PostgreSQL ephemeres.

## Analyse locale SonarQube

### Option 1 : lancer SonarQube avec Docker

Si vous n'avez pas deja d'instance SonarQube locale, vous pouvez en lancer une avec Docker Compose :

```bash
docker compose -f docker-compose.sonarqube.yml up -d
```

Ouvrez `http://localhost:9000`, connectez-vous, changez le mot de passe initial, puis creez un token utilisateur. Cette option lance le serveur SonarQube dans Docker.

### Option 2 : lancer le scanner dans Docker

Cette option analyse le projet avec un scanner Docker et se connecte a une instance SonarQube disponible sur le port `9000` de votre machine (qu'elle soit installee directement sur Windows ou lancee avec Docker). Depuis le dossier du backend :

Vous n'avez pas besoin d'installer SonarScanner CLI pour cette option : seul le scanner est execute dans Docker, votre instance SonarQube peut rester installee directement sur Windows.

```bash
read -s -p "Token SonarQube local: " SONAR_TOKEN; echo
export SONAR_TOKEN
docker run --rm -e SONAR_HOST_URL=http://host.docker.internal:9000 -e SONAR_TOKEN -v "$PWD:/usr/src" -w /usr/src sonarsource/sonar-scanner-cli:latest
unset SONAR_TOKEN
```

Sous PowerShell :

```powershell
$secureToken = Read-Host "Token SonarQube local" -AsSecureString
$env:SONAR_TOKEN = [System.Net.NetworkCredential]::new("", $secureToken).Password
docker run --rm -e SONAR_HOST_URL=http://host.docker.internal:9000 -e SONAR_TOKEN -v "${PWD}:/usr/src" -w /usr/src sonarsource/sonar-scanner-cli:latest
Remove-Item Env:SONAR_TOKEN
```

### Option 3 : lancer le scanner directement sous Windows

Cette option necessite d'installer SonarScanner CLI pour Windows. Si vous ne l'avez pas, utilisez l'option 2. Avec le scanner installe et votre instance SonarQube locale demarree sur `http://localhost:9000`, saisissez le token a l'invite puis lancez l'analyse sans Docker :

```powershell
$secureToken = Read-Host "Token SonarQube local" -AsSecureString
$env:SONAR_TOKEN = [System.Net.NetworkCredential]::new("", $secureToken).Password
$env:SONAR_HOST_URL = "http://localhost:9000"
sonar-scanner
Remove-Item Env:SONAR_TOKEN, Env:SONAR_HOST_URL
```

## CI

- `.github/workflows/ci.yml` : installation reproductible, verification syntaxique, tests unitaires et d'integration, puis deploiement complet dans un Minikube ephemere et verification des routes API a chaque push et pull request. Le deploiement CI utilise des identifiants factices propres au job ; il ne publie pas l'image dans un registre.
- Pour l'analyse SonarQube Cloud dans GitHub Actions, configurez la variable de depot `SONAR_ORGANIZATION` (cle de l'organisation, pas son nom affiche; utilisez la cle/slug figurant dans l'URL de l'organisation) et le secret `SONAR_TOKEN` (token SonarQube Cloud). La cle d'organisation ne doit pas contenir d'espaces. Le projet doit exister sur SonarQube Cloud avec la cle `aureliedev_bloc-3-back` definie dans `sonar-project.properties`. Le workflow lance `npm run sonar` et attend le resultat de la quality gate.
- Pour utiliser cette analyse CI, desactivez **Automatic Analysis** dans le projet SonarQube Cloud (`Administration` > `Analysis Method`) afin qu'elle ne soit pas lancee en parallele de l'analyse CI.
- Pour lancer l'analyse Cloud depuis PowerShell, utilisez un token SonarQube Cloud et configurez les variables ainsi :

```powershell
$env:SONAR_HOST_URL = "https://sonarcloud.io"
$secureToken = Read-Host "SonarQube Cloud token" -AsSecureString
$env:SONAR_TOKEN = [System.Net.NetworkCredential]::new("", $secureToken).Password
$sonarParams = @{
    "sonar.organization" = "aureliedev"
    "sonar.token" = $env:SONAR_TOKEN
    "sonar.qualitygate.wait" = "true"
} | ConvertTo-Json -Compress
$env:SONAR_SCANNER_JSON_PARAMS = $sonarParams
npm run sonar
Remove-Item Env:SONAR_HOST_URL, Env:SONAR_TOKEN, Env:SONAR_SCANNER_JSON_PARAMS
```

- L'analyse locale utilise SonarScanner CLI installe sur votre machine et votre instance `http://localhost:9000`, avec un token local distinct. Les runners GitHub ne peuvent pas acceder a ce serveur local.
