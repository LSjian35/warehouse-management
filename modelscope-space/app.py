"""
upload-gateway —— 浏览器分片 → 魔搭模型仓库 的搬运工

部署位置：魔搭创空间（Python 应用）
需要的环境变量：
  MODELSCOPE_REPO_ID      LSjian34/LSjian35_warehouse
  MODELSCOPE_API_TOKEN    魔搭访问令牌（需要有写权限）
  GATEWAY_SECRET          与 Netlify 共用的票据签名密钥（浏览器用的）
  UPLOAD_KEY              与 Netlify 共用的服务端密钥（删除/复制等）
  ALLOWED_ORIGINS         逗号分隔的允许来源，例如 https://lsjian.dpdns.org

鉴权：
  - /chunk、/finalize、/abort、/probe 接受 X-Upload-Key 或短期票据（X-Ticket / X-Studio-Token / ?ticket=）。
  - /delete、/copy、/move 同样接受服务端密钥或短期票据（票据由 Netlify 用 GATEWAY_SECRET 签发）。
    票据只有 1 小时有效期，仅用于网函数内部互调，比长期共享密钥更安全。

对外接口：
  GET  /                              服务状态
  GET  /probe                         健康检查
  POST /chunk     multipart           收一个分片：file, uploadId, index, total
  POST /finalize  json                拼装并提交到仓库：uploadId, destPath, total, size
  POST /abort     json                丢弃一次上传：uploadId
  POST /delete    json                删除仓库文件：paths[]
  POST /move      json                移动/改名：from_path, to_path
  POST /copy      json                复制：from_path, to_path
"""

import base64
import concurrent.futures
import hashlib
import hmac
import io
import json
import os
import shutil
import tempfile
import time
from pathlib import Path

import requests
from fastapi import FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from modelscope_hub.api import HubApi

REPO_ID = os.environ.get("MODELSCOPE_REPO_ID", "").strip()
UPLOAD_KEY = os.environ.get("UPLOAD_KEY", "").strip()
GATEWAY_SECRET = os.environ.get("GATEWAY_SECRET", "").strip()
ORIGINS = [o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "*").split(",") if o.strip()] or ["*"]
REVISION = os.environ.get("MODELSCOPE_REVISION", "master").strip()

ROOT = Path(tempfile.gettempdir()) / "ms-gateway"
ROOT.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="upload-gateway")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=False,
)

_hub = None


def hub() -> HubApi:
    """惰性初始化；token 从环境变量取，不落盘。"""
    global _hub
    if _hub is None:
        token = os.environ.get("MODELSCOPE_API_TOKEN", "").strip()
        if not token:
            raise HTTPException(500, "缺少 MODELSCOPE_API_TOKEN")
        if not REPO_ID:
            raise HTTPException(500, "缺少 MODELSCOPE_REPO_ID")
        _hub = HubApi(token=token)
    return _hub


def need_key(x_upload_key: str | None) -> None:
    if not UPLOAD_KEY:
        raise HTTPException(500, "缺少 UPLOAD_KEY")
    if x_upload_key != UPLOAD_KEY:
        raise HTTPException(401, "上传密钥不正确")


# 魔搭侧的 SDK 调用没有超时参数，网络一断就会永久挂住（表现为连接停在 CLOSE_WAIT、
# 请求永远不返回）。所有写仓库的调用都扔进线程池，最多等 timeout 秒。
_pool = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="ms-op")


def run_with_deadline(fn, timeout: float = 180.0, label: str = "调用魔搭接口"):
    fut = _pool.submit(fn)
    try:
        return fut.result(timeout=timeout)
    except concurrent.futures.TimeoutError:
        raise HTTPException(504, f"{label}超时（>{int(timeout)}s），魔搭侧没有响应，请重试") from None


def _b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def verify_ticket(ticket: str | None) -> None:
    """校验 Netlify 签发的短期上传票据（HMAC-SHA256）。"""
    if not GATEWAY_SECRET:
        raise HTTPException(500, "缺少 GATEWAY_SECRET")
    if not ticket or "." not in ticket:
        raise HTTPException(401, "缺少上传票据")
    payload, sig = ticket.rsplit(".", 1)
    expect = hmac.new(("ticket|" + GATEWAY_SECRET).encode(), payload.encode(), hashlib.sha256).digest()
    if not hmac.compare_digest(expect, _b64d(sig)):
        raise HTTPException(401, "票据无效")
    try:
        data = json.loads(_b64d(payload))
    except ValueError as e:
        raise HTTPException(401, "票据损坏") from e
    if int(data.get("exp", 0)) < int(time.time() * 1000):
        raise HTTPException(401, "票据已过期")


def allow(
    x_upload_key: str | None,
    x_ticket: str | None,
    x_studio_token: str | None = None,
    q_ticket: str | None = None,
) -> None:
    """浏览器端点：服务端密钥或合法票据都放行。

    票据来源优先级：X-Ticket 头 → X-Studio-Token 头 → ?ticket= 查询参数。
    魔搭创空间入口的 CORS 白名单不放行 X-Ticket，而 X-Studio-Token 又会在
    入口被剥掉；查询参数不触发预检，是浏览器直传唯一稳的通道。
    """
    if x_upload_key and UPLOAD_KEY and hmac.compare_digest(str(x_upload_key), UPLOAD_KEY):
        return
    verify_ticket(x_ticket or x_studio_token or q_ticket)


def safe_path(p: str) -> str:
    p = str(p or "").replace("\\", "/")
    parts = [s for s in p.split("/") if s and s not in (".", "..")]
    if not parts:
        raise HTTPException(400, "路径不合法")
    return "/".join(parts)


def upload_dir(upload_id: str) -> Path:
    clean = "".join(c for c in str(upload_id) if c.isalnum() or c in "-_")
    if not clean:
        raise HTTPException(400, "uploadId 不合法")
    d = ROOT / clean
    d.mkdir(parents=True, exist_ok=True)
    return d


def cleanup(d: Path) -> None:
    shutil.rmtree(d, ignore_errors=True)


@app.get("/")
def index():
    return {"ok": True, "service": "warehouse-upload-gateway", "repo": REPO_ID}


@app.get("/probe")
def probe(
    x_upload_key: str | None = Header(default=None),
    x_ticket: str | None = Header(default=None),
    x_studio_token: str | None = Header(default=None),
    q_ticket: str | None = Query(default=None, alias="ticket"),
):
    allow(x_upload_key, x_ticket, x_studio_token, q_ticket)
    return {"ok": True, "repo": REPO_ID, "revision": REVISION}


# ---------- 分片 ----------

@app.post("/chunk")
async def chunk(
    file: UploadFile = File(...),
    uploadId: str = Form(...),
    index: int = Form(...),
    total: int = Form(...),
    x_upload_key: str | None = Header(default=None),
    x_ticket: str | None = Header(default=None),
    x_studio_token: str | None = Header(default=None),
    q_ticket: str | None = Query(default=None, alias="ticket"),
):
    allow(x_upload_key, x_ticket, x_studio_token, q_ticket)
    if index < 0 or total <= 0 or index >= total:
        raise HTTPException(400, "分片序号越界")
    d = upload_dir(uploadId)
    data = await file.read()
    (d / f"{index:05d}.part").write_bytes(data)
    (d / "meta.json").write_text(
        json.dumps({"total": total, "index": index, "size": len(data), "at": time.time()}),
        encoding="utf-8",
    )
    return {"ok": True, "index": index, "bytes": len(data)}


class FinalizeBody(BaseModel):
    uploadId: str
    destPath: str
    total: int
    size: int = 0
    message: str = "Upload"


@app.post("/finalize")
def finalize(
    body: FinalizeBody,
    x_upload_key: str | None = Header(default=None),
    x_ticket: str | None = Header(default=None),
    x_studio_token: str | None = Header(default=None),
    q_ticket: str | None = Query(default=None, alias="ticket"),
):
    allow(x_upload_key, x_ticket, x_studio_token, q_ticket)
    d = upload_dir(body.uploadId)

    parts = sorted(d.glob("*.part"))
    if len(parts) != body.total:
        raise HTTPException(400, f"分片不齐：收到 {len(parts)}/{body.total}")

    dest = safe_path(body.destPath)
    merged = d / "merged.bin"
    written = 0
    with open(merged, "wb") as out:
        for i, p in enumerate(parts):
            if p.stem != f"{i:05d}":
                raise HTTPException(400, f"分片序号不连续，缺少第 {i} 片")
            buf = p.read_bytes()
            out.write(buf)
            written += len(buf)

    if body.size and written != body.size:
        raise HTTPException(400, f"大小不符：拼装 {written} 字节，应为 {body.size} 字节")

    try:
        res = run_with_deadline(
            lambda: hub().upload_file(
                repo_id=REPO_ID,
                repo_type="model",
                path_or_fileobj=str(merged),
                path_in_repo=dest,
                commit_message=body.message or "Upload",
                revision=REVISION,
            ),
            timeout=180,
            label="提交到魔搭",
        )
    except HTTPException:
        cleanup(d)
        raise
    except Exception as e:  # noqa: BLE001 - 原样抛给调用方
        raise HTTPException(500, f"提交到魔搭失败：{e}") from e
    finally:
        cleanup(d)

    return {"ok": True, "path": dest, "bytes": written, "commit": res}


@app.post("/abort")
def abort(
    body: dict,
    x_upload_key: str | None = Header(default=None),
    x_ticket: str | None = Header(default=None),
    x_studio_token: str | None = Header(default=None),
    q_ticket: str | None = Query(default=None, alias="ticket"),
):
    allow(x_upload_key, x_ticket, x_studio_token, q_ticket)
    cleanup(upload_dir(body.get("uploadId", "")))
    return {"ok": True}


# ---------- 仓库文件操作 ----------

def raw_url(path: str) -> str:
    from urllib.parse import quote

    safe = "/".join(quote(seg, safe="") for seg in safe_path(path).split("/"))
    return f"https://www.modelscope.cn/models/{REPO_ID}/resolve/{REVISION}/{safe}"


class OpsBody(BaseModel):
    paths: list[str] | None = None
    from_path: str | None = None
    to_path: str | None = None


@app.post("/delete")
def delete_files(
    body: OpsBody,
    x_upload_key: str | None = Header(default=None),
    x_ticket: str | None = Header(default=None),
    x_studio_token: str | None = Header(default=None),
    q_ticket: str | None = Query(default=None, alias="ticket"),
):
    allow(x_upload_key, x_ticket, x_studio_token, q_ticket)
    paths = [safe_path(p) for p in (body.paths or [])]
    if not paths:
        return {"ok": True, "deleted": 0}
    run_with_deadline(
        lambda: hub().delete_files(
            repo_id=REPO_ID,
            repo_type="model",
            file_paths=paths,
            commit_message="Delete files",
            revision=REVISION,
        ),
        timeout=120,
        label="删除文件",
    )
    return {"ok": True, "deleted": len(paths)}


def _fetch(path: str) -> bytes:
    r = requests.get(raw_url(path), timeout=600)
    if r.status_code == 404:
        raise HTTPException(404, f"源文件不存在：{path}")
    r.raise_for_status()
    return r.content


@app.post("/copy")
def copy_file(
    body: OpsBody,
    x_upload_key: str | None = Header(default=None),
    x_ticket: str | None = Header(default=None),
    x_studio_token: str | None = Header(default=None),
    q_ticket: str | None = Query(default=None, alias="ticket"),
):
    allow(x_upload_key, x_ticket, x_studio_token, q_ticket)
    src, dst = safe_path(body.from_path or ""), safe_path(body.to_path or "")
    data = _fetch(src)
    run_with_deadline(
        lambda: hub().upload_file(
            repo_id=REPO_ID,
            repo_type="model",
            path_or_fileobj=io.BytesIO(data),
            path_in_repo=dst,
            commit_message=f"Copy {src} -> {dst}",
            revision=REVISION,
        ),
        timeout=180,
        label="复制文件",
    )
    return {"ok": True, "bytes": len(data)}


@app.post("/move")
def move_file(
    body: OpsBody,
    x_upload_key: str | None = Header(default=None),
    x_ticket: str | None = Header(default=None),
    x_studio_token: str | None = Header(default=None),
    q_ticket: str | None = Query(default=None, alias="ticket"),
):
    allow(x_upload_key, x_ticket, x_studio_token, q_ticket)
    src, dst = safe_path(body.from_path or ""), safe_path(body.to_path or "")
    data = _fetch(src)
    run_with_deadline(
        lambda: hub().upload_file(
            repo_id=REPO_ID,
            repo_type="model",
            path_or_fileobj=io.BytesIO(data),
            path_in_repo=dst,
            commit_message=f"Move {src} -> {dst}",
            revision=REVISION,
        ),
        timeout=180,
        label="移动文件（写入）",
    )
    run_with_deadline(
        lambda: hub().delete_files(
            repo_id=REPO_ID,
            repo_type="model",
            file_paths=[src],
            commit_message=f"Remove {src}",
            revision=REVISION,
        ),
        timeout=120,
        label="移动文件（删除源）",
    )
    return {"ok": True, "bytes": len(data)}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "7860")))
