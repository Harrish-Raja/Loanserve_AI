# Runs LoanServe on this Windows PC (no Docker): http://127.0.0.1:8000/
#   powershell -ExecutionPolicy Bypass -File run_local.ps1
# Saved applications and logs go in .\state. Ctrl+C stops it. Set $env:PORT to change the port.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$python = '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { python -m venv .venv }
& $python -c "import fastapi, uvicorn, chromadb, sklearn, sentence_transformers"
if ($LASTEXITCODE -ne 0) {
    & $python -m pip install -r requirements.txt -c constraints.txt
    if ($LASTEXITCODE -ne 0) { throw 'Installing the requirements failed.' }
}
New-Item -ItemType Directory -Force state\logs | Out-Null
# A fresh signing key each run: log in again after a restart.
$env:LOANSERVE_JWT_SECRET = & $python -c "import secrets; print(secrets.token_hex(32))"
$env:LOANSERVE_DATABASE_URL = 'sqlite:///state/api.db'
$env:LOANSERVE_CHECKPOINTS = 'state/assistant_threads.sqlite'
$env:LOANSERVE_AUDIT_LOG = 'state/logs/audit.log'
$env:LOANSERVE_REQUEST_LOG = 'state/logs/request.log'
$env:HOST = '127.0.0.1'
& $python serve.py
