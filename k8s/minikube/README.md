# Minikube backend

These manifests run the backend and its local dependencies in Minikube. They
are for local development, not a production cluster: Kafka is a single broker,
each database and application has one replica, and the cluster uses HTTP.

## Start the backend

Start Minikube with enough resources for PostgreSQL, Kafka, and Keycloak:

```bash
minikube start --cpus=4 --memory=4096
```

Create a local `.env` from the backend example and set local-only passwords:

```bash
cp .env.example .env
```

Build the backend image into Minikube's image store:

```bash
minikube image build -t collector-shop-backend:dev .
```

Create the namespace and Kubernetes Secret from `.env`, then apply the
manifests. The Secret is generated locally and is not committed to the repo.

```bash
kubectl apply -f k8s/minikube/namespace.yaml
kubectl -n collector-shop create secret generic collector-shop-secrets \
  --from-env-file=.env \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -k .
```

For an existing deployment, remove the retired cart workloads after applying
the updated manifests:

```bash
kubectl -n collector-shop delete deployment/cart service/cart statefulset/cart-db service/cart-db --ignore-not-found
```

Wait for the databases, Kafka, Keycloak, and application deployments:

```bash
kubectl -n collector-shop rollout status statefulset/catalog-db --timeout=180s
kubectl -n collector-shop rollout status statefulset/keycloak-db --timeout=180s
kubectl -n collector-shop rollout status statefulset/kafka --timeout=240s
kubectl -n collector-shop wait --for=condition=complete job/kafka-topic-init --timeout=180s
kubectl -n collector-shop rollout status deployment/keycloak --timeout=240s
kubectl -n collector-shop rollout status deployment/catalog --timeout=180s
kubectl -n collector-shop rollout status deployment/price-event-worker --timeout=180s
kubectl -n collector-shop rollout status deployment/gateway --timeout=180s
```

## Connect the frontend

The frontend's development defaults use `http://localhost:3000` for the API,
`http://localhost:8180` for Keycloak, and `http://localhost:5173` for the
frontend origin. Keep the frontend's default `VITE_` values and start these
port-forwards in separate terminals:

```bash
kubectl -n collector-shop port-forward service/gateway 3000:3000
kubectl -n collector-shop port-forward service/keycloak 8180:8080
```

Run the frontend dev server from its repository:

```bash
npm ci
npm run dev
```

Open `http://localhost:5173`. The gateway's `CORS_ORIGIN` value must include
that exact origin; it does when using the provided `.env.example`.

Check the backend directly:

```bash
curl http://localhost:3000/api/health
curl http://localhost:3000/api/items
```

The catalog database, Kafka, and internal application services are
ClusterIP-only; they are not exposed to the host. The Keycloak realm and SQL
initialization scripts are generated into ConfigMaps from the existing files.
PostgreSQL runs those SQL scripts only when its data volume is first created.

To load a rebuilt backend image into existing pods, rebuild it and restart the
application deployments:

```bash
minikube image build -t collector-shop-backend:dev .
kubectl -n collector-shop rollout restart deployment/gateway deployment/catalog deployment/price-event-worker
```

Deleting the namespace also deletes its database and Kafka PVCs and their data:

```bash
kubectl delete namespace collector-shop
```
