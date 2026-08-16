import re
import subprocess
import os
import sys

print("=" * 40)
print("  更新 GitHub Token")
print("=" * 40)
print()

# 尝试隐藏输入，如果不支持则回退到普通输入
try:
    import getpass
    token = getpass.getpass("请输入新 Token（输入时不显示）：").strip()
except Exception:
    print("提示：当前终端不支持隐藏输入，输入时会显示 Token")
    token = input("请输入新 Token：").strip()

if not token:
    print("\n错误：Token 不能为空！")
    input("按回车键退出...")
    sys.exit(1)

# 读取文件
script_dir = os.path.dirname(os.path.abspath(__file__))
file_path = os.path.join(script_dir, "public", "github-api.js")

with open(file_path, "r", encoding="utf-8") as f:
    content = f.read()

# 替换 Token
new_content = re.sub(r"GITHUB_TOKEN:\s*'[^']*'", f"GITHUB_TOKEN: '{token}'", content)

if new_content == content:
    print("\n错误：未能找到旧 Token，请手动检查文件。")
    input("按回车键退出...")
    sys.exit(1)

# 写回文件
with open(file_path, "w", encoding="utf-8") as f:
    f.write(new_content)

print("\nToken 已更新到 github-api.js")

# Git 推送
print("\n正在推送到 GitHub...")
os.chdir(script_dir)

git_exe = r"C:\Program Files\Git\cmd\git.exe"

subprocess.run([git_exe, "add", "public/github-api.js"], check=False)
subprocess.run([git_exe, "commit", "-m", "Update GitHub Token"], check=False)
result = subprocess.run([git_exe, "push", "origin", "main"], check=False)

if result.returncode == 0:
    print("\n" + "=" * 40)
    print("  推送成功！")
    print("=" * 40)
    print("\nNetlify 将在 1-2 分钟内自动重新部署。")
    print("请稍后访问 https://lsjian.dpdns.org 查看。")
else:
    print("\n推送失败，请检查网络或 Git 配置。")

# 清除变量
del token

print()
input("按回车键退出...")
