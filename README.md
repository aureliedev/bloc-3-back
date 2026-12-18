# Collector.shop - Backend

Backend Node.js composé d'une passerelle API et d'un service catalogue. Le front React est dans `bloc-3-front`.

## Sommaire

- [Architecture](#architecture)
- [Demarrage](#demarrage)
- [Keycloak (authentification)](#keycloak-authentification)
- [Routes API](#routes-api-via-la-passerelle)
- [Metriques Prometheus](#metriques-prometheus)
- [Swagger / OpenAPI](#swagger--openapi)
- [Tester avec Insomnia](#tester-avec-insomnia)
- [Tests](#tests)
- [Analyse locale SonarQube](#analyse-locale-sonarqube)
- [CI](#ci)

## Architecture

- `services/api-gateway/` contient la passerelle, sa configuration, l'authentification Keycloak, OpenAPI et ses tests.
- `services/catalog/` contient le service catalogue, ses routes, son schema PostgreSQL et ses tests.
- `services/price-event-worker/` contient le consommateur Kafka et son endpoint de sante.
- `shared/` regroupe les utilitaires HTTP et le contrat/producteur d'evenements de prix utilises par plusieurs services.
- Une modification de prix publie un evenement Kafka `collector.item-price-changed`. Le worker consomme cet evenement pour demander une notification aux acheteurs interesses et signaler les hausses d'au moins 25 % au controle antifraude.
- Keycloak est le seul service d'identite. Il n'y a pas de table utilisateur ni de route locale d'inscription.

Le service catalogue n'est pas expose directement sur la machine hote. Le navigateur appelle la passerelle, qui route les requetes vers le catalogue.
Le service catalogue conserve `/health` pour verifier que le processus repond et expose `/ready` pour verifier l'acces a PostgreSQL; la sonde Kubernetes de disponibilite utilise cette derniere route.

Chaque service a son Dockerfile et ses tests dans son propre dossier. Les dependances npm et les scripts de developpement restent centralises a la racine du depot.

## Demarrage

Copier `.env.example` vers `.env`, puis lancer les services et leurs bases isolees. Le fichier `.env` est obligatoire : Compose echoue si le fichier ou une variable requise manque.

```bash
cp .env.example .env
docker compose --env-file .env up --build -d --remove-orphans
```

### Variables d'environnement

| Variable | Usage |
| -------- | ----- |
| `CORS_ORIGIN` | Origines autorisees par la passerelle |
| `CATALOG_DB_PASSWORD` | Mot de passe PostgreSQL du catalogue |
| `KEYCLOAK_DB_PASSWORD` | Mot de passe PostgreSQL de Keycloak |
| `KEYCLOAK_ADMIN` / `KEYCLOAK_ADMIN_PASSWORD` | Compte administrateur Keycloak |
| `KEYCLOAK_USER_PASSWORD` | Mot de passe du compte acheteur de demonstration `user` |
| `KEYCLOAK_ADMIN_ACCOUNT_PASSWORD` | Mot de passe du compte de demonstration `admin` |
| `KEYCLOAK_SELLER_PASSWORD` | Mot de passe du compte vendeur de demonstration `vendeur` |
| `GF_SECURITY_ADMIN_USER` / `GF_SECURITY_ADMIN_PASSWORD` | Compte administrateur Grafana |
| `PROMETHEUS_RETENTION` | Duree de retention des donnees Prometheus |

Les valeurs de `.env.example` sont reserves au developpement. Remplacez tous les mots de passe avant tout deploiement.
Lors d'une mise a jour, ajoutez aussi `KEYCLOAK_SELLER_PASSWORD` a votre fichier `.env` avant de redemarrer Compose.

Le front utilise `VITE_API_URL=http://localhost:3000` et Keycloak `http://localhost:8180`. Le catalogue et Keycloak ont chacun leur base PostgreSQL et leur volume, disponibles localement sur les ports `5433` et `5435`. Kafka fonctionne en mode KRaft sur un seul broker de developpement (`localhost:9092`); Compose cree le topic `collector.item-price-changed` avant de demarrer le catalogue et le worker, qui communiquent avec le broker via le reseau Docker.

Commandes Compose utiles :

```bash
docker compose --env-file .env ps
docker compose --env-file .env logs -f gateway catalog price-event-worker
docker compose --env-file .env restart prometheus grafana loki promtail
docker compose --env-file .env down
docker compose --env-file .env down --volumes
```

`docker compose down --volumes` supprime egalement toutes les donnees applicatives, Kafka, Prometheus, Grafana, Loki et les bases PostgreSQL. Utiliser cette commande uniquement pour repartir d'une installation vierge.

Le schema du catalogue est initialise seulement a la creation du volume PostgreSQL. Pour appliquer ce nouveau schema a une installation locale existante, recreez uniquement le volume du catalogue ; **tous ses items seront supprimes** :

```bash
docker compose --env-file .env stop catalog catalog-db
docker compose --env-file .env rm -f catalog-db
docker volume rm bloc-3-back_catalog_db
docker compose --env-file .env up --build -d catalog
```

Cette reinitialisation n'est pas adaptee aux donnees a conserver : une base existante doit etre migree avant de mettre a jour le service, en associant chaque ancien proprietaire a son identifiant Keycloak (`sub`).

L'identifiant `09b28549-3f11-4051-a778-d12d01503057` a ete choisi explicitement pour le compte de demonstration `vendeur` afin de lui attribuer les items de depart lors d'un nouvel import du realm. L'item `Unassigned demo item` n'a pas de proprietaire et permet de tester les restrictions de suppression. Si le realm existe deja, son compte `vendeur` peut avoir un autre identifiant : relevez-le dans la console Keycloak et remplacez l'identifiant des items de depart dans la base avant utilisation.

```sql
UPDATE items SET owner_id = '<identifiant Keycloak du vendeur>'
WHERE owner_id = '09b28549-3f11-4051-a778-d12d01503057';
```

Sur une base existante disposant deja de la colonne `owner_id`, pour reutiliser l'ancien `Admin demo item` sans recreer le volume, relever son ID avec **List items**, puis executer les commandes suivantes en remplacant `<id>` par cet ID :

```sql
ALTER TABLE items ALTER COLUMN owner_id DROP NOT NULL;
UPDATE items SET owner_id = NULL, name = 'Unassigned demo item',
  description = 'Item de demonstration sans proprietaire.' WHERE id = <id>;
```

Pour lancer un processus Node individuellement hors Docker, utiliser `npm run start:gateway`, `npm run start:catalog` ou `npm run start:price-event-worker` et renseigner les variables de connexion correspondantes.

## Keycloak (authentification)

Keycloak gere la connexion et l'inscription ; le backend ne stocke pas de comptes. La passerelle verifie la signature du jeton, son emetteur, son audience et son expiration, puis verifie les roles autorises pour chaque route.

- Console d'administration : http://localhost:8180 ; identifiants configures par `KEYCLOAK_ADMIN` et `KEYCLOAK_ADMIN_PASSWORD` dans `.env`
- Realm `collector-shop`, client `collector-front`, audience API `collector-api`, roles `acheteur` (par defaut) et `vendeur`
- Comptes de demonstration `user`, `admin` et `vendeur`, configures avec leurs variables de mot de passe respectives dans `.env` (valeurs de demonstration dans `.env.example`).
- Comptes : console > realm `collector-shop` > Users
- Le role `vendeur` permet de creer des items et de modifier ou supprimer uniquement ceux qu'il a crees. Le role `admin` permet de creer des items et de modifier ou supprimer n'importe quel item. Les items crees appartiennent a leur createur. Les items de depart sont attribues au compte de demonstration `vendeur`, sauf `Unassigned demo item`, qui n'a pas de proprietaire. Dans Swagger, appelez `POST /api/items`, `DELETE /api/items/{id}` ou `PUT /api/items/{id}` avec un JSON contenant `name`, `category`, `label`, `price`, `icon` et `description`. Le worker Kafka affiche une demande de notification lorsque le prix change ; une hausse d'au moins 25 % (ou le passage de zero a un prix positif) genere aussi un evenement de revue antifraude dans ses logs.

Le realm est importe depuis `keycloak/collector-shop-realm.json` au premier demarrage seulement. Les comptes de demonstration disposent d'un prenom et d'un nom dans les nouveaux imports. Pour un realm deja existant, renseignez ces champs dans la console Keycloak pour chaque compte si necessaire : modifier le fichier ne met pas a jour les comptes existants.
L'import ne met pas non plus a jour un realm existant : ajoutez-y les roles `acheteur` et `vendeur`, affectez `vendeur` au compte de test, et creez ce compte si besoin.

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
| POST | `/api/items` | Cree un item (role `vendeur` ou `admin`) |
| DELETE | `/api/items/:id` | Le vendeur supprime ses items ; le role `admin` peut supprimer tous les items |
| PUT | `/api/items/:id` | Le vendeur modifie ses items ; le role `admin` peut modifier tous les items |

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
| `prometheus` | `prometheus:9090` | Sante et metriques internes de Prometheus |

La passerelle et le catalogue enregistrent notamment :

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

Les arguments sont le nombre de cycles et l'intervalle en secondes. Les valeurs par defaut sont 20 cycles et 2 secondes. Chaque cycle appelle la passerelle, le catalogue et le worker, puis met deux fois a jour le prix de l'item 1 afin de produire des evenements Kafka. Les scripts verifient que Docker et les services requis sont disponibles avant d'executer les requetes.

### Constantes utiles

```promql
sum by (service) (rate(http_requests_total[1m]))
histogram_quantile(0.95, sum by (le, service) (rate(http_request_duration_seconds_bucket[5m])))
sum by (service) (rate(http_requests_total{status=~"5.."}[5m]))
process_resident_memory_bytes / 1024 / 1024
```

Dans Prometheus, l'interface **Status > Targets** permet de verifier que les trois jobs sont `UP`. Le volume Docker `prometheus_data` conserve les donnees selon la duree `${PROMETHEUS_RETENTION}` (`15d` dans `.env.example`) et les volumes `grafana_data` / `loki_data` conservent respectivement les donnees Grafana et Loki.

## Swagger / OpenAPI

- Interface Swagger UI : http://localhost:3000/api/docs
- Specification OpenAPI : http://localhost:3000/api/openapi.json

Un vendeur peut creer des items et modifier ou supprimer ses propres items ; un `admin` peut creer des items et modifier ou supprimer n'importe quel item. Dans Swagger UI, cliquer sur **Authorize** et fournir un jeton approprie.

## Tester avec Insomnia

1. Demarrer la stack locale comme indique dans [Demarrage](#demarrage), puis importer `insomnia/collector-shop.json` dans Insomnia avec **Import > From File**.
2. Dans le menu d'environnement en haut de la fenetre, editer **Base Environment** (ou **Local** si cet environnement est affiche) et renseigner les variables :

   ```json
   {
     "baseUrl": "http://localhost:3000",
     "buyerToken": "",
     "sellerToken": "",
     "otherSellerToken": "",
     "adminToken": "",
     "itemId": "",
     "otherItemId": ""
   }
   ```

   `itemId` doit etre l'identifiant d'un item de test existant pour les requetes de lecture, modification et suppression.
3. Generer des jetons avec `npm run tokens:test`. Copier les valeurs `buyer`, `seller` et `admin` affichees dans les variables correspondantes. Coller uniquement le jeton d'acces brut, sans guillemets ni prefixe `Bearer`, puis enregistrer l'environnement. Les jetons expirent : en cas de reponse `401 Invalid access token`, en generer de nouveaux et remplacer les anciennes valeurs. Ne pas partager la sortie de cette commande. Ne pas envoyer directement l'endpoint OAuth `/auth` comme une requete HTTP : le flux PKCE est gere par le script.
4. Pour le test optionnel avec `otherSellerToken`, creer dans Keycloak un autre utilisateur avec le role `vendeur` et obtenir son jeton. Par exemple, sous Bash, executer les commandes suivantes ; le mot de passe n'est pas affiche a la saisie :

   ```bash
   read -r -p "Adresse de connexion Keycloak : " INSOMNIA_USERNAME
   read -rs -p "Mot de passe : " INSOMNIA_PASSWORD; echo
   export INSOMNIA_USERNAME INSOMNIA_PASSWORD
   node -e 'require("./scripts/create-test-tokens").createToken(new URL("http://localhost:8180"), process.env.INSOMNIA_USERNAME, process.env.INSOMNIA_PASSWORD).then(console.log).catch((error) => { console.error(error.message); process.exitCode = 1; })'
   unset INSOMNIA_USERNAME INSOMNIA_PASSWORD
   ```

   Copier le jeton brut dans `otherSellerToken` sans partager la sortie.
5. Dans **Catalog**, utiliser **List items** pour trouver `Unassigned demo item`, puis copier son identifiant dans `otherItemId`. La requete **Delete another user's item - seller** doit retourner `404`. Verifier avec **List items** qu'il est toujours present. La requete de modification doit elle aussi retourner `404`.
6. Envoyer **Create item - seller** (`201`) et reporter son identifiant dans `itemId`. Envoyer **Update item - seller** (`200`), **Delete item - buyer** (`403`) et **Delete item - no auth** (`401`), puis **Get item** (`200`). Si `otherSellerToken` est configure, verifier aussi **Delete another seller's item** (`404`). Envoyer **Delete item - seller** (`204`), puis **Get item** (`404`).
7. Creer un autre item avec **Create item - seller**, reporter son nouvel identifiant dans `itemId`, puis envoyer **Delete seller's item - admin** (`204`) et **Get item** (`404`). Verifier egalement les autres requetes `no auth`, `buyer` et **Create item - invalid body**.

Ces tests sont manuels : comparer les reponses aux resultats attendus. Les mutations modifient la base de la stack locale ; utiliser uniquement un item de test et verifier `itemId` avant de le modifier ou de le supprimer.

## Tests

Le projet utilise plusieurs niveaux de verification :

| Type | Objectif | Commande ou outil |
| ---- | -------- | ----------------- |
| Tests unitaires | Verifier les composants isoles avec des dependances simulees, notamment PostgreSQL | `npm test` |
| Tests d'integration (service + base) | Verifier le service catalogue avec une vraie base PostgreSQL dediee | `npm run test:integration` |
| Tests d'integration (automatises) | Verifier passerelle, catalogue, base et autorisations Keycloak sur une stack demarree | `npm run test:api` |
| Tests d'integration (manuels) | Rejouer les memes scenarios en envoyant des requetes sans ecrire de code | [Insomnia](#tester-avec-insomnia) ou [Swagger UI](#swagger--openapi) |

Installer les dependances Node.js depuis la racine du projet avant de lancer les tests automatises :

```bash
npm ci --ignore-scripts
```

### Tests unitaires et couverture

Les tests Jest de `test/**/*.test.js` utilisent des doubles pour isoler les dependances externes. Ils ne necessitent pas de base de donnees ni de stack Docker. La verification syntaxique est distincte des tests :

```bash
npm run check
npm test
npm test -- --coverage
```

La derniere commande affiche les pourcentages de couverture et genere notamment `coverage/lcov.info`. Elle ne mesure pas la couverture des tests d'integration.

### Tests d'integration de bout en bout automatises (API)

Demarrer la stack comme indique dans [Demarrage](#demarrage). Le script `scripts/test-api-crud.js` verifie les routes publiques, la validation des items et les autorisations : refus sans jeton ou pour un acheteur, restrictions du vendeur, CRUD vendeur et CRUD administrateur. Les jetons `CRUD_USER_TOKEN`, `CRUD_SELLER_TOKEN` et `CRUD_ADMIN_TOKEN` sont facultatifs ; les controles qui necessitent un jeton absent sont indiques par `SKIP`. Les controles administrateur sur les items d'un vendeur necessitent aussi le jeton vendeur.

Quand Keycloak est demarre, `npm run tokens:test` obtient les jetons des comptes de demonstration `user` (acheteur), `vendeur` et `admin` via le flux authorization code avec PKCE du client `collector-front`. Le script lit leurs mots de passe dans `.env` (`KEYCLOAK_USER_PASSWORD`, `KEYCLOAK_SELLER_PASSWORD` et `KEYCLOAK_ADMIN_ACCOUNT_PASSWORD`) ou dans l'environnement ; il n'active pas le flux mot de passe. Il affiche les trois jetons : ne partagez pas sa sortie. Keycloak est contacte sur `http://localhost:8180` par defaut ; `KEYCLOAK_URL` permet de choisir une autre origine HTTPS ou une origine HTTP locale. Le script utilise le formulaire de connexion Keycloak standard et ne gere pas les etapes supplementaires comme le MFA.

Sous PowerShell :

```powershell
$secureUserToken = Read-Host "Jeton d'acces acheteur" -AsSecureString
$env:CRUD_USER_TOKEN = [System.Net.NetworkCredential]::new("", $secureUserToken).Password
$secureSellerToken = Read-Host "Jeton d'acces vendeur" -AsSecureString
$env:CRUD_SELLER_TOKEN = [System.Net.NetworkCredential]::new("", $secureSellerToken).Password
$secureAdminToken = Read-Host "Jeton d'acces administrateur" -AsSecureString
$env:CRUD_ADMIN_TOKEN = [System.Net.NetworkCredential]::new("", $secureAdminToken).Password
npm run test:api
Remove-Item Env:CRUD_USER_TOKEN, Env:CRUD_SELLER_TOKEN, Env:CRUD_ADMIN_TOKEN
```

Sous Bash, saisir les jetons sans les afficher :

```bash
read -rs -p "Jeton d'acces acheteur : " CRUD_USER_TOKEN; echo
read -rs -p "Jeton d'acces vendeur : " CRUD_SELLER_TOKEN; echo
read -rs -p "Jeton d'acces administrateur : " CRUD_ADMIN_TOKEN; echo
export CRUD_USER_TOKEN CRUD_SELLER_TOKEN CRUD_ADMIN_TOKEN
npm run test:api
unset CRUD_USER_TOKEN CRUD_SELLER_TOKEN CRUD_ADMIN_TOKEN
```

Le catalogue de test doit contenir l'item initial `Unassigned demo item` sans proprietaire. Le script cree des items temporaires, tente de les supprimer meme en cas d'echec et ne journalise pas les jetons. Il modifie la base cible et peut utiliser une autre passerelle avec `API_BASE_URL` ; ne pas le pointer vers des donnees reelles.

### Tests d'integration

Cette suite demarre le service catalogue dans le processus de test et verifie ses operations de creation, lecture, modification et suppression par HTTP avec une vraie base PostgreSQL. Elle ne teste pas la passerelle, Keycloak ni la publication Kafka : la modification testee conserve le meme prix.

Demarrer la base dediee avec Docker Compose, puis lancer la suite :

```bash
docker compose -f docker-compose.integration.yml up -d --wait
npm run test:integration
docker compose -f docker-compose.integration.yml down
```

Les tests utilisent le port `15433` et la base `collector_catalog_test`. Ils reutilisent le schema et les donnees de depart de `services/catalog/database/catalog.sql`, puis suppriment l'item cree pendant le test. Ne configurez pas ces tests pour pointer vers une base de donnees contenant des donnees reelles. GitHub Actions execute la suite avec un conteneur PostgreSQL ephemere.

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
