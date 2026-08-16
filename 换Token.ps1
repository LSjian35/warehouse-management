Write-Host "请输入新 Token（输入时不显示）："
$secure = Read-Host -AsSecureString
$token = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto([System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
$content = Get-Content "$PSScriptRoot\public\github-api.js" -Raw
$pattern = 'GITHUB_TOKEN:\s*''[^'']*'''
$replacement = "GITHUB_TOKEN: '$token'"
$newContent = $content -replace $pattern, $replacement
Set-Content "$PSScriptRoot\public\github-api.js" $newContent
Write-Host "Token 已更新"
Set-Location "$PSScriptRoot"
& "C:\Program Files\Git\cmd\git.exe" add public/github-api.js
& "C:\Program Files\Git\cmd\git.exe" commit -m "Update token"
& "C:\Program Files\Git\cmd\git.exe" push origin main
Write-Host "完成，按回车退出"
Read-Host
