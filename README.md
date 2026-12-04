# Collector.shop - Backend

Backend Node.js compose d'une passerelle API, d'un service catalogue et d'un service panier. Le front React est dans `bloc-3-front`.

## Architecture

- `api-gateway.js` expose `http://localhost:3000`, gere CORS et valide les jetons Keycloak pour le panier.
- `catalog-service.js` fournit la liste et le detail des items. Ses donnees sont dans sa propre base PostgreSQL.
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

## Swagger / OpenAPI

- Interface Swagger UI : http://localhost:3000/api/docs
- Specification OpenAPI : http://localhost:3000/api/openapi.json

Les operations du panier necessitent un jeton d'acces Keycloak. Dans Swagger UI, cliquer sur **Authorize** et fournir le jeton.

## Demarrage

Copier `.env.example` vers `.env`, puis lancer les services et leurs trois bases isolees :

```bash
docker compose up --build
```

Le front utilise `VITE_API_URL=http://localhost:3000` et Keycloak `http://localhost:8180`. Le catalogue, le panier et Keycloak ont chacun leur base PostgreSQL et leur volume, disponibles localement sur les ports `5433`, `5434` et `5435`. Les schemas applicatifs (`database/catalog.sql`, `database/cart.sql`) restent propres a chaque service.

Verification syntaxique :

```bash
npm run check
npm test
```

Pour lancer un processus Node individuellement hors Docker, utiliser `npm run start:gateway`, `npm run start:catalog` ou `npm run start:cart` et renseigner les variables de connexion correspondantes.

## Keycloak (authentification)

Keycloak gere la connexion et l'inscription ; le backend ne stocke pas de comptes. La passerelle verifie la signature du jeton, son emetteur, son audience et son expiration avant de transmettre l'identifiant `sub` au service panier.

- Console d'administration : http://localhost:8180 (`admin` / `admin` par defaut ; pour changer, definir `KEYCLOAK_ADMIN` et `KEYCLOAK_ADMIN_PASSWORD` dans `.env`)
- Realm `collector-shop`, client `collector-front`, audience API `collector-api`, role `membre`
- Comptes : console > realm `collector-shop` > Users

Le realm est importe depuis `keycloak/collector-shop-realm.json` au premier demarrage seulement. Pour appliquer une modification de ce fichier, il faut repartir de zero, **ce qui supprime tous les comptes** :

```bash
docker compose stop keycloak keycloak-db
docker volume rm bloc-3-back_keycloak_db
docker compose up -d keycloak
```

Cette configuration (`start-dev`, HTTP, mots de passe de demonstration) est reservee au developpement.

## Analyse locale SonarQube

```bash
docker compose -f docker-compose.sonarqube.yml up -d
```

Ouvrir `http://localhost:9000`, se connecter avec `admin` / `admin`, changer le mot de passe puis creer un token utilisateur, et lancer l'analyse depuis ce dossier :

```bash
export SONAR_TOKEN="votre-token"
docker run --rm -e SONAR_HOST_URL=http://host.docker.internal:9000 -e SONAR_TOKEN -v "$PWD:/usr/src" -w /usr/src sonarsource/sonar-scanner-cli:latest
```

## CI

- `.github/workflows/ci.yml` : verification syntaxique + build de l'image Docker
