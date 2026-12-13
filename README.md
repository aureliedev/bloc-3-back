# Collector.shop - Backend

Backend Node.js compose d'une passerelle API, d'un service catalogue et d'un service panier. Le front React est dans `bloc-3-front`.

## Architecture

- `api-gateway.js` expose `http://localhost:3000`, gere CORS et valide les jetons Keycloak pour le panier.
- `catalog-service.js` fournit la liste et le detail des items. Ses donnees sont dans sa propre base PostgreSQL.
- Une modification de prix (reservee au role Keycloak `admin`) publie un evenement Kafka `collector.item-price-changed`. Le worker consomme cet evenement pour demander une notification aux acheteurs interesses et signaler les hausses d'au moins 25 % au controle antifraude.
- `cart-service.js` gere les paniers par identifiant Keycloak (`sub`). Il utilise une base PostgreSQL distincte et conserve un instantane des items.
- Keycloak est le seul service d'identite. Il n'y a pas de table utilisateur ni de route locale d'inscription.

Les services catalogue et panier ne sont pas exposes directement sur la machine hote. Le navigateur appelle la passerelle, qui route les requetes vers le service concerne.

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

## Metriques Prometheus

Prometheus, Grafana, Loki et Promtail sont integres au meme Docker Compose. Prometheus scrape les metriques de processus et HTTP des services `gateway`, `catalog` et `cart`, ainsi que les compteurs d'evenements Kafka du `price-event-worker`. Grafana provisionne les sources Prometheus/Loki et le dashboard API. Promtail collecte les logs Docker et les envoie a Loki.

Les interfaces locales sont Prometheus sur `http://localhost:9090`, Grafana sur `http://localhost:3100` et Loki sur `http://localhost:3101`. Les identifiants Grafana sont `GF_SECURITY_ADMIN_USER` et `GF_SECURITY_ADMIN_PASSWORD` du fichier `.env` (valeurs de developpement dans `.env.example`). Ces ports sont lies a `127.0.0.1`; Grafana communique aussi avec Prometheus et Loki sur le reseau Compose.

Pour generer du trafic de test sur la passerelle, le catalogue, le panier et le worker Kafka, demarrer d'abord la stack avec `docker compose --env-file .env up -d`. Sous PowerShell, lancer `.\scripts\simulate-monitoring-traffic.ps1`; sous Bash, lancer `./scripts/simulate-monitoring-traffic.sh [count] [interval-seconds]`. Les valeurs par defaut sont 20 cycles et 2 secondes entre les cycles. Chaque cycle met a jour deux fois le prix de l'item 1 via le service catalogue, ce qui publie deux evenements Kafka : un prix est signale comme fraude et l'autre ne l'est pas.

Les routes `/metrics` ne sont pas authentifiees et ne doivent pas etre exposees directement a Internet. Promtail monte `/var/run/docker.sock` pour decouvrir les conteneurs; ce socket donne un acces privilegie au daemon Docker et doit etre reserve a un environnement de confiance.

## Swagger / OpenAPI

- Interface Swagger UI : http://localhost:3000/api/docs
- Specification OpenAPI : http://localhost:3000/api/openapi.json

Les operations du panier necessitent un jeton d'acces Keycloak. Dans Swagger UI, cliquer sur **Authorize** et fournir le jeton.

## Demarrage

Copier `.env.example` vers `.env`, puis lancer les services et leurs trois bases isolees. Le fichier `.env` est obligatoire : Compose echoue si le fichier ou une variable requise manque. Les valeurs de `.env.example` sont pour le developpement ; remplacez les mots de passe avant tout deploiement :

```bash
docker compose --env-file .env up --build
```

Le front utilise `VITE_API_URL=http://localhost:3000` et Keycloak `http://localhost:8180`. Le catalogue, le panier et Keycloak ont chacun leur base PostgreSQL et leur volume, disponibles localement sur les ports `5433`, `5434` et `5435`. Kafka fonctionne en mode KRaft sur un seul broker de developpement (`localhost:9092`); Compose cree le topic `collector.item-price-changed` avant de demarrer le catalogue et le worker, qui communiquent avec le broker via le reseau Docker. Les schemas applicatifs (`database/catalog.sql`, `database/cart.sql`) restent propres a chaque service.

Verification syntaxique :

```bash
npm run check
npm test
```

Pour lancer un processus Node individuellement hors Docker, utiliser `npm run start:gateway`, `npm run start:catalog` ou `npm run start:cart` et renseigner les variables de connexion correspondantes.

## Keycloak (authentification)

Keycloak gere la connexion et l'inscription ; le backend ne stocke pas de comptes. La passerelle verifie la signature du jeton, son emetteur, son audience et son expiration avant de transmettre l'identifiant `sub` au service panier.

- Console d'administration : http://localhost:8180 ; identifiants configures par `KEYCLOAK_ADMIN` et `KEYCLOAK_ADMIN_PASSWORD` dans `.env`
- Realm `collector-shop`, client `collector-front`, audience API `collector-api`, role `membre`
- Les mots de passe des comptes de demonstration `user` et `admin` sont configures par `KEYCLOAK_USER_PASSWORD` et `KEYCLOAK_ADMIN_ACCOUNT_PASSWORD` dans `.env` (valeurs de demonstration dans `.env.example`).
- Comptes : console > realm `collector-shop` > Users
- Pour tester la modification de prix, attribuez le role realm `admin` a un utilisateur : console > Users > utilisateur > Role mapping > Assign role. Si le realm existait avant l'ajout du role, creez d'abord le role realm `admin` dans Realm roles. Dans Swagger, appelez `PUT /api/items/{id}/price?price=175`. Le worker Kafka affiche une demande de notification ; une hausse d'au moins 25 % (ou le passage de zero a un prix positif) genere aussi un evenement de revue antifraude dans ses logs.

Le realm est importe depuis `keycloak/collector-shop-realm.json` au premier demarrage seulement. Pour appliquer une modification de ce fichier, il faut repartir de zero, **ce qui supprime tous les comptes** :

```bash
docker compose --env-file .env stop keycloak keycloak-db
docker volume rm bloc-3-back_keycloak_db
docker compose --env-file .env up -d keycloak
```

Cette configuration (`start-dev`, HTTP, mots de passe de demonstration) est reservee au developpement.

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

- `.github/workflows/ci.yml` : installation reproductible, verification syntaxique, tests et build de l'image Docker a chaque push et pull request.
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

## TODO

- Change dependencies
- Change Prometheus client