# DigiQ Self-Hosted VPS Deployment Guide (Docker & Docker Compose)

This guide covers deploying DigiQ on a fresh Ubuntu 22.04 / 24.04 VPS using Docker and Docker Compose, with no dependency on Replit.

## Architecture Overview

The stack runs three isolated containers on an internal Docker bridge network (`digiq-internal`):

| Service | Image | Network Exposure | Responsibility |
| --- | --- | --- | --- |
| `db` | `postgres:16-alpine` | Internal only (`5432`) | PostgreSQL 16 database with named persistent volume (`postgres_data`). |
| `backend` | Custom Python 3.12 slim | Internal only (`8080`) | FastAPI API, automatic Alembic migrations on startup, cookie/CSRF auth, and single-worker in-process reminder & daily-summary schedulers. |
| `frontend` | Custom Nginx 1.27 Alpine | Public (`HTTP_PORT`, default `80`) | Serves the production React (Vite) SPA, caches hashed static assets, applies security headers, and reverse-proxies `/api/` to `backend:8080`. |

> **Important:** The backend intentionally runs with `--workers 1` so the in-process appointment reminder scheduler, daily summary email scheduler, and login rate limiter do not duplicate across processes.

---

## 1. Install Docker & Docker Compose on Ubuntu

Connect to your Ubuntu VPS via SSH as a sudo-enabled user and install the official Docker Engine and Compose plugin:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg

sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Allow your user to run Docker commands without `sudo` (log out and back in after running):

```bash
sudo usermod -aG docker "$USER"
```

Verify the installation:

```bash
docker --version
docker compose version
```

Configure the Ubuntu firewall (UFW) to allow SSH, HTTP, and HTTPS:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

---

## 2. Clone or Upload the Repository

Choose either Git or `rsync`/`scp`:

### Option A: Clone via Git

```bash
sudo mkdir -p /opt/digiq
sudo chown "$USER:$USER" /opt/digiq
git clone <YOUR_REPOSITORY_URL> /opt/digiq
cd /opt/digiq
```

### Option B: Upload from your local machine via `rsync`

```bash
rsync -avz --exclude '.git' --exclude 'node_modules' --exclude '.pythonlibs' --exclude '.env' \
  ./ <user>@<YOUR_SERVER_IP>:/opt/digiq/
```

Then SSH into the server and enter `/opt/digiq`:

```bash
cd /opt/digiq
```

---

## 3. Configure Environment Variables & Secrets

Copy the environment template:

```bash
cp .env.example .env
chmod 600 .env
```

Generate strong random credentials:

```bash
# 64-character hex SESSION_SECRET
openssl rand -hex 32

# Strong alphanumeric POSTGRES_PASSWORD (avoids URL-reserved characters)
openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 28; echo
```

Edit `.env`:

```bash
nano .env
```

Update at minimum these values:

```env
POSTGRES_DB=digiq
POSTGRES_USER=digiq
POSTGRES_PASSWORD=<paste-generated-db-password>

SESSION_SECRET=<paste-generated-64-char-hex-secret>

# For initial IP-only HTTP testing (before HTTPS):
DIGIQ_COOKIE_SECURE=false
DIGIQ_PUBLIC_ORIGIN=http://<YOUR_SERVER_IP>
DIGIQ_CORS_ORIGINS=http://<YOUR_SERVER_IP>
VITE_SITE_URL=

# Once a custom domain + HTTPS is configured (see Section 8):
# DIGIQ_COOKIE_SECURE=true
# DIGIQ_PUBLIC_ORIGIN=https://app.yourdomain.com
# DIGIQ_CORS_ORIGINS=https://app.yourdomain.com
# VITE_SITE_URL=https://app.yourdomain.com
```

> **Note:** `DIGIQ_COOKIE_SECURE=true` requires HTTPS. If you test over plain `http://<SERVER_IP>`, keep `DIGIQ_COOKIE_SECURE=false` until TLS is active, otherwise browsers will reject session and CSRF cookies.

---

## 4. Build and Start the Stack

Build the production images and start all three services in detached mode:

```bash
docker compose up -d --build
```

Startup sequence:
1. `db` starts PostgreSQL 16 and waits until `pg_isready` passes.
2. `backend` starts, automatically runs `alembic upgrade head`, launches Uvicorn on internal port `8080`, and waits until `/api/healthz` passes.
3. `frontend` starts Nginx on port `80` and begins serving the React SPA and proxying `/api/` requests to `backend:8080`.

Verify all containers are healthy:

```bash
docker compose ps
curl -fsS http://localhost/nginx-health
curl -fsS http://localhost/api/healthz
```

Expected `/api/healthz` response:

```json
{"status":"ok","service":"digiq-fastapi","database":"connected"}
```

---

## 5. First-Time Bootstrap (Super Admin & Specializations)

Run these one-time commands after the stack is healthy:

### Provision the Super Admin Account

Option 1 — Generate a one-time strong password (printed once to stdout):

```bash
docker compose exec backend python -m app.cli.provision_superadmin --generate
```

Option 2 — Enter a password interactively (hidden prompt, no shell history):

```bash
docker compose exec -it backend python -m app.cli.provision_superadmin
```

To rotate the Super Admin password later:

```bash
docker compose exec -it backend python -m app.cli.provision_superadmin --rotate-password
```

The Super Admin email is `admin@digi-q.in`.

### Seed Standard Doctor Specializations

This script is idempotent and safe to re-run:

```bash
docker compose exec backend python -m app.cli.seed_specializations
```

---

## 6. Operations: Status, Logs, and Safe Updates

### Check Container Status & Health

```bash
docker compose ps
```

### View Logs

```bash
# Follow all services
docker compose logs -f

# Follow a single service
docker compose logs -f backend
docker compose logs -f frontend
docker compose logs -f db

# Inspect last 100 lines of backend logs
docker compose logs --tail=100 backend
```

### Safely Deploy Updates

Always take a database backup before upgrading:

```bash
cd /opt/digiq

# 1. Back up the database first (see Section 7)
mkdir -p backups
set -a && source .env && set +a
docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" | gzip > "backups/digiq-pre-update-$(date +%Y%m%d-%H%M%S).sql.gz"

# 2. Pull the latest code
git pull --ff-only

# 3. Rebuild and restart containers (Alembic migrations run automatically on backend startup)
docker compose up -d --build

# 4. Confirm all services are healthy
docker compose ps
docker compose logs --tail=50 backend
```

> **Note:** If you change `VITE_SITE_URL` or `BASE_PATH` in `.env`, rebuild the frontend image so Vite bakes the updated SEO tags, `sitemap.xml`, and `robots.txt` into the static bundle:
> ```bash
> docker compose up -d --build frontend
> ```

---

## 7. PostgreSQL Backup & Restore

### Create a Compressed Backup

```bash
cd /opt/digiq
mkdir -p backups
set -a && source .env && set +a
docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists \
  | gzip > "backups/digiq-$(date +%Y%m%d-%H%M%S).sql.gz"
```

### Restore from a Backup

Stop the backend briefly so no active connections or schedulers write during the restore:

```bash
cd /opt/digiq
set -a && source .env && set +a

docker compose stop backend
gunzip -c backups/digiq-YYYYMMDD-HHMMSS.sql.gz \
  | docker compose exec -T db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1
docker compose start backend
docker compose ps
```

### Optional: Automated Daily Backup via Cron

Run `crontab -e` and add a nightly 2:00 AM backup that retains the last 14 days:

```cron
0 2 * * * cd /opt/digiq && mkdir -p backups && /bin/bash -c 'set -a && source .env && set +a && docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists | gzip > "backups/digiq-$(date +\%Y\%m\%d-\%H\%M\%S).sql.gz"' && find /opt/digiq/backups -name "digiq-*.sql.gz" -mtime +14 -delete
```

---

## 8. Custom Domain & HTTPS (Host Nginx + Let's Encrypt Certbot)

For production, terminate TLS on the Ubuntu host using Nginx and Certbot, and bind the Docker `frontend` container to loopback only (`127.0.0.1:8088`).

### Step 1: Point DNS to Your VPS

Create an `A` record for your domain (for example, `app.yourdomain.com`) pointing to your VPS public IPv4 address.

### Step 2: Update `.env` for HTTPS and Loopback Binding

Edit `/opt/digiq/.env`:

```env
HTTP_BIND_ADDRESS=127.0.0.1
HTTP_PORT=8088
DIGIQ_COOKIE_SECURE=true
DIGIQ_PUBLIC_ORIGIN=https://app.yourdomain.com
DIGIQ_CORS_ORIGINS=https://app.yourdomain.com
VITE_SITE_URL=https://app.yourdomain.com
```

Rebuild and recreate the containers so the new port binding, cookie settings, and SEO URLs take effect:

```bash
cd /opt/digiq
docker compose up -d --build
```

### Step 3: Install Host Nginx & Certbot

```bash
sudo apt-get update
sudo apt-get install -y nginx certbot python3-certbot-nginx
```

### Step 4: Configure the Host Nginx Reverse Proxy

Create `/etc/nginx/sites-available/digiq`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name app.yourdomain.com;

    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:8088;
        proxy_http_version 1.1;

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;

        proxy_connect_timeout 10s;
        proxy_send_timeout 60s;
        proxy_read_timeout 60s;
    }
}
```

Enable the site and reload Nginx:

```bash
sudo ln -sf /etc/nginx/sites-available/digiq /etc/nginx/sites-enabled/digiq
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

### Step 5: Issue the Let's Encrypt TLS Certificate

```bash
sudo certbot --nginx -d app.yourdomain.com --redirect
```

Certbot automatically obtains the certificate, configures HTTPS with HTTP-to-HTTPS redirection, and enables automatic renewal. Verify renewal with:

```bash
sudo certbot renew --dry-run
```

Verify the live HTTPS deployment:

```bash
curl -fsS https://app.yourdomain.com/api/healthz
```

---

## 9. Troubleshooting

- **Login succeeds but immediately logs out / CSRF error:**
  Check `DIGIQ_COOKIE_SECURE` in `.env`. Use `false` for plain HTTP (`http://SERVER_IP`) and `true` only after HTTPS is enabled. Also verify `DIGIQ_CORS_ORIGINS` matches the exact browser origin (scheme + domain, no trailing slash).
- **Backend fails to start on database connection:**
  Verify `POSTGRES_PASSWORD` in `.env` does not contain unescaped URL-reserved characters (`@`, `:`, `/`, `?`, `#`). Check `docker compose logs db` and `docker compose logs backend`.
- **Check current Alembic migration version:**
  ```bash
  docker compose exec backend alembic current
  ```
- **Cleanly stop the stack (preserving database data):**
  ```bash
  docker compose down
  ```
  > Never pass `-v` (`docker compose down -v`) in production unless you intend to permanently erase the `postgres_data` volume.
