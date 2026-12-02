[CmdletBinding(DefaultParameterSetName = 'Build')]
param(
    [Parameter(ParameterSetName = 'Build')]
    [string] $ServerUrl = '',
    [Parameter(ParameterSetName = 'Build')]
    [switch] $PrepareRelease,
    [Parameter(Mandatory, ParameterSetName = 'Activation')]
    [string] $RelayProfile,
    [Parameter(ParameterSetName = 'Activation')]
    [ValidatePattern('^[0-9a-f]{16}$')]
    [string] $ActivationId,
    [Parameter(Mandatory, ParameterSetName = 'Archive')]
    [string] $ArchiveApk,
    [string] $SdkRoot = $(if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { $env:ANDROID_SDK_ROOT }),
    [string] $JavaHome = $env:JAVA_HOME
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$source = Join-Path $PSScriptRoot 'app\src\main'
$tools = Join-Path $project 'data\android-tools'
$activationAsset = 'relay-activation.v1'
if (!$SdkRoot -and (Test-Path -LiteralPath (Join-Path $tools 'platforms'))) { $SdkRoot = $tools }
if (!$SdkRoot -and $env:LOCALAPPDATA) { $SdkRoot = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
if (!$JavaHome -and (Test-Path -LiteralPath $tools)) {
    $JavaHome = (Get-ChildItem -LiteralPath $tools -Directory -Filter 'jdk-*' | Select-Object -First 1).FullName
}
if (!$SdkRoot -or !$JavaHome) { throw '请安装 Android SDK 与 JDK 21，并通过 -SdkRoot 和 -JavaHome 指定路径。' }

$sdkTools = Join-Path $SdkRoot 'build-tools\36.0.0'
$platform = Join-Path $SdkRoot 'platforms\android-36\android.jar'
$java = Join-Path $JavaHome 'bin'
foreach ($path in @($platform, (Join-Path $sdkTools 'aapt2.exe'), (Join-Path $java 'javac.exe'))) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "缺少依赖 $path" }
}
if ($ServerUrl) {
    [uri] $server = $null
    if (![uri]::TryCreate($ServerUrl, [UriKind]::Absolute, [ref] $server) -or $server.Scheme -ne 'https' -or
        !$server.Host -or $server.UserInfo -or $server.PathAndQuery -ne '/' -or $server.Fragment -or $server.Port -eq 0) {
        throw 'ServerUrl 请填写 HTTPS 地址，可包含端口。'
    }
    $ServerUrl = $server.GetLeftPart([UriPartial]::Authority)
}

function Invoke-BuildTool([string] $Tool, [string[]] $Arguments) {
    & $Tool @Arguments
    if ($LASTEXITCODE -ne 0) { throw "构建工具失败 $Tool（退出代码 $LASTEXITCODE）" }
}

function Get-AndroidLibrary([string] $Name, [string] $Url, [string] $Sha256) {
    $library = Join-Path $dependencyCache $Name
    if (!(Test-Path -LiteralPath $library) -or (Get-FileHash -LiteralPath $library -Algorithm SHA256).Hash -ne $Sha256) {
        Invoke-BuildTool 'curl.exe' @('--fail', '--location', '--silent', '--show-error', '--retry', '2', $Url, '-o', $library)
    }
    if ((Get-FileHash -LiteralPath $library -Algorithm SHA256).Hash -ne $Sha256) { throw "依赖校验失败 $Name" }
    if ($Name.EndsWith('.aar')) {
        $folder = Join-Path $work ([IO.Path]::GetFileNameWithoutExtension($Name))
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        Invoke-BuildTool 'tar.exe' @('-xf', $library, '-C', $folder, 'classes.jar')
        return (Join-Path $folder 'classes.jar')
    }
    return $library
}

function Read-SigningPassword {
    $securePassword = Get-Content -LiteralPath $passwordFile -Raw | ConvertTo-SecureString
    $env:REWARDS_APK_PASSWORD = [System.Net.NetworkCredential]::new('', $securePassword).Password
}

function Add-ApkRelease([string] $ApkPath) {
    $stage = Join-Path $work 'release'
    New-Item -ItemType Directory -Path $stage | Out-Null
    $stagedApk = Join-Path $stage 'rewards.apk'
    Copy-Item -LiteralPath $ApkPath -Destination $stagedApk
    $size = (Get-Item -LiteralPath $stagedApk).Length
    if ($size -lt 1 -or $size -gt 128MB) { throw 'APK 大小须在 128 MB 以内。' }
    $entries = @(& (Join-Path $java 'jar.exe') --list --file $stagedApk)
    if ($LASTEXITCODE -ne 0) { throw '无法读取 APK 内容。' }
    if ($entries -ccontains "assets/$activationAsset") { throw '开通版仅用于首次开通，请使用通用版 APK 归档和推送更新。' }

    $badging = @(& (Join-Path $sdkTools 'aapt2.exe') dump badging $stagedApk)
    if ($LASTEXITCODE -ne 0 -or $badging[0] -cnotmatch "^package: name='org\.familyrewards\.app' versionCode='([1-9][0-9]{0,9})' versionName='([0-9][A-Za-z0-9.+_-]{0,63})'" -or [long] $Matches[1] -gt [int]::MaxValue) {
        throw '无法读取家庭积分 APK 的应用包名或版本。'
    }
    $versionCode = [int] $Matches[1]
    $versionName = $Matches[2]

    $certificate = Join-Path $work 'signer.der'
    Invoke-BuildTool (Join-Path $java 'keytool.exe') @('-exportcert', '-keystore', $keystore,
        '-storepass:env', 'REWARDS_APK_PASSWORD', '-alias', 'family-rewards', '-file', $certificate)
    $expectedSigner = (Get-FileHash -LiteralPath $certificate -Algorithm SHA256).Hash
    $verification = & $signer verify --print-certs $stagedApk
    $signers = @($verification | Where-Object { $_ -match '^Signer #\d+ certificate SHA-256 digest: ' })
    if ($LASTEXITCODE -ne 0 -or $signers.Count -ne 1 -or $signers[0] -ne "Signer #1 certificate SHA-256 digest: $expectedSigner") {
        throw 'APK 须使用本机现有的家庭积分签名。'
    }

    $hash = (Get-FileHash -LiteralPath $stagedApk -Algorithm SHA256).Hash.ToLowerInvariant()
    $metadata = @{ versionCode = $versionCode; versionName = $versionName; size = $size; sha256 = $hash }
    [IO.File]::WriteAllText((Join-Path $stage 'release.json'), ($metadata | ConvertTo-Json -Compress))
    $catalog = Join-Path $project 'data\app-updates\releases'
    New-Item -ItemType Directory -Path $catalog -Force | Out-Null
    $release = Join-Path $catalog ([string] $versionCode)
    try {
        [IO.Directory]::Move($stage, $release)
    } catch [IO.IOException] {
        $existing = Join-Path $release 'rewards.apk'
        if (!(Test-Path -LiteralPath $existing -PathType Leaf)) { throw }
        if ((Get-FileHash -LiteralPath $existing -Algorithm SHA256).Hash -ne $hash) {
            throw "版本编号 $versionCode 已归档。请提高 AndroidManifest.xml 的 versionCode 后重新打包。"
        }
    }
    Write-Host "已归档家庭积分 $versionName（版本编号 $versionCode）。"
}

$output = Join-Path $PSScriptRoot 'build'
if ($RelayProfile) {
    $RelayProfile = (Resolve-Path -LiteralPath $RelayProfile).Path
    $output = Join-Path $project 'data\relay'
}
$work = Join-Path $output ('work-' + [guid]::NewGuid().ToString('N'))
$generated = Join-Path $work 'generated'
$classes = Join-Path $work 'classes'
$dex = Join-Path $work 'dex'
$resources = Join-Path $work 'res'
$assets = Join-Path $work 'assets'
$licenses = Join-Path $assets 'licenses'
$dependencyCache = Join-Path $tools 'maven'
$signing = Join-Path $project 'data\android-signing'
$keystore = Join-Path $signing 'family-rewards.p12'
$passwordFile = Join-Path $signing 'key-password.dpapi'
$signer = Join-Path $sdkTools 'apksigner.bat'
New-Item -ItemType Directory -Path $work,$generated,$classes,$dex,$resources,$licenses,$dependencyCache,$signing -Force | Out-Null
$originalJava = $env:JAVA_HOME
$originalPassword = $env:REWARDS_APK_PASSWORD
try {
    $env:JAVA_HOME = $JavaHome
    if ($ArchiveApk) {
        if (!(Test-Path -LiteralPath $keystore -PathType Leaf) -or !(Test-Path -LiteralPath $passwordFile -PathType Leaf)) {
            throw '找不到本机的家庭积分签名资料。'
        }
        Read-SigningPassword
        Add-ApkRelease (Resolve-Path -LiteralPath $ArchiveApk).Path
        return
    }
    $google = 'https://dl.google.com/dl/android/maven2'
    $central = 'https://repo.maven.apache.org/maven2'
    $libraries = @(
        Get-AndroidLibrary 'jsch.jar' "$central/com/github/mwiede/jsch/2.28.8/jsch-2.28.8.jar" '2AFCA1357D816028F2AC33F22407D2488A68406682973949CEBB1B8EA6688A8B'
        Get-AndroidLibrary 'webkit.aar' "$google/androidx/webkit/webkit/1.17.0/webkit-1.17.0.aar" '3EDDA2D1D8221B93FF22774AF0AE0A8C9E5B087735A354EBFEFE87906C1867F2'
        Get-AndroidLibrary 'core.aar' "$google/androidx/core/core/1.1.0/core-1.1.0.aar" '76C7CFBE596FE3C09A6983BF1C89E889299C08AC9A3B52CE5182A088D056647E'
        Get-AndroidLibrary 'annotation.jar' "$google/androidx/annotation/annotation-jvm/1.8.1/annotation-jvm-1.8.1.jar" '9AAB326D9492800991854360AC248F493CE7F7C3183519309B78ACE9E240F6F6'
        Get-AndroidLibrary 'annotation-experimental.aar' "$google/androidx/annotation/annotation-experimental/1.3.0/annotation-experimental-1.3.0.aar" 'ABFD29C8556E5BD0325A9F769AB9E9D154FF4A5515C476CDD5A2A8285B1B19DC'
        Get-AndroidLibrary 'jspecify.jar' "$central/org/jspecify/jspecify/1.0.0/jspecify-1.0.0.jar" '1FAD6E6BE7557781E4D33729D49AE1CDC8FDDA6FE477BB0CC68CE351EAFDFBAB'
        Get-AndroidLibrary 'kotlin-stdlib.jar' "$central/org/jetbrains/kotlin/kotlin-stdlib/2.1.20/kotlin-stdlib-2.1.20.jar" '1BCC74E8CE84E2C25EAAFDE10F1248349CCE3062B6E36978CBEEC610DB1E930A'
    )
    Invoke-BuildTool 'tar.exe' @('-xf', (Join-Path $dependencyCache 'jsch.jar'), '-C', $licenses,
        'META-INF/LICENSE.txt', 'META-INF/LICENSE.JZlib.txt', 'META-INF/LICENSE.jBCrypt.txt')
    Invoke-BuildTool 'tar.exe' @('-xf', (Join-Path $dependencyCache 'webkit.aar'), '-C', $licenses, 'META-INF/androidx/webkit/webkit/LICENSE.txt')
    Copy-Item -Path (Join-Path $source 'res\*') -Destination $resources -Recurse
    $origin = [System.Security.SecurityElement]::Escape($ServerUrl)
    Set-Content -LiteralPath (Join-Path $resources 'values\connection.xml') -Encoding utf8 -Value (
        '<resources><string name="default_origin" translatable="false">' + $origin + '</string></resources>')
    if ($RelayProfile) {
        $activationCode = & node.exe (Join-Path $PSScriptRoot 'pack-activation.mjs') $RelayProfile (Join-Path $assets $activationAsset)
        if ($LASTEXITCODE -ne 0 -or $activationCode -cnotmatch '^[0-9A-F]{8}(?:-[0-9A-F]{8}){3}$') {
            throw '生成开通版配置失败，请选择家庭积分生成的连接文件。'
        }
    }

    $compiled = Join-Path $work 'res.zip'
    $base = Join-Path $work 'base.apk'
    $aligned = Join-Path $work 'aligned.apk'
    $signed = Join-Path $work 'rewards.apk'
    $aapt = Join-Path $sdkTools 'aapt2.exe'
    Invoke-BuildTool $aapt @('compile', '--dir', $resources, '-o', $compiled)
    Invoke-BuildTool $aapt @('link', '-I', $platform, '--manifest', (Join-Path $source 'AndroidManifest.xml'), '--java', $generated, '-A', $assets, '-o', $base, $compiled)
    $sources = @(Get-ChildItem -LiteralPath (Join-Path $source 'java'),$generated -Recurse -Filter '*.java' -File | ForEach-Object FullName)
    $classpath = (@($platform) + $libraries) -join [IO.Path]::PathSeparator
    Invoke-BuildTool (Join-Path $java 'javac.exe') (@('--release', '8', '-Xlint:-options', '-encoding', 'UTF-8', '-cp', $classpath, '-d', $classes) + $sources)
    Invoke-BuildTool (Join-Path $java 'jar.exe') @('--create', '--file', (Join-Path $work 'classes.jar'), '-C', $classes, '.')
    Invoke-BuildTool (Join-Path $sdkTools 'd8.bat') (@('--release', '--min-api', '26', '--lib', $platform, '--output', $dex, (Join-Path $work 'classes.jar')) + $libraries)
    $dexArguments = @(Get-ChildItem -LiteralPath $dex -Filter '*.dex' -File | ForEach-Object { '-C'; $dex; $_.Name })
    Invoke-BuildTool (Join-Path $java 'jar.exe') (@('--update', '--file', $base, '--no-compress') + $dexArguments)
    Invoke-BuildTool (Join-Path $sdkTools 'zipalign.exe') @('-f', '-P', '16', '4', $base, $aligned)

    if (Test-Path -LiteralPath $passwordFile) {
        Read-SigningPassword
    } else {
        if (Test-Path -LiteralPath $keystore) { throw '找不到现有签名的密码文件，请恢复原签名资料。' }
        $random = [byte[]]::new(32)
        $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try { $generator.GetBytes($random) } finally { $generator.Dispose() }
        $env:REWARDS_APK_PASSWORD = [Convert]::ToBase64String($random)
        ConvertTo-SecureString $env:REWARDS_APK_PASSWORD -AsPlainText -Force | ConvertFrom-SecureString |
            Set-Content -LiteralPath $passwordFile -NoNewline -Encoding ascii
    }
    if (!(Test-Path -LiteralPath $keystore)) {
        Invoke-BuildTool (Join-Path $java 'keytool.exe') @('-genkeypair', '-keystore', $keystore,
            '-storetype', 'PKCS12', '-storepass:env', 'REWARDS_APK_PASSWORD', '-keypass:env', 'REWARDS_APK_PASSWORD',
            '-alias', 'family-rewards', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000', '-dname', 'CN=Family Rewards')
    }
    Invoke-BuildTool $signer @('sign', '--ks', $keystore, '--ks-key-alias', 'family-rewards',
        '--ks-pass', 'env:REWARDS_APK_PASSWORD', '--out', $signed, $aligned)
    Invoke-BuildTool $signer @('verify', '--verbose', $signed)
    if ($RelayProfile) {
        $delivery = Join-Path $work 'delivery'
        New-Item -ItemType Directory -Path $delivery | Out-Null
        $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        & icacls.exe $delivery /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
        if ($LASTEXITCODE -ne 0) { throw '无法限制开通码目录的访问权限。' }
        Copy-Item -LiteralPath $signed -Destination (Join-Path $delivery '家庭积分-开通版.apk')
        [IO.File]::WriteAllText((Join-Path $delivery '开通码.txt'), $activationCode)

        $id = if ($ActivationId) { $ActivationId } else { [guid]::NewGuid().ToString('N').Substring(0, 12) }
        $destination = Join-Path (Resolve-Path -LiteralPath $output).Path ('开通版-' + $id)
        [IO.Directory]::Move((Resolve-Path -LiteralPath $delivery).Path, $destination)
        Write-Output (Join-Path $destination '家庭积分-开通版.apk')
        Write-Output (Join-Path $destination '开通码.txt')
        return
    }
    if ($PrepareRelease) { Add-ApkRelease $signed }
    $apk = Join-Path $output '家庭积分.apk'
    Copy-Item -LiteralPath $signed -Destination $apk -Force
    Write-Output $apk
} finally {
    $env:JAVA_HOME = $originalJava
    $env:REWARDS_APK_PASSWORD = $originalPassword
    $resolvedWork = (Resolve-Path -LiteralPath $work).Path
    $resolvedOutput = (Resolve-Path -LiteralPath $output).Path.TrimEnd('\') + '\'
    if ($resolvedWork.StartsWith($resolvedOutput, [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $resolvedWork -Recurse -Force
    }
}
