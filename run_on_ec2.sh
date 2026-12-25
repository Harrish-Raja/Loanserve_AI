#!/usr/bin/env bash
# =============================================================================
# LoanServe: install Docker on an EC2 instance, build the image and run it.
#
#   bash run_on_ec2.sh          (from the project folder on the instance)
#
# Works on Ubuntu 22.04/24.04 and Amazon Linux 2023. Safe to re-run: it rebuilds the
# image and replaces the container, keeping .env and the saved data.
#
# Optional variables, saved in .env: API_PORT (8000), API_BIND (0.0.0.0),
# GEMINI_API_KEY, GEMINI_MODEL. The API itself works without a Gemini key.
#
# Instance: t3.large recommended, 25 GB+ disk. Allow inbound TCP 8000 from your own
# IP address only: anyone who can reach the API can sign up as an administrator.
# =============================================================================
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
CONTAINER="loanserve"
COMPOSE_VERSION="v2.29.7"

log()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"

# ----------------------------------------------------------------- 1. Docker
install_docker() {
    . /etc/os-release
    case "$ID" in
        ubuntu|debian)
            log "Installing Docker (apt, $PRETTY_NAME)"
            $SUDO apt-get update -y
            $SUDO apt-get install -y ca-certificates curl
            curl -fsSL https://get.docker.com | $SUDO sh      # includes the Compose plugin
            ;;
        amzn|rhel|centos|fedora|rocky|almalinux)
            log "Installing Docker (dnf/yum, $PRETTY_NAME)"
            if command -v dnf >/dev/null 2>&1; then PM=dnf; else PM=yum; fi
            $SUDO $PM install -y docker curl-minimal 2>/dev/null || $SUDO $PM install -y docker curl
            ;;
        *) die "Unsupported OS '$ID'. Install Docker yourself, then re-run." ;;
    esac
}

if ! command -v docker >/dev/null 2>&1; then
    install_docker
else
    log "Docker already installed: $(docker --version)"
fi

if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
    $SUDO systemctl enable --now docker >/dev/null
fi

# Use sudo for docker until this user's group membership takes effect (next login).
if docker info >/dev/null 2>&1; then
    DOCKER="docker"
else
    $SUDO usermod -aG docker "$(id -un)" 2>/dev/null || true
    DOCKER="$SUDO docker"
    $DOCKER info >/dev/null 2>&1 || die "Docker daemon is not running."
fi

# Compose plugin (Amazon Linux's docker package does not ship it).
if ! $DOCKER compose version >/dev/null 2>&1; then
    log "Installing the Docker Compose plugin ($COMPOSE_VERSION)"
    ARCH="$(uname -m)"; [ "$ARCH" = "arm64" ] && ARCH="aarch64"
    $SUDO mkdir -p /usr/local/lib/docker/cli-plugins
    $SUDO curl -fsSL -o /usr/local/lib/docker/cli-plugins/docker-compose \
        "https://github.com/docker/compose/releases/download/${COMPOSE_VERSION}/docker-compose-linux-${ARCH}"
    $SUDO chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
    $DOCKER compose version >/dev/null 2>&1 || die "Docker Compose plugin did not install."
fi
log "$($DOCKER compose version)"

# ----------------------------------------------------------------- 2. swap
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
add_swap() {
    $SUDO fallocate -l 4G /swapfile 2>/dev/null || $SUDO dd if=/dev/zero of=/swapfile bs=1M count=4096
    $SUDO chmod 600 /swapfile
    $SUDO mkswap /swapfile >/dev/null
    $SUDO swapon /swapfile
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | $SUDO tee -a /etc/fstab >/dev/null
}
if [ "$MEM_MB" -lt 6000 ] && ! swapon --show 2>/dev/null | grep -q .; then
    log "Only ${MEM_MB} MB RAM: adding a 4 GB swap file"
    add_swap 2>/dev/null || echo "Could not add swap (continuing; it may run out of memory)."
fi

FREE_GB=$(df -Pk "$HOME" | awk 'NR==2 {print int($4/1024/1024)}')
[ "$FREE_GB" -ge 10 ] || die "Only ${FREE_GB} GB free disk; the image needs ~10 GB to build. Grow the EBS volume."

# ----------------------------------------------------------------- 3. .env
[ -f Dockerfile ] && [ -f artifacts/champion.pkl ] && [ -f database/loanserve.db ] \
    || die "Run this from the complete LoanServe project folder."

env_value() { if [ -f .env ]; then sed -n "s/^$1=//p" .env | tail -1 | tr -d '\r'; fi; }
API_PORT="${API_PORT:-$(env_value API_PORT)}";             API_PORT="${API_PORT:-8000}"
API_BIND="${API_BIND:-$(env_value API_BIND)}";             API_BIND="${API_BIND:-0.0.0.0}"
GEMINI_API_KEY="${GEMINI_API_KEY:-$(env_value GEMINI_API_KEY)}"
GEMINI_MODEL="${GEMINI_MODEL:-$(env_value GEMINI_MODEL)}"
JWT_SECRET="$(env_value LOANSERVE_JWT_SECRET)"
if [ "${#JWT_SECRET}" -lt 32 ]; then
    log "Generating a private token-signing key"
    JWT_SECRET="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
fi
umask 077
cat > .env <<ENVFILE
LOANSERVE_JWT_SECRET=${JWT_SECRET}
API_PORT=${API_PORT}
API_BIND=${API_BIND}
GEMINI_API_KEY=${GEMINI_API_KEY}
GEMINI_MODEL=${GEMINI_MODEL}
ENVFILE
chmod 600 .env
umask 022

# ----------------------------------------------------------------- 4. build + run
log "Building the image (Python packages and embedding model: ~5-10 min the first time)"
$DOCKER compose build
log "Starting LoanServe"
$DOCKER compose up -d --no-build --force-recreate

# ----------------------------------------------------------------- 5. wait
printf 'Waiting for the API'
STATUS="starting"
for _ in $(seq 1 60); do
    STATUS="$($DOCKER inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo gone)"
    [ "$STATUS" = "healthy" ] && break
    if [ "$($DOCKER inspect -f '{{.State.Status}}' "$CONTAINER" 2>/dev/null || echo gone)" != "running" ]; then
        echo; $DOCKER compose logs --tail 40; die "The container stopped. Its logs are above."
    fi
    printf '.'; sleep 5
done
echo
[ "$STATUS" = "healthy" ] || { $DOCKER compose logs --tail 40; die "Not healthy after 5 minutes."; }

# Public address from instance metadata (IMDSv2), falling back to the local IP.
TOKEN="$(curl -s -m 2 -X PUT http://169.254.169.254/latest/api/token \
    -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' || true)"
PUBLIC_IP="$(curl -sf -m 2 -H "X-aws-ec2-metadata-token: $TOKEN" \
    http://169.254.169.254/latest/meta-data/public-ipv4 || true)"
[ -n "$PUBLIC_IP" ] || PUBLIC_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"

log "LoanServe is running"
cat <<SUMMARY
  Web page: http://${PUBLIC_IP}:${API_PORT}/
  Swagger : http://${PUBLIC_IP}:${API_PORT}/docs
  Health  : http://${PUBLIC_IP}:${API_PORT}/health
  Logs    : $DOCKER compose logs -f
  Stop    : $DOCKER compose down
  Start   : $DOCKER compose up -d

  The security group must allow inbound TCP ${API_PORT} from your IP address.
SUMMARY
