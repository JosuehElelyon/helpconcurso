# HelpConcurso como Servidor Dedicado (Notebook + Docker + Cloudflare Tunnel)

Estrutura portátil para subir em **qualquer PC ou notebook** (Linux ou Windows) com poucos comandos, sem abrir portas no roteador e com HTTPS automático via Cloudflare.

---

## 1. Preparar a Cloudflare (1 vez só)

1. Acesse o painel da Cloudflare → **Zero Trust → Networks → Tunnels → Create a tunnel** (`Cloudflared`).
2. Copie o **Token** do túnel.
3. Em **Public Hostname**, crie a rota do seu domínio apontando para:
   - **Type:** `HTTP`
   - **URL:** `web:80` *(Nginx interno já entrega o front comprimido em Gzip e repassa `/api` para a API)*

---

## 2. Subir no notebook novo (3 comandos)

**Linux (Ubuntu / Debian recomendado para ficar 24/7):**
```bash
git clone https://github.com/JosuehElelyon/helpconcurso.git && cd helpconcurso
chmod +x deploy/servidor.sh && ./deploy/servidor.sh init
# Edite o .env preenchendo APP_URL, CLOUDFLARE_TUNNEL_TOKEN, ADMIN_EMAILS, IA e SMTP
./deploy/servidor.sh subir
```

**Windows (Docker Desktop):**
```powershell
git clone https://github.com/JosuehElelyon/helpconcurso.git; cd helpconcurso
.\deploy\servidor.ps1 init
# Edite o .env preenchendo APP_URL, CLOUDFLARE_TUNNEL_TOKEN, ADMIN_EMAILS, IA e SMTP
.\deploy\servidor.ps1 subir
```

---

## 3. Migrar os dados do PC atual para o notebook

1. **No PC atual** (gera banco compactado + arquivos do SeaweedFS em `backups/<data>`):
   ```powershell
   .\deploy\servidor.ps1 backup
   ```
2. **Copie para o notebook novo** (pen-drive ou rede):
   - o arquivo `.env`
   - a pasta `backups/<data>/`
3. **No notebook novo** (restaura banco + arquivos e coloca no ar):
   ```bash
   ./deploy/servidor.sh restaurar backups/<data>
   ./deploy/servidor.sh subir
   ```

---

## 4. Comandos do dia a dia

| Ação | Windows | Linux |
|---|---|---|
| Subir tudo | `.\deploy\servidor.ps1 subir` | `./deploy/servidor.sh subir` |
| Backup | `.\deploy\servidor.ps1 backup` | `./deploy/servidor.sh backup` |
| Atualizar código (`git pull` + backup + rebuild) | `.\deploy\servidor.ps1 atualizar` | `./deploy/servidor.sh atualizar` |
| Ver status e health | `.\deploy\servidor.ps1 status` | `./deploy/servidor.sh status` |
| Ver logs (`app`, `worker`, `cloudflared`...) | `.\deploy\servidor.ps1 logs app` | `./deploy/servidor.sh logs app` |
| Parar servidor | `.\deploy\servidor.ps1 parar` | `./deploy/servidor.sh parar` |

---

## 5. Checklist do notebook 24/7

- **Energia:** desativar suspensão ao fechar a tampa (`Não fazer nada` na tomada; no Ubuntu Server ajustar `HandleLidSwitch=ignore` em `/etc/systemd/logind.conf`).
- **Início automático:** ligar o serviço do Docker no boot (`restart: unless-stopped` já sobe todos os containers automaticamente após queda de energia).
- **Segurança:** `deploy/compose.servidor.yml` expõe portas apenas em `127.0.0.1` — ninguém da rede Wi-Fi local acessa o banco/S3 diretamente; todo tráfego externo passa pelo `cloudflared`.
- **Logs limitados:** rotação configurada (`20 MB × 5` por container) para não lotar o SSD do notebook.
- **Variáveis de ambiente:** confira `TRUST_PROXY=2` (Cloudflare Tunnel → Nginx → API) e `APP_URL=https://seu-dominio`.
