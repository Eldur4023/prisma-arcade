# burn.ps1 — burns a Prisma Arcade disc on Windows with IMAPI2 (disc.lux, "Prepare a disc").
# Usage: burn.ps1 <drive letter, e.g. E:> <volume label> <game file or folder> <folder name on the disc> <.prisma-arcade folder>
# The game goes to /<Slug>/ (a file inside it, or the folder's contents) and .prisma-arcade/ to the root.
# UDF only: Joliet/ISO 9660 can't hold files over 4 GB (a Switch .xci, a PS2 DVD image).
param([string]$Drive, [string]$Label, [string]$Src, [string]$Slug, [string]$Meta)
$ErrorActionPreference = 'Stop'

# A file is added to the image as an IStream read from disk (never loaded into memory).
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class PrismaStream {
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    public static extern void SHCreateStreamOnFileEx(string file, uint mode, uint attributes, bool create, IStream template, out IStream stream);
}
"@

$master = New-Object -ComObject IMAPI2.MsftDiscMaster2
$recorder = $null
foreach ($id in $master) {
    $r = New-Object -ComObject IMAPI2.MsftDiscRecorder2
    $r.InitializeDiscRecorder($id)
    if ($r.VolumePathNames -contains ($Drive.TrimEnd('\') + '\')) { $recorder = $r }
}
if (-not $recorder) { throw "No disc burner at $Drive" }

$format = New-Object -ComObject IMAPI2.MsftDiscFormat2Data
if (-not $format.IsCurrentMediaSupported($recorder)) { throw "Insert a blank disc in $Drive" }
$format.Recorder = $recorder
$format.ClientName = 'Prisma Arcade'

$image = New-Object -ComObject IMAPI2FS.MsftFileSystemImage
$image.ChooseImageDefaults($recorder)
$image.FileSystemsToCreate = 4  # FsiFileSystemUDF
$image.VolumeName = $Label

$image.Root.AddDirectory($Slug)
$dir = $image.Root.Item($Slug)
if (Test-Path -LiteralPath $Src -PathType Container) {
    $dir.AddTree($Src, $false)
} else {
    $stream = $null
    # STGM_READ | STGM_SHARE_DENY_WRITE
    [PrismaStream]::SHCreateStreamOnFileEx($Src, 0x20, 0, $false, $null, [ref]$stream)
    $dir.AddFile([IO.Path]::GetFileName($Src), $stream)
}
$image.Root.AddTree($Meta, $true)

$result = $image.CreateResultImage()
$format.Write($result.ImageStream)
$recorder.EjectMedia()
