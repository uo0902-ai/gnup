# 계남중 파일업다운 노트북 서버 - 트레이 아이콘 실행기 (검은 창 없이 시계 옆 아이콘으로 실행)
# 시작.bat 이 tray.vbs 를 거쳐 이 파일을 숨김 상태로 실행합니다.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$dir = $PSScriptRoot
Set-Location -LiteralPath $dir
$dashPort = 9001
if ($env:DASH_PORT) { $dashPort = [int]$env:DASH_PORT }
$url = "http://localhost:$dashPort"
$title = '계남중 파일업다운 서버'

# 이미 켜져 있으면 새로 켜지 않고 상태 화면만 엽니다
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'GyenamFileUpDownServerTray', [ref]$created)
if (-not $created) { Start-Process $url; exit }

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    [System.Windows.Forms.MessageBox]::Show('Node.js 가 설치되어 있지 않습니다. 사용법.txt 의 1번을 먼저 하세요.', $title) | Out-Null
    exit
}
$nodeExe = $nodeCmd.Source
$outLog = Join-Path $dir 'server-log.txt'
$errLog = Join-Path $dir 'server-error-log.txt'
$script:node = $null
$script:stopping = $false

function New-TrayIcon([bool]$on) {
    $bmp = New-Object System.Drawing.Bitmap 32, 32
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias
    if ($on) { $c = [System.Drawing.Color]::FromArgb(79, 70, 229) } else { $c = [System.Drawing.Color]::FromArgb(220, 38, 38) }
    $brush = New-Object System.Drawing.SolidBrush $c
    $g.FillEllipse($brush, 1, 1, 30, 30)
    $font = New-Object System.Drawing.Font('Malgun Gothic', 17, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $rect = New-Object System.Drawing.RectangleF 0, 1, 32, 32
    $g.DrawString([string][char]0xACC4, $font, [System.Drawing.Brushes]::White, $rect, $sf)
    $g.Dispose()
    return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$iconOn = New-TrayIcon $true
$iconOff = New-TrayIcon $false

function Start-GnupServer {
    $env:GNUP_TRAY = '1'
    $script:node = Start-Process -FilePath $nodeExe -ArgumentList 'server.js' -WorkingDirectory $dir -WindowStyle Hidden -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errLog
}

$ni = New-Object System.Windows.Forms.NotifyIcon
$ni.Icon = $iconOn
$ni.Text = $title + ' (켜짐)'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miOpen = $menu.Items.Add('상태 화면 열기')
$miRestart = $menu.Items.Add('서버 다시 켜기')
$miRestart.Enabled = $false
$menu.Items.Add('-') | Out-Null
$miQuit = $menu.Items.Add('서버 끄기')
$ni.ContextMenuStrip = $menu
$ni.Visible = $true

function Set-ServerState([bool]$running) {
    if ($running) { $ni.Icon = $iconOn; $ni.Text = $title + ' (켜짐)' } else { $ni.Icon = $iconOff; $ni.Text = $title + ' (꺼짐)' }
    $miRestart.Enabled = -not $running
}

$miOpen.add_Click({ Start-Process $url })
$ni.add_DoubleClick({ Start-Process $url })
$miRestart.add_Click({
    Start-GnupServer
    Set-ServerState $true
    $ni.ShowBalloonTip(3000, $title, '서버를 다시 켰습니다.', [System.Windows.Forms.ToolTipIcon]::Info)
})
$miQuit.add_Click({
    $script:stopping = $true
    try { if ($script:node -and -not $script:node.HasExited) { Stop-Process -Id $script:node.Id -Force } } catch {}
    $ni.Visible = $false
    $ni.Dispose()
    [System.Windows.Forms.Application]::Exit()
})

# 서버(node)가 멈추면 아이콘을 빨갛게 바꾸고 알려 줍니다
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 3000
$timer.add_Tick({
    if ($script:stopping) { return }
    if ($script:node -and $script:node.HasExited) {
        $script:node = $null
        Set-ServerState $false
        $ni.ShowBalloonTip(8000, $title, '서버가 꺼졌습니다. 이미 다른 서버가 켜져 있거나 포트를 쓰고 있을 수 있습니다. 아이콘을 우클릭해 [서버 다시 켜기]를 누르세요. (자세한 내용: server-error-log.txt)', [System.Windows.Forms.ToolTipIcon]::Warning)
    }
})
$timer.Start()

Start-GnupServer
$ni.ShowBalloonTip(4000, $title, '서버가 켜졌습니다. 아이콘을 두 번 누르면 상태 화면이 열립니다.', [System.Windows.Forms.ToolTipIcon]::Info)
[System.Windows.Forms.Application]::Run()

# 종료 정리
try { if ($script:node -and -not $script:node.HasExited) { Stop-Process -Id $script:node.Id -Force } } catch {}
try { $mutex.ReleaseMutex() } catch {}
