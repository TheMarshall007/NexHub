import { spawn } from "node:child_process";

export interface ArchiveProgress {
  filesCompleted: number;
  totalFiles: number;
  bytesCompleted: number;
  totalBytes: number;
}

const ZIP_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$root = [System.IO.Path]::GetFullPath($env:NEXHOST_SAVE_SOURCE).TrimEnd('\') + '\'
$files = [System.IO.Directory]::GetFiles($root, '*', [System.IO.SearchOption]::AllDirectories)
$totalBytes = [long]0
foreach ($file in $files) { $totalBytes += (New-Object System.IO.FileInfo($file)).Length }
$output = [System.IO.File]::Open($env:NEXHOST_ARCHIVE_PATH, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
$archive = [System.IO.Compression.ZipArchive]::new($output, [System.IO.Compression.ZipArchiveMode]::Create, $false)
$doneBytes = [long]0
$doneFiles = 0
$lastReport = [long]0
try {
  foreach ($file in $files) {
    $relative = $file.Substring($root.Length).Replace('\', '/')
    $entry = $archive.CreateEntry($relative, [System.IO.Compression.CompressionLevel]::Optimal)
    $source = [System.IO.File]::OpenRead($file)
    $target = $entry.Open()
    try {
      $buffer = New-Object byte[] 1048576
      while (($read = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $target.Write($buffer, 0, $read)
        $doneBytes += $read
        if (($doneBytes - $lastReport) -ge 1048576) {
          [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ filesCompleted = $doneFiles; totalFiles = $files.Length; bytesCompleted = $doneBytes; totalBytes = $totalBytes }))
          $lastReport = $doneBytes
        }
      }
    } finally { $target.Dispose(); $source.Dispose() }
    $doneFiles++
    if (($doneFiles % 128) -eq 0 -or $doneFiles -eq $files.Length) {
      [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ filesCompleted = $doneFiles; totalFiles = $files.Length; bytesCompleted = $doneBytes; totalBytes = $totalBytes }))
    }
  }
} finally { $archive.Dispose(); $output.Dispose() }
`;

const EXTRACT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = [System.IO.Path]::GetFullPath($env:NEXHOST_EXTRACT_PATH).TrimEnd('\')
$prefix = $root + '\'
$archive = [System.IO.Compression.ZipFile]::OpenRead($env:NEXHOST_ARCHIVE_PATH)
$seen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
$totalBytes = [long]0
foreach ($entry in $archive.Entries) {
  $name = $entry.FullName.Replace('/', '\')
  $trimmed = $name.TrimEnd('\')
  if ([string]::IsNullOrWhiteSpace($trimmed) -or [System.IO.Path]::IsPathRooted($trimmed) -or $trimmed.Contains(':')) { throw 'Archive contains an unsafe path.' }
  foreach ($part in $trimmed.Split('\')) { if ($part -eq '.' -or $part -eq '..') { throw 'Archive contains an unsafe path.' } }
  $destination = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($root, $trimmed))
  if (-not $destination.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Archive path escapes the restore directory.' }
  if (-not $seen.Add($trimmed)) { throw 'Archive contains duplicate paths.' }
  if (-not $name.EndsWith('\')) { $totalBytes += $entry.Length }
}
$doneBytes = [long]0
$doneFiles = 0
$lastReport = [long]0
try {
  foreach ($entry in $archive.Entries) {
    $name = $entry.FullName.Replace('/', '\')
    $trimmed = $name.TrimEnd('\')
    $destination = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($root, $trimmed))
    if ($name.EndsWith('\')) { [System.IO.Directory]::CreateDirectory($destination) | Out-Null; continue }
    $parent = [System.IO.Path]::GetDirectoryName($destination)
    [System.IO.Directory]::CreateDirectory($parent) | Out-Null
    $source = $entry.Open()
    $target = [System.IO.File]::Open($destination, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    try {
      $buffer = New-Object byte[] 1048576
      while (($read = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $target.Write($buffer, 0, $read)
        $doneBytes += $read
        if (($doneBytes - $lastReport) -ge 1048576) {
          [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ filesCompleted = $doneFiles; totalFiles = $archive.Entries.Count; bytesCompleted = $doneBytes; totalBytes = $totalBytes }))
          $lastReport = $doneBytes
        }
      }
    } finally { $target.Dispose(); $source.Dispose() }
    $doneFiles++
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ filesCompleted = $doneFiles; totalFiles = $archive.Entries.Count; bytesCompleted = $doneBytes; totalBytes = $totalBytes }))
} finally { $archive.Dispose() }
`;

export function createZipArchive(
  sourceDirectory: string,
  archivePath: string,
  onProgress?: (progress: ArchiveProgress) => void,
): Promise<void> {
  return runPowerShell(ZIP_SCRIPT, {
    NEXHOST_SAVE_SOURCE: sourceDirectory,
    NEXHOST_ARCHIVE_PATH: archivePath,
  }, onProgress);
}

export function extractZipArchive(
  archivePath: string,
  destinationDirectory: string,
  onProgress?: (progress: ArchiveProgress) => void,
): Promise<void> {
  return runPowerShell(EXTRACT_SCRIPT, {
    NEXHOST_ARCHIVE_PATH: archivePath,
    NEXHOST_EXTRACT_PATH: destinationDirectory,
  }, onProgress);
}

function runPowerShell(
  script: string,
  variables: Record<string, string>,
  onProgress?: (progress: ArchiveProgress) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([name]) =>
            ["PATH", "PATHEXT", "COMSPEC", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA"].includes(
              name.toUpperCase(),
            ),
          ),
        ),
        ...variables,
      },
    });
    let stderr = "";
    let stdout = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
      const lines = stdout.split(/\r?\n/);
      stdout = lines.pop() ?? "";
      for (const line of lines) {
        try {
          const value = JSON.parse(line) as ArchiveProgress;
          if (
            Number.isFinite(value.filesCompleted) &&
            Number.isFinite(value.totalFiles) &&
            Number.isFinite(value.bytesCompleted) &&
            Number.isFinite(value.totalBytes)
          )
            onProgress?.(value);
        } catch {
          // Ignore non-progress output; errors are returned through stderr and exit code.
        }
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`PowerShell não concluiu a operação de backup (código ${String(code)}): ${stderr.trim() || "falha sem detalhes"}`));
    });
  });
}
