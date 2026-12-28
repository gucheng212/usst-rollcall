param([string]$Sdk='C:\Program Files\Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\ModelBuilder')
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
$Sdk=(Resolve-Path -LiteralPath $Sdk).Path
$managed=$Sdk
if(Test-Path -LiteralPath (Join-Path $Sdk 'lib/net462/Microsoft.Web.WebView2.Core.dll')){
    $managed=Join-Path $Sdk 'lib/net462'
}
New-Item -Path runtime -ItemType Directory -Force | Out-Null
Copy-Item (Get-Command node.exe).Source runtime/node.exe
Copy-Item "$managed\Microsoft.Web.WebView2.Core.dll","$managed\Microsoft.Web.WebView2.WinForms.dll","$Sdk\runtimes\win-x64\native\WebView2Loader.dll" .
Add-Type -AssemblyName System.Drawing
$bmp=New-Object Drawing.Bitmap 64,64
$g=[Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode='AntiAlias'
$brush=New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(36,98,218))
$g.FillEllipse($brush,0,0,64,64)
$pen=New-Object Drawing.Pen ([Drawing.Color]::White),4
$g.DrawPolygon($pen,[Drawing.Point[]]@([Drawing.Point]::new(32,11),[Drawing.Point]::new(53,29),[Drawing.Point]::new(32,47),[Drawing.Point]::new(11,29)))
$g.DrawLines($pen,[Drawing.Point[]]@([Drawing.Point]::new(15,39),[Drawing.Point]::new(32,54),[Drawing.Point]::new(49,39)))
$icon=[Drawing.Icon]::FromHandle($bmp.GetHicon())
$stream=[IO.File]::Create((Join-Path $PWD 'desktop\Study.ico'))
$icon.Save($stream);$stream.Close();$g.Dispose();$bmp.Dispose()
& "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /codepage:65001 /win32icon:desktop\Study.ico /out:上理畅课助手.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll desktop\Study.cs
if ($LASTEXITCODE) {throw 'Build failed'}
