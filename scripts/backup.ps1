param(
  [string]$BackupRoot = ''
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $BackupRoot) { $BackupRoot = Join-Path $projectRoot 'backups' }
if (-not [System.IO.Path]::IsPathRooted($BackupRoot)) { $BackupRoot = Join-Path $projectRoot $BackupRoot }

$apiListeners = @(Get-NetTCPConnection -State Listen -LocalPort 3001 -ErrorAction SilentlyContinue)
if ($apiListeners.Count -gt 0) {
  throw 'Detén la API con Ctrl + C antes del respaldo. Así se mantiene coordinada la copia de PostgreSQL y de los libros.'
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$id = [guid]::NewGuid().ToString('N')
$stagingPath = Join-Path $BackupRoot ".incomplete-$stamp-$id"
$finalPath = Join-Path $BackupRoot "$stamp-$id"
$containerDumpPath = "/tmp/biblioteca-$id.dump"
$temporaryDumpCreated = $false

New-Item -ItemType Directory -Path $stagingPath -Force | Out-Null

try {
  Push-Location $projectRoot
  try {
    $dumpCommand = 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom -f "' + $containerDumpPath + '" && pg_restore --list "' + $containerDumpPath + '" >/dev/null'
    & docker compose exec -T postgres sh -lc $dumpCommand
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo crear o comprobar el volcado de PostgreSQL. Confirma que el servicio postgres está activo.' }
    $temporaryDumpCreated = $true

    $databaseFile = Join-Path $stagingPath 'database.dump'
    & docker compose cp "postgres:$containerDumpPath" $databaseFile
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo copiar el volcado desde PostgreSQL.' }
    if (-not (Test-Path -LiteralPath $databaseFile) -or (Get-Item -LiteralPath $databaseFile).Length -eq 0) {
      throw 'El volcado de PostgreSQL está vacío.'
    }

    $booksPath = Join-Path $projectRoot 'storage/books'
    if (-not (Test-Path -LiteralPath $booksPath -PathType Container)) { throw 'No se encontró storage/books.' }
    $bookFiles = @(Get-ChildItem -LiteralPath $booksPath -File)
    $bookBytes = [long]0
    foreach ($bookFile in $bookFiles) {
      if ($bookFile.Name -notmatch '^[a-f0-9-]{36}$') { throw "Nombre de archivo inesperado en storage/books: $($bookFile.Name)" }
      $bookBytes += $bookFile.Length
    }

    $booksArchive = Join-Path $stagingPath 'books.zip'
    $zipStream = [System.IO.File]::Open($booksArchive, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    try {
      $archive = [System.IO.Compression.ZipArchive]::new($zipStream, [System.IO.Compression.ZipArchiveMode]::Create, $false)
      try {
        foreach ($bookFile in $bookFiles) {
          [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $bookFile.FullName, $bookFile.Name, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
      } finally { $archive.Dispose() }
    } finally { $zipStream.Dispose() }

    $manifest = [ordered]@{
      formatVersion = 1
      createdAtUtc = [DateTime]::UtcNow.ToString('o')
      databaseDump = [ordered]@{ file = 'database.dump'; sha256 = (Get-FileHash -LiteralPath $databaseFile -Algorithm SHA256).Hash.ToLowerInvariant() }
      booksArchive = [ordered]@{ file = 'books.zip'; sha256 = (Get-FileHash -LiteralPath $booksArchive -Algorithm SHA256).Hash.ToLowerInvariant() }
      bookCount = $bookFiles.Count
      bookBytes = $bookBytes
    }
    $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $stagingPath 'manifest.json') -Encoding utf8

    [System.IO.Directory]::Move($stagingPath, $finalPath)
    Write-Host "Respaldo creado en: $finalPath"
    Write-Host "Libros incluidos: $($bookFiles.Count) ($bookBytes bytes)."
    Write-Output $finalPath
  } finally { Pop-Location }
} finally {
  if ($temporaryDumpCreated) {
    Push-Location $projectRoot
    try { & docker compose exec -T postgres rm -f $containerDumpPath 2>$null | Out-Null } catch { }
    finally { Pop-Location }
  }
  if (Test-Path -LiteralPath $stagingPath -PathType Container) { Remove-Item -LiteralPath $stagingPath -Recurse -Force }
}
