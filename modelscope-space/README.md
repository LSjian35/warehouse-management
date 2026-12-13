# upload-gateway（魔搭创空间）

浏览器 → 魔搭模型仓库 `LSjian34/LSjian35_warehouse` 的中转服务。

## 数据怎么走

```
浏览器 ──4MB 分片──▶ 本服务（创空间）──官方 SDK──▶ 魔搭模型仓库
   │                      ▲
   └── Netlify 只负责登录、数据库、签发上传票据
```

- 文件**不经过** Netlify：Netlify 函数有 6MB 请求体上限和 10 秒超时，传大文件必挂。
- 浏览器拿 Netlify 签发的短期票据（`X-Ticket`）直接对本服务发分片。
- 删除/复制由 Netlify 服务端调用本服务（`X-Upload-Key`），密钥不出服务端。

## 一、创建创空间

1. 打开 https://www.modelscope.cn → 右上角头像 → **创空间** → **创建**。
2. 填：
   - 名称：`upload-gateway`（可自定）
   - 可见性：**公开**
   - SDK：**Python**
   - 硬件：**CPU 免费**
3. 创建后在 **文件** 页上传本目录的 3 个文件：`app.py`、`requirements.txt`、`README.md`。

## 二、配置环境变量

在创空间 **设置 → 环境变量** 里加：

| Key | Value |
|---|---|
| `MODELSCOPE_REPO_ID` | `LSjian34/LSjian35_warehouse` |
| `MODELSCOPE_API_TOKEN` | 魔搭访问令牌（需要写权限） |
| `GATEWAY_SECRET` | 随机长字符串，**必须和 Netlify 的同名变量一致** |
| `UPLOAD_KEY` | 随机串，**必须和 Netlify 的同名变量一致**（服务端互调用） |
| `ALLOWED_ORIGINS` | `https://lsjian.dpdns.org`（本地联调可加 `http://localhost:8888`，或临时用 `*`） |

改完点 **重启**。

> `GATEWAY_SECRET` 和 `UPLOAD_KEY` 不要用同一个值，也别用弱口令；
> `ALLOWED_ORIGINS=*` 等于对全世界开放上传入口（虽然仍要票据），
> 正式环境建议写死域名。

## 三、确认启动

- 创空间 **日志** 里应出现 `Uvicorn running on http://0.0.0.0:7860`。
- 在创空间页面的「运行中」入口打开应用，访问 `/` 返回
  `{"ok":true,"service":"warehouse-upload-gateway",...}` 即成功。

## 四、Netlify 侧环境变量

| Key | Value |
|---|---|
| `MODELSCOPE_GATEWAY_BASE_URL` | 本服务的公网地址（**不要带结尾斜杠**） |
| `MODELSCOPE_REPO_ID` | `LSjian34/LSjian35_warehouse` |
| `GATEWAY_SECRET` | 与上面一致 |
| `GATEWAY_UPLOAD_KEY` | 与 `UPLOAD_KEY` 一致 |

配好后 `/api/health` 会返回 `"storage":"modelscope"`；
只配一半会退回 GitHub 存储并在 warnings 里提示。

## 接口速查

| 方法 | 路径 | 鉴权 | 用途 |
|---|---|---|---|
| GET | `/` | 无 | 服务状态 |
| GET | `/probe` | 票据或密钥 | 健康检查 |
| POST | `/chunk` | 票据或密钥 | 传一个分片（multipart：file / uploadId / index / total） |
| POST | `/finalize` | 票据或密钥 | 拼装并提交（json：uploadId / destPath / total / size） |
| POST | `/abort` | 票据或密钥 | 丢弃一次上传（json：uploadId） |
| POST | `/delete` | 密钥 | 删除文件（json：paths[]） |
| POST | `/move` | 密钥 | 改名/移动（json：from_path / to_path） |
| POST | `/copy` | 密钥 | 复制（json：from_path / to_path） |

## 本地联调

```powershell
$env:MODELSCOPE_REPO_ID='LSjian34/LSjian35_warehouse'
$env:MODELSCOPE_API_TOKEN='ms-...'
$env:GATEWAY_SECRET='dev-secret'
$env:UPLOAD_KEY='dev-key'
$env:ALLOWED_ORIGINS='*'
python app.py          # 监听 7860

# 另一个窗口
$env:GATEWAY_SECRET='dev-secret'; $env:UPLOAD_KEY='dev-key'
python test_gateway.py # 票据 → 分片 → 提交 → 直链 → 删除 全链路
```

## 已知约束

- 分片暂存在容器 `/tmp/ms-gateway/<uploadId>/`，长时间不 finalize 会占磁盘；
  创空间重启会清空，正在传的上传需要重来。
- 单次上传上限受创空间磁盘剩余空间限制（免费实例通常几十 GB）。
- 文件直链是公开的：`https://www.modelscope.cn/models/<repo>/resolve/master/<path>`。
