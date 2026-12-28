# Stride

Stride is a self-hosted, Strava-style activity tracker for running and cycling, built around
an interactive route map that shows your progress as you move. The web app is the foundation;
the Flutter mobile app for Android and iOS, with its Wear OS and Apple Watch companion apps,
lives in [`mobile/`](mobile/README.md).

Stride is a rebranded fork of [Endurain](https://github.com/endurain-project/endurain)
v0.22.4, imported as the foundation for the Stride product. The server and web application
stack is unchanged from upstream:

- **Backend:** Python 3.15, FastAPI, SQLAlchemy 2, Alembic and PostgreSQL
- **Frontend:** Vue 3, TypeScript, Vite, Tailwind CSS v4, MapLibre GL JS, Leaflet, TanStack Query and Pinia
- **Mobile:** Flutter 3.50.3 (Dart 3.14.3), Kotlin (Android and Wear OS) and Swift (iOS and
  watchOS)
- **Deployment:** one multi-stage Docker image and the local Docker Compose profile
  (application + PostgreSQL; no Redis or tile server required)

## License and attribution

Stride is distributed under the GNU Affero General Public License v3.0 (AGPL-3.0). The
original Endurain `LICENSE` is preserved in this repository.

This project is a rebranded fork of Endurain v0.22.4
(<https://github.com/endurain-project/endurain/tree/v0.22.4>), Copyright Endurain and its
contributors. Endurain's names, logos and trademark assets are not part of Stride. See
[`ATTRIBUTION.md`](ATTRIBUTION.md) for the full attribution notice.

## Run the stack locally

Requirements: Docker with the Compose plugin.

```bash
cp .env.example .env
cp docker-compose.yml.example docker-compose.yml
```

Edit `.env`:

- Set `LOCAL_PATH` to an absolute data directory you control (for example
  `/var/opt/stride`).
- Replace `DB_PASSWORD`, `POSTGRES_PASSWORD`, `SECRET_KEY` and `FERNET_KEY` with your own
  generated values. Stride refuses to start while `DB_PASSWORD`, `SECRET_KEY` or `FERNET_KEY`
  is still the published example value.
  - `openssl rand -hex 32` for `DB_PASSWORD`, `POSTGRES_PASSWORD` and `SECRET_KEY`
  - `openssl rand -base64 32 | tr '+/' '-_'` for `FERNET_KEY`
- Set `STRIDE_HOST` to the URL where Stride will be reachable, for example
  `http://localhost:8080` for a local trial.
- Create the bind-mount directories and make them writable by container UID 1000:

```bash
sudo mkdir -p "${LOCAL_PATH:-/var/opt/stride}/backend/data" \
  "${LOCAL_PATH:-/var/opt/stride}/backend/logs" \
  "${LOCAL_PATH:-/var/opt/stride}/postgres"
sudo chown -R 1000:1000 "${LOCAL_PATH:-/var/opt/stride}"
```

The example Compose file builds the image from this source tree (`docker/Dockerfile`) and
starts the app on port 8080 alongside PostgreSQL:

```bash
docker compose up -d --build
docker compose ps
curl -f http://localhost:8080/api/v1/about
```

Follow startup logs with `docker compose logs -f`; the first-run setup token is written to
the log. Stop the stack with `docker compose down`.

For reverse proxies, secrets, updates and bare-metal installation, see the documentation
under [`docs/`](docs/).

## Development

Backend (Python 3.15, `uv`):

```bash
cd backend
uv sync
PYTHONPATH=app uv run lint-imports
uv run pytest -n auto
uv run ruff check . && uv run ruff format --check .
```

Frontend (Node 26):

```bash
cd frontend
npm ci
npm run check
npm run build
```

Mobile (Flutter 3.50.3): see [`mobile/README.md`](mobile/README.md) for the Android and iOS
toolchain requirements, build commands and checks.

The repository's `.no-mistakes.yaml` runs the same lightweight backend and frontend checks;
`no-mistakes doctor` verifies the gate configuration.
