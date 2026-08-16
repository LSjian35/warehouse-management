@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ========================================
echo   更新 GitHub Token
echo ========================================
echo.

:: 用 PowerShell 隐藏输入 Token 并替换到文件中
powershell -NoProfile -Command "
    $secure = Read-Host '请输入新 Token（输入时不显示）' -AsSecureString;
    $token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure));
    if ([string]::IsNullOrWhiteSpace($token)) { Write-Host 'Token 不能为空！' -ForegroundColor Red; exit 1 }
    $content = Get-Content 'public\github-api.js' -Raw;
    $newContent = $content -replace 'GITHUB_TOKEN:\s*''[^'']*''', 'GITHUB_TOKEN: '''+$token+'''';
    if ($newContent -eq $content) { Write-Host '替换失败，请手动检查文件' -ForegroundColor Red; exit 1 }
    Set-Content 'public\github-api.js' $newContent -Encoding UTF8;
    Write-Host '';
    Write-Host 'Token 已更新到 github-api.js' -ForegroundColor Green;
"

if %errorlevel% neq 0 (
    echo.
    echo 更新失败。
    pause
    exit /b 1
)

echo.
echo 正在推送到 GitHub...
"C:\Program Files\Git\cmd\git.exe" add public/github-api.js
"C:\Program Files\Git\cmd\git.exe" commit -m "Update GitHub Token"
"C:\Program Files\Git\cmd\git.exe" push origin main

if %errorlevel% neq 0 (
    echo.
    echo 推送失败，请检查网络或 Git 配置。
    pause
    exit /b 1
)

echo.
echo ========================================
echo   推送成功！
echo ========================================
echo.
echo Netlify 将在 1-2 分钟内自动重新部署。
echo 请稍后访问 https://lsjian.dpdns.org 查看。
echo.
pause
