# Run from the repository root in PowerShell.
$ErrorActionPreference = 'Stop'
$dir = Join-Path (Get-Location) '.famila/codex-https'
$openssl = (Get-Command openssl -ErrorAction SilentlyContinue).Source
if (-not $openssl) {
    $gitDir = Split-Path (Split-Path (Get-Command git).Source)
    $openssl = Join-Path $gitDir 'usr/bin/openssl.exe'
}
function Invoke-OpenSsl {
    & $openssl @args
    if ($LASTEXITCODE -ne 0) { throw 'OpenSSL failed' }
}
New-Item -ItemType Directory -Force -Path $dir | Out-Null
foreach ($file in 'client-ca.key','client-ca.crt','client.key','client.crt') {
    if (Test-Path (Join-Path $dir $file)) { throw "Certificate material already exists in $dir. Reuse it or choose a new identity explicitly." }
}
Push-Location $dir
try {
    Invoke-OpenSsl req -x509 -newkey rsa:3072 -nodes -days 730 -subj '/CN=Famila test client CA' -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout client-ca.key -out client-ca.crt
    Invoke-OpenSsl req -new -newkey rsa:2048 -nodes -subj '/CN=Famila Windows test client' -keyout client.key -out client.csr
    @('basicConstraints=critical,CA:FALSE','keyUsage=critical,digitalSignature','extendedKeyUsage=clientAuth','authorityKeyIdentifier=keyid','subjectKeyIdentifier=hash') | Set-Content client.ext -Encoding ascii
    Invoke-OpenSsl x509 -req -in client.csr -CA client-ca.crt -CAkey client-ca.key -CAcreateserial -days 365 -extfile client.ext -out client.crt
    Invoke-OpenSsl verify -purpose sslclient -CAfile client-ca.crt client.crt
} finally { Pop-Location }
