<#
.SYNOPSIS
Builds the Stride phone APK on Windows and prints the artifact path.

.DESCRIPTION
Builds a release APK for the phone app only (no Wear OS). Without
upload-key credentials it signs with the Android debug key, creating
the standard debug keystore when it does not exist yet, which is
enough for personal sideloading.

Point the script at the toolchains with -FlutterSdk, -JavaHome and
-AndroidSdk (or the FLUTTER_SDK, JAVA_HOME, ANDROID_HOME and
ANDROID_SDK_ROOT environment variables). The script verifies each
toolchain before building and stops with a clear error when one is
missing or the wrong version.

.EXAMPLE
.\tool\build_apk.ps1 -FlutterSdk C:\flutter -JavaHome C:\jdk-17 -AndroidSdk C:\Android\Sdk
#>
[CmdletBinding()]
param(
    [string]$FlutterSdk = $env:FLUTTER_SDK,
    [string]$JavaHome = $env:JAVA_HOME,
    [string]$AndroidSdk
)

$ErrorActionPreference = 'Stop'

function Fail([string]$Message) {
    Write-Error $Message -ErrorAction Stop
}

if ([string]::IsNullOrWhiteSpace($AndroidSdk)) {
    if (-not [string]::IsNullOrWhiteSpace($env:ANDROID_HOME)) {
        $AndroidSdk = $env:ANDROID_HOME
    } elseif (-not [string]::IsNullOrWhiteSpace($env:ANDROID_SDK_ROOT)) {
        $AndroidSdk = $env:ANDROID_SDK_ROOT
    }
}

if ([string]::IsNullOrWhiteSpace($FlutterSdk)) {
    Fail 'Flutter SDK not set. Pass -FlutterSdk or set FLUTTER_SDK to a Flutter 3.50.3 SDK directory.'
}
if ([string]::IsNullOrWhiteSpace($JavaHome)) {
    Fail 'JDK not set. Pass -JavaHome or set JAVA_HOME to a JDK 17 or 21 directory.'
}
if ([string]::IsNullOrWhiteSpace($AndroidSdk)) {
    Fail 'Android SDK not set. Pass -AndroidSdk or set ANDROID_HOME / ANDROID_SDK_ROOT.'
}

$flutter = Join-Path $FlutterSdk 'bin\flutter.bat'
if (-not (Test-Path -LiteralPath $flutter -PathType Leaf)) {
    Fail "Flutter not found at $flutter. Point -FlutterSdk at the SDK directory that contains bin\flutter.bat."
}
$flutter = (Resolve-Path -LiteralPath $flutter).Path

$previousErrorAction = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$flutterVersion = (& $flutter --version 2>&1 | Out-String)
$ErrorActionPreference = $previousErrorAction
if ($flutterVersion -notmatch 'Flutter 3\.50\.3\b') {
    $reported = ($flutterVersion -split "`n" | Where-Object { $_ -match '^Flutter ' } | Select-Object -First 1)
    if ([string]::IsNullOrWhiteSpace($reported)) {
        $reported = 'unknown version'
    }
    Fail "Flutter 3.50.3 required, found: $reported. Point -FlutterSdk at the pinned SDK."
}

$java = Join-Path $JavaHome 'bin\java.exe'
if (-not (Test-Path -LiteralPath $java -PathType Leaf)) {
    Fail "JDK not found at $java. Point -JavaHome at a JDK 17 or 21 directory that contains bin\java.exe."
}

$previousErrorAction = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$javaVersion = (& $java -version 2>&1 | Select-Object -First 1)
$ErrorActionPreference = $previousErrorAction
if ($javaVersion -notmatch '"(17|21)\.') {
    Fail "JDK 17 or 21 required, found: $javaVersion. Point -JavaHome at a JDK 17 or 21 directory."
}

$platforms = Join-Path $AndroidSdk 'platforms'
$buildTools = Join-Path $AndroidSdk 'build-tools'
if (-not (Test-Path -LiteralPath $platforms -PathType Container) -or
    -not (Test-Path -LiteralPath $buildTools -PathType Container)) {
    Fail "Android SDK not found at $AndroidSdk (expected platforms\ and build-tools\). Point -AndroidSdk at the SDK root."
}

$mobile = Split-Path -Parent $PSScriptRoot

$signingVariableNames = @(
    'ANDROID_KEYSTORE_PATH',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD'
)
$debugSigning = $null

$keyProperties = Join-Path $mobile 'android\key.properties'
if (-not (Test-Path -LiteralPath $keyProperties -PathType Leaf)) {
    $signingVariables = @(
        $env:ANDROID_KEYSTORE_PATH,
        $env:ANDROID_KEYSTORE_PASSWORD,
        $env:ANDROID_KEY_ALIAS,
        $env:ANDROID_KEY_PASSWORD
    )
    if (@($signingVariables | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }).Count -eq 0) {
        $debugKeystore = Join-Path $env:USERPROFILE '.android\debug.keystore'
        if (-not (Test-Path -LiteralPath $debugKeystore -PathType Leaf)) {
            $keytool = Join-Path $JavaHome 'bin\keytool.exe'
            if (-not (Test-Path -LiteralPath $keytool -PathType Leaf)) {
                Fail "keytool not found at $keytool. Point -JavaHome at a JDK 17 or 21 directory that contains bin\keytool.exe."
            }
            New-Item -ItemType Directory -Force (Split-Path -Parent $debugKeystore) | Out-Null
            & $keytool -genkeypair -keystore $debugKeystore -storepass android -keypass android `
                -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 `
                -dname 'CN=Android Debug,O=Android,C=US'
            if ($LASTEXITCODE -ne 0) {
                Fail "Could not create the Android debug keystore at $debugKeystore (keytool exit code $LASTEXITCODE)."
            }
        }
        Write-Host "No upload key configured; signing the APK with the Android debug key at $debugKeystore. Use it for personal sideloading only."
        $debugSigning = @{
            ANDROID_KEYSTORE_PATH     = $debugKeystore
            ANDROID_KEYSTORE_PASSWORD = 'android'
            ANDROID_KEY_ALIAS         = 'androiddebugkey'
            ANDROID_KEY_PASSWORD      = 'android'
        }
    }
}

$env:JAVA_HOME = (Resolve-Path -LiteralPath $JavaHome).Path
$env:ANDROID_HOME = (Resolve-Path -LiteralPath $AndroidSdk).Path
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:Path = "$(Join-Path $env:JAVA_HOME 'bin');$(Join-Path $env:ANDROID_HOME 'platform-tools');$env:Path"

Push-Location $mobile
try {
    if ($null -ne $debugSigning) {
        foreach ($name in $signingVariableNames) {
            Set-Item -Path "Env:$name" -Value $debugSigning[$name]
        }
    }
    & $flutter build apk --release --android-project-arg=stride.wearable=false
    if ($LASTEXITCODE -ne 0) {
        Fail "flutter build apk failed with exit code $LASTEXITCODE."
    }
} finally {
    Pop-Location
    if ($null -ne $debugSigning) {
        foreach ($name in $signingVariableNames) {
            Remove-Item -Path "Env:$name"
        }
    }
}

$apk = Join-Path $mobile 'build\app\outputs\flutter-apk\app-release.apk'
if (-not (Test-Path -LiteralPath $apk -PathType Leaf)) {
    Fail "Build finished but the APK was not found at $apk."
}

Write-Output $apk
