param(
  [Parameter(Mandatory = $true)]
  [string]$BackupPath,
  [switch]$ConfirmRestore
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not [System.IO.Path]::IsPathRooted($BackupPath)) { $BackupPath = Join-Path $projectRoot $BackupPath }
$BackupPath = (Resolve-Path -LiteralPath $BackupPath -ErrorAction Stop).Path

if (-not $ConfirmRestore) { throw 'Para continuar, añade -ConfirmRestore. La restauración reemplaza la base de datos y los libros actuales.' }
$apiListeners = @(Get-NetTCPConnection -State Listen -LocalPort 3001 -ErrorAction SilentlyContinue)
if ($apiListeners.Count -gt 0) { throw 'Detén la API con Ctrl + C antes de restaurar.' }

$manifestPath = Join-Path $BackupPath 'manifest.json'
$databaseFile = Join-Path $BackupPath 'database.dump'
$booksArchivePath = Join-Path $BackupPath 'books.zip'
foreach ($requiredFile in @($manifestPath, $databaseFile, $booksArchivePath)) {
  if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) { throw "Falta un archivo del respaldo: $requiredFile" }
}
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$expectedBookCount = 0
$expectedBookBytes = [long]0
if ($manifest.formatVersion -ne 1 -or $manifest.databaseDump.file -ne 'database.dump' -or $manifest.booksArchive.file -ne 'books.zip' -or
    -not [int]::TryParse([string]$manifest.bookCount, [ref]$expectedBookCount) -or $expectedBookCount -lt 0 -or
    -not [long]::TryParse([string]$manifest.bookBytes, [ref]$expectedBookBytes) -or $expectedBookBytes -lt 0) {
  throw 'El manifiesto del respaldo no tiene un formato compatible.'
}
foreach ($item in @(@{ Path = $databaseFile; Expected = $manifest.databaseDump.sha256 }, @{ Path = $booksArchivePath; Expected = $manifest.booksArchive.sha256 })) {
  $actualHash = (Get-FileHash -LiteralPath $item.Path -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $item.Expected) { throw "La huella SHA-256 no coincide para $([System.IO.Path]::GetFileName($item.Path)). No se aplicó el respaldo." }
}

Add-Type -AssemblyName System.IO.Compression
$storageRoot = Join-Path $projectRoot 'storage'
$booksPath = Join-Path $storageRoot 'books'
$stagingBooks = Join-Path $storageRoot ('.restore-' + [guid]::NewGuid().ToString('N'))
$oldBooks = Join-Path $storageRoot ('.before-restore-' + [guid]::NewGuid().ToString('N'))
$containerDumpPath = "/tmp/biblioteca-restore-$([guid]::NewGuid().ToString('N')).dump"
$containerDumpCopied = $false
$swappedBooks = $false
$databaseRestored = $false
$newArchive = $null
$zipStream = $null

try {
  [System.IO.Directory]::CreateDirectory($stagingBooks) | Out-Null
  $zipStream = [System.IO.File]::OpenRead($booksArchivePath)
  $newArchive = [System.IO.Compression.ZipArchive]::new($zipStream, [System.IO.Compression.ZipArchiveMode]::Read, $false)
  $totalBytes = [long]0
  $seenNames = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
  foreach ($entry in $newArchive.Entries) {
    $bookId = [guid]::Empty
    if ($entry.FullName -match '[\\/]' -or -not [guid]::TryParse($entry.FullName, [ref]$bookId) -or $bookId.ToString() -ne $entry.FullName -or
        -not $seenNames.Add($entry.FullName) -or $entry.Length -le 0 -or $entry.Length -gt 50000000) {
      throw 'El ZIP contiene un nombre de libro, tamaño o entrada no válido. No se aplicó el respaldo.'
    }
    $totalBytes += $entry.Length
    if ($totalBytes -gt 100000000000) { throw 'El contenido del respaldo supera el límite de seguridad para restaurar.' }
    $target = Join-Path $stagingBooks $entry.FullName
    $sourceStream = $entry.Open()
    $targetStream = [System.IO.File]::Open($target, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    try { $sourceStream.CopyTo($targetStream) } finally { $targetStream.Dispose(); $sourceStream.Dispose() }
  }
  if ($seenNames.Count -ne $expectedBookCount -or $totalBytes -ne $expectedBookBytes) {
    throw 'El contenido del ZIP no coincide con el inventario del manifiesto. No se aplicó el respaldo.'
  }
  $newArchive.Dispose(); $newArchive = $null
  $zipStream.Dispose(); $zipStream = $null

  Write-Host "Respaldo seleccionado: $BackupPath"
  Write-Host "Incluye $expectedBookCount libros. Se creará una copia automática del estado actual antes de reemplazarlo."
  $answer = Read-Host 'Escribe RESTAURAR para continuar'
  if ($answer -cne 'RESTAURAR') { throw 'Restauración cancelada; no se cambió ningún dato.' }

  Push-Location $projectRoot
  try {
    $snapshotOutput = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'backup.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo crear la copia de seguridad previa. No se restauró el respaldo.' }
    $snapshotOutput | ForEach-Object { Write-Host $_ }

    if (-not (Test-Path -LiteralPath $booksPath -PathType Container)) { throw 'No se encontró storage/books.' }
    $containerDumpCopied = $true
    & docker compose cp $databaseFile "postgres:$containerDumpPath"
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo copiar el volcado al contenedor PostgreSQL.' }
    & docker compose exec -T postgres sh -lc ('pg_restore --list "' + $containerDumpPath + '" >/dev/null')
    if ($LASTEXITCODE -ne 0) { throw 'El volcado no se puede leer con la versión de PostgreSQL activa. No se reemplazaron los datos.' }

    [System.IO.Directory]::Move($booksPath, $oldBooks)
    try {
      [System.IO.Directory]::Move($stagingBooks, $booksPath)
      $swappedBooks = $true
    } catch {
      [System.IO.Directory]::Move($oldBooks, $booksPath)
      throw
    }

    $restoreCommand = 'pg_restore --single-transaction --clean --if-exists --no-owner --no-privileges --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB" "' + $containerDumpPath + '"'
    & docker compose exec -T postgres sh -lc $restoreCommand
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL rechazó la restauración. Los archivos actuales se recuperarán automáticamente.' }
    $databaseRestored = $true

    if (Test-Path -LiteralPath $oldBooks -PathType Container) {
      $storageFull = [System.IO.Path]::GetFullPath($storageRoot).TrimEnd('\') + '\'
      $oldFull = [System.IO.Path]::GetFullPath($oldBooks)
      if (-not $oldFull.StartsWith($storageFull, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Se detuvo la limpieza por una ruta fuera de storage.' }
      Remove-Item -LiteralPath $oldBooks -Recurse -Force
    }
    Write-Host 'La base de datos y los libros se restauraron correctamente.'
  } finally { Pop-Location }
} catch {
  if ($swappedBooks -and -not $databaseRestored -and (Test-Path -LiteralPath $oldBooks -PathType Container)) {
    if (Test-Path -LiteralPath $booksPath -PathType Container) {
      $storageFull = [System.IO.Path]::GetFullPath($storageRoot).TrimEnd('\') + '\'
      $booksFull = [System.IO.Path]::GetFullPath($booksPath)
      if (-not $booksFull.StartsWith($storageFull, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Se detuvo la recuperación automática por una ruta fuera de storage.' }
      Remove-Item -LiteralPath $booksPath -Recurse -Force
    }
    [System.IO.Directory]::Move($oldBooks, $booksPath)
  }
  throw
} finally {
  if ($newArchive) { $newArchive.Dispose() }
  if ($zipStream) { $zipStream.Dispose() }
  if (Test-Path -LiteralPath $stagingBooks -PathType Container) { Remove-Item -LiteralPath $stagingBooks -Recurse -Force }
  if ($containerDumpCopied) {
    Push-Location $projectRoot
    try { & docker compose exec -T postgres rm -f $containerDumpPath 2>$null | Out-Null } catch { }
    finally { Pop-Location }
  }
}
