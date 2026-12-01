#!/usr/bin/env bash
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$RAIZ/deploy/compose.servidor.yml"
ENV_FILE="$RAIZ/.env"
ENV_EXEMPLO="$RAIZ/.env.example"

cd "$RAIZ"

cmd="${1:-status}"
alvo="${2:-}"

check_deps() {
  command -v docker >/dev/null 2>&1 || { echo "Docker nÃ£o encontrado. Instale o Docker Engine + Compose." >&2; exit 1; }
  docker info >/dev/null 2>&1 || { echo "Docker nÃ£o estÃ¡ rodando ou usuÃ¡rio sem permissÃ£o (use sudo ou grupo docker)." >&2; exit 1; }
}

env_val() {
  local key="$1"
  grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | head -n1 | cut -d= -f2- | tr -d '\r' || true
}

ensure_env() {
  if [ ! -f "$ENV_FILE" ]; then
    cp "$ENV_EXEMPLO" "$ENV_FILE"
    local jwt
    jwt="$(openssl rand -hex 48 2>/dev/null || node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")"
    sed -i.bak "s|^JWT_SECRET=.*|JWT_SECRET=${jwt}|" "$ENV_FILE" && rm -f "${ENV_FILE}.bak"
    if grep -qE '^#?\s*TRUST_PROXY=' "$ENV_FILE"; then
      sed -i.bak "s|^#\?\s*TRUST_PROXY=.*|TRUST_PROXY=2|" "$ENV_FILE" && rm -f "${ENV_FILE}.bak"
    else
      echo "TRUST_PROXY=2" >> "$ENV_FILE"
    fi
    echo "[ok] .env criado com JWT_SECRET gerado automaticamente."
  fi

  local jwt token app_url smtp faltam=()
  jwt="$(env_val JWT_SECRET)"
  token="$(env_val CLOUDFLARE_TUNNEL_TOKEN)"
  app_url="$(env_val APP_URL)"
  smtp="$(env_val SMTP_HOST)"

  [ "${#jwt}" -ge 32 ] || faltam+=("JWT_SECRET (>= 32 caracteres)")
  [ -n "$token" ] || faltam+=("CLOUDFLARE_TUNNEL_TOKEN")
  if [ -z "$app_url" ] || [[ "$app_url" == http://localhost* ]]; then
    faltam+=("APP_URL (ex.: https://app.seudominio.com.br)")
  fi

  if [ "${#faltam[@]}" -gt 0 ]; then
    echo "[atencao] Preencha no .env antes de subir:"
    for item in "${faltam[@]}"; do echo "  - $item"; done
    return 1
  fi
  [ -n "$smtp" ] || echo "[aviso] SMTP_HOST vazio: os cÃ³digos de login sairÃ£o nos logs (./deploy/servidor.sh logs app)."
  return 0
}

dc() {
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
}

check_deps

case "$cmd" in
  init)
    ensure_env && echo "[ok] .env pronto. Rode: ./deploy/servidor.sh subir"
    ;;
  subir)
    ensure_env
    web_port="$(env_val WEB_PORT)"; web_port="${web_port:-3000}"
    dc up -d --build --remove-orphans
    for _ in $(seq 1 20); do
      if curl -fsS "http://127.0.0.1:${web_port}/api/v1/health" >/dev/null 2>&1; then
        echo "[ok] Servidor no ar em http://127.0.0.1:${web_port} e via Cloudflare Tunnel ($(env_val APP_URL))."
        break
      fi
      sleep 2
    done
    dc ps
    ;;
  backup)
    stamp="$(date +%Y%m%d-%H%M%S)"
    dest="$RAIZ/backups/$stamp"
    mkdir -p "$dest"
    echo "Gerando backup do PostgreSQL..."
    dc exec -T db pg_dump -U helpconcurso -Fc helpconcurso > "$dest/helpconcurso.dump"
    if [ -d "$RAIZ/data/seaweedfs" ]; then
      echo "Compactando arquivos S3 (SeaweedFS)..."
      tar -czf "$dest/seaweedfs.tar.gz" -C "$RAIZ/data" seaweedfs
    fi
    echo "[ok] Backup salvo em: $dest"
    echo "Para migrar de PC, copie essa pasta + o arquivo .env para o novo notebook."
    ;;
  restaurar)
    [ -n "$alvo" ] && [ -d "$alvo" ] || { echo "Informe a pasta do backup. Ex.: ./deploy/servidor.sh restaurar backups/20261130-213000" >&2; exit 1; }
    [ -f "$alvo/helpconcurso.dump" ] || { echo "Arquivo nÃ£o encontrado: $alvo/helpconcurso.dump" >&2; exit 1; }
    dc stop app worker web cloudflared || true
    dc up -d db
    for _ in $(seq 1 15); do
      dc exec -T db pg_isready -U helpconcurso >/dev/null 2>&1 && break
      sleep 1
    done
    echo "Restaurando banco de dados..."
    dc exec -T db pg_restore -U helpconcurso -d helpconcurso --clean --if-exists --no-owner < "$alvo/helpconcurso.dump"
    if [ -f "$alvo/seaweedfs.tar.gz" ]; then
      echo "Restaurando arquivos S3..."
      mkdir -p "$RAIZ/data"
      tar -xzf "$alvo/seaweedfs.tar.gz" -C "$RAIZ/data"
    fi
    echo "[ok] Dados restaurados. Agora rode: ./deploy/servidor.sh subir"
    ;;
  atualizar)
    "$0" backup
    git pull --ff-only
    "$0" subir
    docker image prune -f >/dev/null || true
    ;;
  status)
    dc ps
    web_port="$(env_val WEB_PORT)"; web_port="${web_port:-3000}"
    curl -fsS "http://127.0.0.1:${web_port}/api/v1/health" && echo || echo "Health local indisponÃ­vel em http://127.0.0.1:${web_port}/api/v1/health"
    ;;
  logs)
    if [ -n "$alvo" ]; then dc logs --tail 120 -f "$alvo"; else dc logs --tail 80 -f; fi
    ;;
  parar)
    dc down
    ;;
  *)
    echo "Uso: $0 {init|subir|atualizar|backup|restaurar <pasta>|status|logs [servico]|parar}" >&2
    exit 1
    ;;
esac
