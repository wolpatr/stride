# Quick start

This guide covers hosting your own production instance of Stride with Docker Compose. You can run Stride without a domain and reverse proxy, but this guide assumes you will add both afterwards (see [Reverse proxy](reverse-proxy.md)). Stride runs on any machine that supports OCI containers. The Linux examples use Debian 13 (Debian 12 should also work).

## Prerequisites

* A domain name pointing to your external IP address.
* Firewall rules (and NAT, if you are on IPv4) that allow ports 80 and 443 to your server.
* A server with enough disk space for your activity files.
* A Linux distribution, or Windows with Docker Desktop ([Windows with Docker Desktop](#windows-with-docker-desktop)), that provides the `docker compose` CLI.

## Installing Docker

!!! note
    On older distributions (Ubuntu 22.04 and older) you need to add Docker's repository first, as described in the [Docker documentation](https://docs.docker.com/compose/install/linux/). This is not needed on Debian 13 or Ubuntu 24.04.

Install Docker:

```bash
sudo apt update -y
sudo apt install docker.io docker-compose -y
```

Confirm your user has the id 1000:

```bash
id
```

The container runs as a non-root user. The default container UID is 1000, matching the most common host user. If your host user has a different UID, use `user: '<UID>:<GID>'` in `docker-compose.yml` and ensure your bind-mounted directories are writable by that user.

## Create directory structure

Data is stored on the host under `/var/opt/stride/` by default. This location is controlled by the `LOCAL_PATH` variable in `.env` — uncomment it and set your own path if needed.

Create the required directories:

```bash
sudo mkdir -p /var/opt/stride/backend/{data,logs}
sudo chown -R 1000:1000 /var/opt/stride/backend
```

> **Note:** The `chown` above assumes your container UID is 1000 (default). If you use a different UID via `user:` in docker-compose, change the `chown` to match. When a bind-mount source is missing, Docker creates it as root: `backend/data`, `backend/logs` and any missing parent directories. Create `data` and `logs` on the host in advance, as above, so they are owned by the container user.

## Docker compose Deployment

In this example of setting up Stride, we will need two files. One `docker-compose.yml` and `.env`.

* docker-compose.yml tells your system how to set up the container, network and storage.
* .env holds our secrets and environment variables.

Splitting up the setup like this make it easy to handle updates to the containers, without touching the secrets and other variables.

### Creating the docker-compose and .env file

The example Compose file builds Stride from source, so clone the repository and copy the example files:

```bash
git clone https://github.com/wolpatr/stride.git /opt/stride
cd /var/opt/stride
cp /opt/stride/docker-compose.yml.example docker-compose.yml
cp /opt/stride/.env.example .env
```

Set `STRIDE_SOURCE_PATH=/opt/stride` in `.env` so Compose can find the build context, or run Compose from the repository checkout.

Now set the values in `.env` to match your environment. The data storage location is controlled by `LOCAL_PATH` — it is commented out by default and defaults to `/var/opt/stride`. Uncomment and change it if you need a different path.

The `DB_PASSWORD`, `POSTGRES_PASSWORD`, `SECRET_KEY` and `FERNET_KEY` values in `.env.example` are published, so anyone can read them. Replace each one with a value you generate yourself; Stride refuses to start while `DB_PASSWORD`, `SECRET_KEY` or `FERNET_KEY` is still the published example value, and `POSTGRES_PASSWORD` must match `DB_PASSWORD`.

Here is an explanation of what you can set in the `.env`:

Environment variable  | How to set it |
| --- | --- |
| LOCAL_PATH | Root directory for Docker volume mounts (activity files, images, logs, database data). Defaults to `/var/opt/stride`. Set to any absolute path. |
| DB_PASSWORD | Run `openssl rand -hex 32` on a terminal to get a secret, or use the [Secret Generators](../tools.md#secret-generators) tool. Do not keep the value from `.env.example`. |
| POSTGRES_PASSWORD | Set the same value as DB_PASSWORD.|
| SECRET_KEY | Run `openssl rand -hex 32` on a terminal to get a secret, or use the [Secret Generators](../tools.md#secret-generators) tool. Do not keep the value from `.env.example`. |
| FERNET_KEY | Run `openssl rand -base64 32 | tr '+/' '-_'` on a terminal to get a secret, or use the URL-safe base64 tool in the [Secret Generators](../tools.md#secret-generators). Do not keep the value from `.env.example`. |
| TZ | Timezone definition. Insert your timezone. List of available time zones [here](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones). Format `Europe/Lisbon` expected |
| STRIDE_HOST | https://stride.yourdomain.com |
| BEHIND_PROXY | Change to true if behind reverse proxy. Requires `TRUSTED_PROXIES`. |
| TRUSTED_PROXIES | Required when `BEHIND_PROXY` is `true`: the container refuses to start without it. Comma-separated IP addresses, CIDR ranges or hostnames of your reverse proxy, for example `caddy` or `10.0.0.5`. Never `*`. See [Advanced setup](advanced-setup.md#trusted_proxies-examples). |
| POSTGRES_DB | Postgres name for the database. |
| POSTGRES_USER | Postgres user for the database. |

**Please note:**

`POSTGRES_DB` and `POSTGRES_USER` are values for the database. If you change it from stride, you also need to set the environment variables for the app image. Please leave them as `stride` if you are unsure.

### Start the stack

It is finally time to start the stack!

```bash
cd /var/opt/stride
sudo docker compose up -d --build
```

Check the log output:

```bash
docker compose logs -f
```

If you do not get any errors, continue to next step.

#### SELinux on Fedora, RHEL, CentOS, and other enforcing distributions

On distributions with SELinux enforcing (check with `getenforce`), Docker bind-mounted directories inherit the host's SELinux context instead of the `container_file_t` context that containers require. This can cause permission errors like:

```
stride-postgres | mkdir: cannot create directory '/var/lib/postgresql/data/pgdata': Permission denied
```

The example `docker-compose.yml.example` includes the `:Z` flag on all bind-mounted volumes to handle this automatically. `:Z` (private) labels the volume so only the mounting container can access it, which fits postgres, the backend data and the logs, where a single container owns each volume.

> **Note for Debian, Ubuntu, and other non-SELinux distributions:** This flag is silently ignored by Docker and has no effect. No action is required on your part.

If you are using the provided docker-compose file as-is, the flag should resolve SELinux permission errors automatically. If you have customized your volume structure or added new bind-mounted volumes (for example a Redis volume when you scale out), you may need to apply the `container_file_t` context manually:

```bash
sudo chcon -Rt container_file_t <host_path>/postgres
sudo chcon -Rt container_file_t <host_path>/backend
```

Replace `<host_path>` with the actual path on your host machine (e.g., `/opt/stride`, `/var/opt/stride`, or a custom location you chose). The same principle applies to any bind-mounted volume that a container needs to write to.

After applying the context, restart the stack:

```bash
sudo docker compose up -d
```

> **Note:** The SELinux context persists across container restarts and updates. If you recreate or move the directories, you will need to reapply the context.

### Visit the site

* Open `http://<IP-OF-YOUR-SERVER>:8080` (unencrypted).
* You cannot log in yet, because `STRIDE_HOST` does not match this URL. Set up a [reverse proxy](reverse-proxy.md) next.

## Windows with Docker Desktop

Docker Desktop runs the same Compose stack on Windows. Install Docker Desktop, start it, and wait until `docker version` prints a `Server` section before building.

Clone the repository and copy the example files inside the checkout:

```powershell
Copy-Item .env.example .env
Copy-Item docker-compose.yml.example docker-compose.yml
```

Create the data directories and set `LOCAL_PATH` in `.env` to that absolute path. Forward slashes work in `.env`:

```powershell
New-Item -ItemType Directory -Force C:\stride-data\backend\data, C:\stride-data\backend\logs, C:\stride-data\postgres
# .env
# LOCAL_PATH=C:/stride-data
```

Replace `DB_PASSWORD`, `POSTGRES_PASSWORD`, `SECRET_KEY` and `FERNET_KEY` with generated values, as [the `.env` description](#creating-the-docker-compose-and-env-file) says. These PowerShell snippets print one value each:

```powershell
function New-HexSecret {
    $bytes = [byte[]]::new(32)
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
}
# DB_PASSWORD and POSTGRES_PASSWORD (use the same value for both)
New-HexSecret
# SECRET_KEY
New-HexSecret
# FERNET_KEY
$bytes = [byte[]]::new(32)
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_')
```

Set `STRIDE_HOST` to the LAN address the phone will use, for example `http://192.168.1.20:8080`. Get the Wi-Fi IPv4 address with `Get-NetIPAddress -AddressFamily IPv4` and set `ALLOWED_REDIRECT_URIS` only if you need a redirect other than the app's default callback.

Build and start the stack from the checkout, then check it on the LAN address:

```powershell
docker compose up -d --build
docker compose ps
curl.exe -f http://192.168.1.20:8080/api/v1/about
```

The phone must be on the same network and able to reach the published port 8080. If it cannot connect, allow Docker Desktop or the port through Windows Firewall for the network the PC is on; Windows may classify a new Wi-Fi network as `Public`. The bind mount is served by Docker Desktop, so the Linux `chown 1000:1000` step does not apply.

At a plain-http address a browser cannot keep you signed in: the server marks its refresh and SSO cookies `Secure`, so browsers refuse to store them over `http://` and a reload or SSO binding loses the session. Set up a [reverse proxy](reverse-proxy.md) with https for durable browser use. The phone app is unaffected because it receives its refresh token in the response body.

## First sign-in

A new installation has no account and no default password. The first time you open Stride in a browser, it shows an onboarding page where you create the first administrator:

1. Get the setup token from the server log. The token is the `setup_token` field of the log entry "First-run onboarding required: no account exists yet. Open Stride in a browser and enter the setup token":

    ```bash
    docker compose logs stride | grep setup_token
    ```

    On Windows PowerShell:

    ```powershell
    docker compose logs stride | Select-String setup_token
    ```

2. Open Stride at the address set in `STRIDE_HOST`.
3. Enter the setup token, then the name, username, email and password of the first administrator. The password must meet the [password rules](../features/accounts-and-sign-in.md#password-rules): by default at least 15 characters, and not a common password, the username or the email.
4. Submit the form. The administrator account is created and the onboarding page is closed for good. Sign in on the normal login page with the username and password you chose.

The setup token is valid for 24 hours and can be used once. Restarting the container prints a new one. The log entry is a warning, so it is not printed when `LOG_LEVEL` is set to `error` or `critical`; keep the default (`info`) until onboarding is done. If you run several web workers or replicas, each one prints its own token and any of them works, but only one onboarding can succeed.

Anyone who can reach a fresh instance before it is onboarded needs the setup token, so the token protects an exposed fresh install. Still, complete onboarding before you expose the instance publicly.

The token is written to the server log, so anyone who can read that log, including any service you ship logs to, can complete onboarding until the first administrator exists. Once that account exists, every setup token stops working, so a token left in old logs is harmless.

## Next steps

* [Reverse proxy](reverse-proxy.md): Caddy or Nginx Proxy Manager with a Let's Encrypt certificate.
* [Updates and backups](operations.md)
* [Advanced setup](advanced-setup.md): all environment variables.
* [Scaling and background jobs](scaling-and-background-jobs.md)
