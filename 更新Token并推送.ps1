# 安全更新 GitHub Token 并推送
$ErrorActionPreference = "Stop"

# 读取当前文件
$filePath = "$PSScriptRoot\public\github-api.js"
$content = Get-Content -Path $filePath -Raw -Encoding UTF8

# 提示输入新 Token（隐藏输入）
Write-Host "========================================"
Write-Host "  安全更新 GitHub Token"
Write-Host "========================================"
Write-Host ""
Write-Host "请输入新生成的 GitHub Token（输入时不会显示）："
$secureToken = Read-Host -AsSecureString
$newToken = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto([System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken))

if ([string]::IsNullOrWhiteSpace($newToken)) {
    Write-Host "错误：Token 不能为空！" -ForegroundColor Red
    Read-Host "按回车键退出"
    exit 1
}

# 替换 Token
$oldTokenPattern = "GITHUB_TOKEN:\s*'[^']*'"
$newTokenLine = "GITHUB_TOKEN: '$newToken'"
$newContent = $content -replace $oldTokenPattern, $newTokenLine

# 检查是否替换成功
if ($newContent -eq $content) {
    Write-Host "错误：未能找到旧 Token 进行替换，请手动检查文件。" -ForegroundColor Red
    Read-Host "按回车键退出"
    exit 1
}

# 写回文件
Set-Content -Path $filePath -Value $newContent -Encoding UTF8 -NoNewline
Write-Host ""
Write-Host "Token 已更新到 github-api.js" -ForegroundColor Green

# Git 推送
Write-Host ""
Write-Host "正在推送到 GitHub..."
Set-Location "$PSScriptRoot"

& "C:\Program Files\Git\cmd\git.exe" add public/github-api.js
& "C:\Program Files\Git\cmd\git.exe" commit -m "Update GitHub Token"
& "C:\Program Files\Git\cmd\git.exe" push origin main

if ($LASTEXITCODE -eq 0) {
    Write-Host ""
    Write-Host "========================================" -ForegroundColor Green
    Write-Host "  推送成功！" -ForegroundColor Green
    Write-Host "========================================" -ForegroundColor Green
    Write-Host ""
    Write-Host "Netlify 将在 1-2 分钟内自动重新部署。" -ForegroundColor Yellow
    Write-Host "请稍后访问 https://lsjian.dpdns.org 查看。" -ForegroundColor Yellow
} else {
    Write-Host ""
    Write-Host "推送失败，请检查网络或 Git 配置。" -ForegroundColor Red
}

# 清除变量
$newToken = $null
[System.GC]::Collect()

Write-Host ""
Read-Host "按回车键退出"
