param(
  [Parameter(Position = 0)]
  [ValidateSet('init', 'subir', 'atualizar', 'backup', 'restaurar', 'status', 'logs', 'parar')]
  [string]$Comando = 'status',
  [Parameter(Position = 1)]
  [string]$Alvo = ''
)

$ErrorActionPreference = 'Stop'
$Raiz = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ComposeFile = Join-Path $PSScriptRoot 'compose.servidor.yml'
$EnvFile = Join-Path $Raiz '.env'
$EnvExemplo = Join-Path $Raiz '.env.example'

function Assert-Ferramentas {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw 'Docker nao encontrado. Instale o Docker Desktop antes de continuar.'
  }
  docker info 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Docker nao esta rodando. Abra o Docker Desktop e tente novamente.' }
}

function Read-EnvMap {
  $map = @{}
  if (-not (Test-Path $EnvFile)) { return $map }
  foreach ($line in Get-Content $EnvFile) {
    if ($line -match '^\s*([^#=]+?)=(.*)$') {
      $map[$Matches[1].Trim()] = $Matches[2].Trim()
    }
  }
  return $map
}

function Ensure-Env {
  if (-not (Test-Path $EnvFile)) {
    Copy-Item $EnvExemplo $EnvFile
    $bytes = New-Object byte[] 48
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $jwt = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    $txt = Get-Content $EnvFile -Raw
    $txt = $txt -replace '(?m)^JWT_SECRET=.*$', "JWT_SECRET=$jwt"
    $txt = $txt -replace '(?m)^TRUST_PROXY=.*$', 'TRUST_PROXY=2'
    if ($txt -notmatch '(?m)^TRUST_PROXY=') { $txt += "`nTRUST_PROXY=2`n" }
    [System.IO.File]::WriteAllText($EnvFile, $txt, [System.Text.UTF8Encoding]::new($false))
    Write-Host "[ok] .env criado com JWT_SECRET gerado automaticamente." -ForegroundColor Green
  }
  $envMap = Read-EnvMap
  $faltam = @()
  if (-not $envMap['JWT_SECRET'] -or $envMap['JWT_SECRET'].Length -lt 32) { $faltam += 'JWT_SECRET (>= 32 chars)' }
  if (-not $envMap['CLOUDFLARE_TUNNEL_TOKEN']) { $faltam += 'CLOUDFLARE_TUNNEL_TOKEN' }
  if (-not $envMap['APP_URL'] -or $envMap['APP_URL'] -match '^http://localhost') { $faltam += 'APP_URL (ex.: https://app.seudominio.com.br)' }
  if ($faltam.Count -gt 0) {
    Write-Host "`n[atencao] Preencha no .env antes de subir:" -ForegroundColor Yellow
    $faltam | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
    return $false
  }
  if (-not $envMap['SMTP_HOST']) {
    Write-Host "[aviso] SMTP_HOST vazio: os codigos de login sairao apenas nos logs (docker compose logs app)." -ForegroundColor Yellow
  }
  return $true
}

function Invoke-Compose([string[]]$ArgsList) {
  & docker compose --env-file $EnvFile -f $ComposeFile @ArgsList
  if ($LASTEXITCODE -ne 0) { throw "Falha ao executar docker compose ($($ArgsList -join ' '))." }
}

Push-Location $Raiz
try {
  Assert-Ferramentas

  switch ($Comando) {
    'init' {
      $ok = Ensure-Env
      if ($ok) { Write-Host "[ok] .env validado. Rode: .\deploy\servidor.ps1 subir" -ForegroundColor Green }
    }
    'subir' {
      if (-not (Ensure-Env)) { exit 1 }
      $envMap = Read-EnvMap
      $webPort = if ($envMap['WEB_PORT']) { $envMap['WEB_PORT'] } else { '3000' }
      Invoke-Compose @('up', '-d', '--build', '--remove-orphans')
      for ($i = 0; $i -lt 20; $i++) {
        try {
          $r = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$webPort/api/v1/health" -TimeoutSec 3
          if ($r.StatusCode -eq 200) {
            Write-Host "`n[ok] Servidor no ar em http://127.0.0.1:$webPort e via Cloudflare Tunnel ($($envMap['APP_URL']))." -ForegroundColor Green
            break
          }
        } catch {}
        Start-Sleep -Seconds 2
      }
      Invoke-Compose @('ps')
    }
    'backup' {
      $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
      $dest = Join-Path $Raiz "backups\$stamp"
      New-Item -ItemType Directory -Force -Path $dest | Out-Null
      Write-Host "Gerando backup do PostgreSQL..."
      $dumpFile = Join-Path $dest 'helpconcurso.dump'
      Invoke-Compose @('exec', '-T', 'db', 'pg_dump', '-U', 'helpconcurso', '-Fc', 'helpconcurso', '-f', '/tmp/helpconcurso.dump')
      Invoke-Compose @('cp', 'db:/tmp/helpconcurso.dump', $dumpFile)
      Invoke-Compose @('exec', '-T', 'db', 'rm', '-f', '/tmp/helpconcurso.dump')
      $s3Dir = Join-Path $Raiz 'data\seaweedfs'
      if (Test-Path $s3Dir) {
        Write-Host "Compactando arquivos S3 (SeaweedFS)..."
        tar -czf (Join-Path $dest 'seaweedfs.tar.gz') -C (Join-Path $Raiz 'data') seaweedfs
      }
      Write-Host "[ok] Backup salvo em: $dest" -ForegroundColor Green
      Write-Host "Para migrar de PC, copie essa pasta + o arquivo .env para o notebook novo." -ForegroundColor Cyan
    }
    'restaurar' {
      if (-not $Alvo -or -not (Test-Path $Alvo)) { throw 'Informe a pasta do backup. Ex.: .\deploy\servidor.ps1 restaurar backups\20261130-213000' }
      $dump = Join-Path $Alvo 'helpconcurso.dump'
      $s3Tar = Join-Path $Alvo 'seaweedfs.tar.gz'
      if (-not (Test-Path $dump)) { throw "Arquivo nao encontrado: $dump" }
      Invoke-Compose @('stop', 'app', 'worker', 'web', 'cloudflared')
      Invoke-Compose @('up', '-d', 'db')
      for ($i = 0; $i -lt 15; $i++) {
        & docker compose --env-file $EnvFile -f $ComposeFile exec -T db pg_isready -U helpconcurso 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) { break }
        Start-Sleep -Seconds 1
      }
      Write-Host "Restaurando banco de dados..."
      Invoke-Compose @('cp', $dump, 'db:/tmp/helpconcurso.dump')
      Invoke-Compose @('exec', '-T', 'db', 'pg_restore', '-U', 'helpconcurso', '-d', 'helpconcurso', '--clean', '--if-exists', '--no-owner', '/tmp/helpconcurso.dump')
      Invoke-Compose @('exec', '-T', 'db', 'rm', '-f', '/tmp/helpconcurso.dump')
      if (Test-Path $s3Tar) {
        Write-Host "Restaurando arquivos S3..."
        New-Item -ItemType Directory -Force -Path (Join-Path $Raiz 'data') | Out-Null
        tar -xzf $s3Tar -C (Join-Path $Raiz 'data')
      }
      Write-Host "[ok] Dados restaurados. Agora rode: .\deploy\servidor.ps1 subir" -ForegroundColor Green
    }
    'atualizar' {
      & $PSCommandPath backup
      git pull --ff-only
      & $PSCommandPath subir
      docker image prune -f | Out-Null
    }
    'status' {
      Invoke-Compose @('ps')
      $envMap = Read-EnvMap
      $webPort = if ($envMap['WEB_PORT']) { $envMap['WEB_PORT'] } else { '3000' }
      try {
        $r = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$webPort/api/v1/health" -TimeoutSec 3
        Write-Host "Health local: $($r.Content)" -ForegroundColor Green
      } catch {
        Write-Host "Health local indisponivel em http://127.0.0.1:$webPort/api/v1/health" -ForegroundColor Yellow
      }
    }
    'logs' {
      if ($Alvo) { Invoke-Compose @('logs', '--tail', '120', '-f', $Alvo) }
      else { Invoke-Compose @('logs', '--tail', '80', '-f') }
    }
    'parar' {
      Invoke-Compose @('down')
    }
  }
} finally {
  Pop-Location
}
