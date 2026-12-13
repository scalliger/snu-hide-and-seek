# Tiny local web server for trying the game on a laptop, using only what
# comes with Windows. Started by play-on-laptop.bat.
# Picks the first free port from 8417 up, then opens the game in your browser.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$mime = @{
  '.html' = 'text/html; charset=utf-8'
  '.js' = 'text/javascript; charset=utf-8'
  '.css' = 'text/css; charset=utf-8'
  '.json' = 'application/json'
  '.svg' = 'image/svg+xml'
  '.webmanifest' = 'application/manifest+json'
  '.png' = 'image/png'
  '.ico' = 'image/x-icon'
}

function Test-PortBusy([int]$p) {
  foreach ($target in @(@('InterNetwork', '127.0.0.1'), @('InterNetworkV6', '::1'))) {
    $client = $null
    try {
      $family = [System.Net.Sockets.AddressFamily]($target[0])
      $client = [System.Net.Sockets.TcpClient]::new($family)
      $task = $client.ConnectAsync($target[1], $p)
      if ($task.Wait(300) -and $client.Connected) { return $true }
    } catch { } finally { if ($client) { $client.Close() } }
  }
  return $false
}

$listener = $null
$port = 0
foreach ($p in 8417..8466) {
  if (Test-PortBusy $p) { continue }
  $l = New-Object System.Net.HttpListener
  $l.Prefixes.Add("http://localhost:$p/")
  try { $l.Start(); $listener = $l; $port = $p; break } catch { $l.Close() }
}
if (-not $listener) {
  Write-Host 'Could not start the game server. Close some programs and try again.'
  Read-Host 'Press Enter to close'
  exit 1
}

$url = "http://localhost:$port"
Write-Host ''
Write-Host "SNU Hide & Seek is running at $url"
Write-Host 'Keep this window open while you play. Close it to stop.'
Write-Host ''
Start-Process $url

while ($listener.IsListening) {
  $ctx = $listener.GetContext()
  $res = $ctx.Response
  try {
    $path = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath)
    if ($path.EndsWith('/')) { $path += 'index.html' }
    $file = [IO.Path]::GetFullPath((Join-Path $root ($path.TrimStart('/') -replace '/', '\')))
    if ($file.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $file -PathType Leaf)) {
      $ext = [IO.Path]::GetExtension($file).ToLower()
      $res.ContentType = $(if ($mime.ContainsKey($ext)) { $mime[$ext] } else { 'application/octet-stream' })
      $res.Headers.Add('Cache-Control', 'no-cache')
      $bytes = [IO.File]::ReadAllBytes($file)
    } else {
      $res.StatusCode = 404
      $bytes = [Text.Encoding]::UTF8.GetBytes('Not found')
    }
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
  } catch {
    Write-Host "Request failed: $($_.Exception.Message)"
  } finally {
    $res.Close()
  }
}
