#Requires -Version 5.1
<#
.SYNOPSIS
从当前源码快速启动 Kanban Debug，默认自动打开独立 DevTools。
.EXAMPLE
./Start-KanbanDebug.ps1
.EXAMPLE
./Start-KanbanDebug.ps1 -Restart
.EXAMPLE
./Start-KanbanDebug.ps1 -WithHub
.EXAMPLE
./Start-KanbanDebug.ps1 -WithHub -Restart
.EXAMPLE
./Start-KanbanDebug.ps1 -NoDevTools -Wait
#>
[CmdletBinding()]
param(
    [switch]$InstallDependencies,
    [switch]$NoDevTools,
    [switch]$WithHub,
    [switch]$Restart,
    [switch]$CheckOnly,
    [switch]$Wait,
    [string]$DataDirectory,
    [string]$HubExecutable
)

$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot

# 兼容 PATHEXT / 系统环境变量被精简的终端环境，仅作用于当前进程。
$savedPathExt = [Environment]::GetEnvironmentVariable('PATHEXT', 'Process')
if ($savedPathExt -notmatch '(?i)\.EXE') {
    $env:PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC;.CPL'
}

# 若当前仓库位于 <HUB_HOME>/repos/dev.kanban.app，默认复用 HUB 的 dev 数据与缓存目录，保持源码仓零污染。
$parentDir = Split-Path -Parent $projectRoot
$inHubRepos = (Split-Path -Leaf $parentDir) -eq 'repos'
$detectedHubHome = if ($inHubRepos) { Split-Path -Parent $parentDir } else { $null }

if (-not $DataDirectory) {
    $DataDirectory = if ($detectedHubHome) {
        Join-Path $detectedHubHome 'userdata/dev.kanban.app/dev'
    } else {
        Join-Path $projectRoot '.debug/userdata'
    }
}
if (-not [IO.Path]::IsPathRooted($DataDirectory)) {
    $DataDirectory = Join-Path $projectRoot $DataDirectory
}
$DataDirectory = [IO.Path]::GetFullPath($DataDirectory)

$logDirectory = if ($detectedHubHome) {
    Join-Path $detectedHubHome 'cache/tools/dev.kanban.app/dev/debug-logs'
} else {
    Join-Path $projectRoot '.debug/logs'
}
$logDirectory = [IO.Path]::GetFullPath($logDirectory)

$electronExe = [IO.Path]::GetFullPath((Join-Path $projectRoot 'node_modules/electron/dist/electron.exe'))
$mainEntry = [IO.Path]::GetFullPath((Join-Path $projectRoot 'electron/kanban-main.cjs'))
$providerEntry = [IO.Path]::GetFullPath((Join-Path $projectRoot 'provider.mjs'))
$envNames = @(
    'ELECTRON_RUN_AS_NODE',
    'STUDIO_TEST_USER_DATA',
    'STUDIO_TOOL_ROLE',
    'STUDIO_DEBUG',
    'STUDIO_DEBUG_USER_DATA',
    'STUDIO_DEBUG_DEVTOOLS',
    'HUB_HOME',
    'SystemDrive',
    'USERNAME'
)
$savedEnv = @{}
foreach ($name in $envNames) {
    $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

function Stop-KanbanProcesses {
    param([switch]$IncludeProvider)
    Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -eq $electronExe } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    if ($IncludeProvider) {
        Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($providerEntry, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    Start-Sleep -Milliseconds 300
}

Push-Location -LiteralPath $projectRoot
try {
    $nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
    'const [major,minor]=process.versions.node.split(".").map(Number);if(major<22||(major===22&&minor<12)){console.error("Node.js >=22.12.0 is required");process.exit(1)}' | & $nodeExe -
    if ($LASTEXITCODE -ne 0) { throw '请安装 Node.js 22.12 或更新版本。' }

    if ($InstallDependencies) {
        $npmCmd = (Get-Command npm.cmd -ErrorAction Stop).Source
        & $npmCmd ci
        if ($LASTEXITCODE -ne 0) { throw 'npm ci 失败，请检查上方输出。' }
    }
    if (-not (Test-Path -LiteralPath $electronExe -PathType Leaf)) {
        throw '缺少 Electron，请运行：./Start-KanbanDebug.ps1 -InstallDependencies'
    }
    if (-not (Test-Path -LiteralPath $mainEntry -PathType Leaf)) {
        throw "缺少入口文件：$mainEntry"
    }
    'for(const name of ["fflate","linkedom"]){require.resolve(name)}' | & $nodeExe -
    if ($LASTEXITCODE -ne 0) { throw '依赖不完整，请加 -InstallDependencies 重新安装。' }

    Write-Host "源码目录：$projectRoot"
    Write-Host "调试数据：$DataDirectory"
    Write-Host "日志目录：$logDirectory"

    if ($WithHub) {
        if (-not $env:SystemDrive) { $env:SystemDrive = [IO.Path]::GetPathRoot($HOME).TrimEnd('\') }
        if (-not $env:USERNAME) { $env:USERNAME = [Environment]::UserName }

        $hubHome = if ($env:HUB_HOME) { $env:HUB_HOME } elseif ($detectedHubHome) { $detectedHubHome } else { Join-Path $HOME '.hub' }
        if (-not $HubExecutable) {
            $candidates = @(
                $env:HUB_EXECUTABLE,
                $(if ($detectedHubHome) { Join-Path (Split-Path -Parent (Split-Path -Parent $detectedHubHome)) 'c04-target/debug/hub.exe' }),
                $(if ($detectedHubHome) { Join-Path (Split-Path -Parent (Split-Path -Parent $detectedHubHome)) 'debug/hub.exe' })
            ) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) }
            $HubExecutable = $candidates | Select-Object -First 1
            if (-not $HubExecutable) {
                $cmd = Get-Command hub.exe -ErrorAction SilentlyContinue
                if ($cmd) { $HubExecutable = $cmd.Source }
            }
        }
        if (-not $HubExecutable -or -not (Test-Path -LiteralPath $HubExecutable -PathType Leaf)) {
            throw '未找到 hub.exe，请通过 -HubExecutable 指定路径或去掉 -WithHub 使用独立调试模式。'
        }
        Write-Host "HUB 模式：$HubExecutable (HUB_HOME=$hubHome)"
        $env:HUB_HOME = $hubHome
        if ($CheckOnly) {
            & $HubExecutable dev validate $projectRoot
            if ($LASTEXITCODE -ne 0) { throw 'HUB 工具清单校验失败。' }
            Write-Host 'PASS Kanban Debug（HUB 联调模式）环境与清单检查通过。'
            return
        }
        if ($Restart) {
            Stop-KanbanProcesses -IncludeProvider
        }
        $env:STUDIO_DEBUG = '1'
        $env:STUDIO_DEBUG_DEVTOOLS = if ($NoDevTools) { '0' } else { '1' }
        & $HubExecutable start | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'hub start 启动守护进程失败。' }
        & $HubExecutable dev link $projectRoot | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'hub dev link 关联 Kanban 源码仓失败。' }
        $openInput = if ($NoDevTools) { '{}' } else { '{"devTools":true}' }
        $openOut = & $HubExecutable call dev.kanban.app.open --input $openInput
        if ($LASTEXITCODE -ne 0) { throw "经 HUB 启动 Kanban 失败：$openOut" }
        Write-Host "已通过 HUB 拉起 Kanban Debug：$openOut"
        return [pscustomobject]@{
            Mode = 'hub'
            HubHome = $hubHome
            DataDirectory = $DataDirectory
            LogDirectory = (Join-Path $hubHome 'logs')
        }
    }

    if ($CheckOnly) {
        Write-Host 'PASS Kanban Debug 启动环境检查通过。'
        return
    }

    if ($Restart) {
        Stop-KanbanProcesses
    }

    New-Item -ItemType Directory -Path $DataDirectory, $logDirectory -Force | Out-Null
    $runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $stdout = Join-Path $logDirectory ($runId + '.stdout.log')
    $stderr = Join-Path $logDirectory ($runId + '.stderr.log')

    foreach ($unsetName in @('ELECTRON_RUN_AS_NODE', 'STUDIO_TEST_USER_DATA', 'STUDIO_TOOL_ROLE')) {
        Remove-Item -LiteralPath "Env:$unsetName" -ErrorAction SilentlyContinue
    }
    $env:STUDIO_DEBUG = '1'
    $env:STUDIO_DEBUG_USER_DATA = $DataDirectory
    $env:STUDIO_DEBUG_DEVTOOLS = if ($NoDevTools) { '0' } else { '1' }

    $kanbanProcess = Start-Process -FilePath $electronExe -ArgumentList @('.') -WorkingDirectory $projectRoot -WindowStyle Normal -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    Write-Host "已发起 Kanban Debug 启动（PID $($kanbanProcess.Id)）。若已有同数据目录实例，会自动切回已有窗口（需重开最新代码请加 -Restart）。"
    Write-Host "标准输出：$stdout"
    Write-Host "错误日志：$stderr"

    if ($Wait) {
        $kanbanProcess.WaitForExit()
        if ($kanbanProcess.ExitCode -ne 0) {
            throw "Kanban Debug 进程退出码：$($kanbanProcess.ExitCode)，请查看错误日志：$stderr"
        }
    }
    [pscustomobject]@{
        Mode = 'standalone'
        ProcessId = $kanbanProcess.Id
        DataDirectory = $DataDirectory
        Stdout = $stdout
        Stderr = $stderr
    }
}
finally {
    foreach ($name in $envNames) {
        if ($null -eq $savedEnv[$name]) {
            Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
        } else {
            Set-Item -LiteralPath "Env:$name" -Value $savedEnv[$name]
        }
    }
    if ($null -eq $savedPathExt) {
        Remove-Item -LiteralPath 'Env:PATHEXT' -ErrorAction SilentlyContinue
    } else {
        Set-Item -LiteralPath 'Env:PATHEXT' -Value $savedPathExt
    }
    Pop-Location
}
