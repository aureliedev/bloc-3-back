# Collector.shop - API (back)

API Node.js + PostgreSQL de Collector.shop. Le front (pages HTML/CSS/JS) est dans un depot separe.

Source d'origine : https://github.com/BlueBerryBB9/collector.shop

## Routes

| Methode | Route                | Description              |
|---------|----------------------|--------------------------|
| GET     | `/api/health`        | Etat de l'API            |
| GET     | `/api/products`      | Liste des produits       |
| GET     | `/api/products/:id`  | Detail d'un produit      |

## Configuration

Copier `.env.example` en `.env` et adapter les valeurs. Variables lues par le serveur :

- `PORT` (defaut `3000`)
- `CORS_ORIGIN` : origine(s) du front autorisee(s), separees par des virgules (defaut `http://localhost:4173`, `*` pour tout autoriser)
- `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`

## Demarrage local

```bash
npm install
npm run check
npm start
```

L'API ecoute sur `http://localhost:3000`. Une base PostgreSQL doit etre disponible.

## Avec Docker (API + PostgreSQL)

```bash
docker compose up --build
```

Le script `database/init.sql` cree les tables `products` et `users`, puis ajoute les produits de demonstration. Le compte de demonstration est `demo@collector.shop` avec le mot de passe `demo`.

## Keycloak (authentification)

Keycloak gere la connexion et l'inscription du front. Il se lance seul, sans l'API ni PostgreSQL :

```bash
docker compose up -d keycloak       # demarrer (30 s environ)
docker compose logs -f keycloak     # suivre le demarrage
docker compose stop keycloak        # arreter
```

- Console d'administration : http://localhost:8180 (`admin` / `admin` par defaut ; pour changer, definir `KEYCLOAK_ADMIN` et `KEYCLOAK_ADMIN_PASSWORD` dans `.env` avant le premier demarrage)
- Realm `collector-shop`, client `collector-front`, role `membre` donne a chaque inscrit
- Comptes inscrits : console > realm `collector-shop` > Users

Le realm est importe depuis `keycloak/collector-shop-realm.json` au premier demarrage seulement. Pour appliquer une modification de ce fichier, il faut repartir de zero, **ce qui supprime tous les comptes** :

```bash
docker compose rm -sf keycloak
docker volume rm bloc-3-back_keycloak_data
docker compose up -d keycloak
```

Cette configuration (`start-dev`, HTTP, base interne) est reservee au developpement. L'API ne verifie pas encore les jetons Keycloak.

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
