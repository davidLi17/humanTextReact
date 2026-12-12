#Requires -Version 7.0
param(
    [string]$Executable = (Join-Path $PSScriptRoot 'dist\humantext.exe')
)

$ErrorActionPreference = 'Stop'
$skill = Join-Path $PSScriptRoot '..\..\skills\humantext-browser\SKILL.md'
foreach ($file in @($Executable, $skill)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw "File not found: $file"
    }
}

$bin = Join-Path $env:USERPROFILE '.local\bin'
New-Item -ItemType Directory -Path $bin -Force | Out-Null
Copy-Item -LiteralPath $Executable -Destination (Join-Path $bin 'humantext.exe') -Force
foreach ($client in @('.claude', '.agents')) {
    $folder = Join-Path $env:USERPROFILE $client 'skills\humantext-browser'
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    Copy-Item -LiteralPath $skill -Destination (Join-Path $folder 'SKILL.md') -Force
}
