// ==================== 仓库管理后端 ====================
// 所有对 GitHub 的「写操作」都经过这里。
// GITHUB_TOKEN 和 ADMIN_PASSWORD 只存在于 Netlify 环境变量，绝不下发到浏览器。
//
// 环境变量（Netlify → Site settings → Environment variables）：
//   GITHUB_TOKEN     Contents: Read and write 的 Fine-grained PAT
//   ADMIN_PASSWORD   管理员密码（自己定，建议 16 位以上）
//   GITHUB_OWNER     可选，默认 LSjian35
//   GITHUB_REPO      可选，默认 warehouse-management
//   GITHUB_BRANCH    可选，默认 main
//
// 会话机制：登录成功后返回一个 HMAC 签名的 token（默认 12 小时有效），
// 浏览器把它放在 Authorization: Bearer <token> 里。
// 签名密钥由 ADMIN_PASSWORD 派生，改密码会让所有旧会话立刻失效。

const crypto = require('crypto');

const OWNER = process.env.GITHUB_OWNER || 'LSjian35';
const REPO = process.env.GITHUB_REPO || 'warehouse-management';
const BRANCH = process.env.GITHUB_BRANCH || 'main';
const DB_FILE = 'serverless-db.json';
const FILES_DIR = 'files';
const TOKEN = process.env.GITHUB_TOKEN || '';
const PASSWORD = process.env.ADMIN_PASSWORD || '';

// ---------- 存储后端：魔搭（默认）或 GitHub（旧） ----------
// 配了 MODELSCOPE_GATEWAY_BASE_URL + MODELSCOPE_REPO_ID 就走魔搭：
//   浏览器 → 魔搭创空间（upload-gateway）→ 魔搭模型仓库
// Netlify 函数只负责：登录、数据库、签发上传票据、以及代替浏览器做删除/复制。
// 没配就退回原来的 GitHub 直存，线上线下都能跑。
const MS_GATEWAY = (process.env.MODELSCOPE_GATEWAY_BASE_URL || '').replace(/\/+$/, '');
const MS_REPO_ID = process.env.MODELSCOPE_REPO_ID || '';
const MS_UPLOAD_KEY = process.env.GATEWAY_UPLOAD_KEY || '';
// 票据签名密钥：Netlify 与创空间必须配同一个值
const MS_SECRET = process.env.GATEWAY_SECRET || PASSWORD;
const USE_MODELSCOPE = !!(MS_GATEWAY && MS_REPO_ID);
const MS_REVISION = process.env.MODELSCOPE_REVISION || 'master';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 小时
const TICKET_TTL_MS = 60 * 60 * 1000;       // 上传票据 1 小时

// ---------- 工具 ----------

function json(statusCode, body) {
    return {
        statusCode,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        },
        body: JSON.stringify(body)
    };
}

function fail(statusCode, message) {
    return json(statusCode, { error: message });
}

function sign(payload) {
    const secret = crypto.createHash('sha256').update('wh|' + PASSWORD).digest();
    return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

function makeSession() {
    const payload = Buffer.from(JSON.stringify({
        exp: Date.now() + SESSION_TTL_MS,
        nonce: crypto.randomBytes(8).toString('hex')
    })).toString('base64url');
    return payload + '.' + sign(payload);
}

// 返回 true 表示会话有效
function verifySession(authorization) {
    if (!authorization || !authorization.startsWith('Bearer ')) return false;
    const raw = authorization.slice(7).trim();
    const dot = raw.lastIndexOf('.');
    if (dot < 1) return false;
    const payload = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);

    let expected;
    try { expected = sign(payload); } catch (e) { return false; }

    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    if (!crypto.timingSafeEqual(a, b)) return false;

    try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        return typeof data.exp === 'number' && data.exp > Date.now();
    } catch (e) {
        return false;
    }
}

// 恒定时间比较密码，避免计时侧信道
function passwordMatches(input) {
    if (!PASSWORD || typeof input !== 'string') return false;
    const a = crypto.createHash('sha256').update(input).digest();
    const b = crypto.createHash('sha256').update(PASSWORD).digest();
    return crypto.timingSafeEqual(a, b);
}

function encodePath(filePath) {
    return filePath.split('/').map(encodeURIComponent).join('/');
}

// 清理文件名，阻止 ../ 之类的路径穿越
function safeName(name) {
    return String(name)
        .replace(/\\/g, '/')
        .split('/')
        .filter(seg => seg && seg !== '.' && seg !== '..')
        .join('/');
}

// ---------- GitHub 调用（服务端专用，带 Token） ----------

async function gh(path, method = 'GET', body = null) {
    const headers = {
        'Authorization': 'token ' + TOKEN,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'warehouse-fn'
    };
    if (body) headers['Content-Type'] = 'application/json';

    const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : null
    });

    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }

    if (!res.ok) {
        const err = new Error((data && data.message) || `GitHub ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return { status: res.status, data };
}

function getDownloadUrl(filePath) {
    if (USE_MODELSCOPE) return modelScopeUrl(filePath);
    // raw 与 jsdelivr 都能用；这里给 raw 直链，兼容性最好
    return `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${encodePath(filePath)}`;
}

// ---------- 魔搭：直链、网关调用、上传票据 ----------

// 公开直链。魔搭会按扩展名给出正确的 Content-Type，且支持 Range，
// 所以图片/PDF/视频预览和断点下载都能直接用。
function modelScopeUrl(filePath) {
    return `https://www.modelscope.cn/models/${MS_REPO_ID}/resolve/${MS_REVISION}/${encodePath(filePath)}`;
}

// 从数据库记录的 url 反推仓库内路径（老记录没有 path 字段时用）
function pathFromUrl(url, name) {
    const s = String(url || '');
    const marker = `/resolve/${MS_REVISION}/`;
    const i = s.indexOf(marker);
    if (i >= 0) {
        try { return decodeURIComponent(s.slice(i + marker.length)); } catch (e) { return s.slice(i + marker.length); }
    }
    const m = s.match(/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/(.+)$/);
    if (m) {
        try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
    }
    return `${FILES_DIR}/${safeName(name || '')}`;
}

function filePathOf(record) {
    if (record && record.path) return record.path;
    return pathFromUrl(record && record.url, record && record.name);
}

// 服务端调用创空间（删除/复制/移动），密钥只在服务端。
// 新站点没有单独配 GATEWAY_UPLOAD_KEY，所以同时带上短期票据（?ticket=）：
// 网关的 /delete、/copy、/move 也接受票据校验；配了 key 就两个都带，兼容旧版网关。
async function gateway(path, body) {
    if (!USE_MODELSCOPE) throw new Error('未配置魔搭网关');
    const sep = path.includes('?') ? '&' : '?';
    const headers = { 'Content-Type': 'application/json' };
    if (MS_UPLOAD_KEY) headers['X-Upload-Key'] = MS_UPLOAD_KEY;
    const res = await fetch(MS_GATEWAY + path + sep + 'ticket=' + encodeURIComponent(makeTicket()), {
        method: 'POST',
        headers,
        body: JSON.stringify(body || {})
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok) {
        const err = new Error((data && (data.detail || data.error)) || `网关 ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return data;
}

// 上传票据：浏览器拿它直接对创空间发分片，不用经过 Netlify 的 6MB 限制。
// 票据本身是 HMAC 签名，创空间用同一个 GATEWAY_SECRET 校验，过期即废。
function makeTicket() {
    const payload = Buffer.from(JSON.stringify({
        exp: Date.now() + TICKET_TTL_MS,
        nonce: crypto.randomBytes(8).toString('hex')
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', 'ticket|' + MS_SECRET).update(payload).digest('base64url');
    return payload + '.' + sig;
}

// ---------- 数据库读写 ----------

async function loadDb() {
    const result = await gh(`/contents/${encodeURIComponent(DB_FILE)}?ref=${BRANCH}`);
    if (!result.data || !result.data.content) throw new Error('数据库文件读取失败');
    const content = Buffer.from(result.data.content, 'base64').toString('utf8');
    return { data: JSON.parse(content), sha: result.data.sha };
}

async function saveDb(data, sha) {
    const payload = {
        message: 'Update database',
        content: Buffer.from(JSON.stringify(data, null, 2), 'utf8').toString('base64'),
        branch: BRANCH
    };
    if (sha) payload.sha = sha;

    try {
        const result = await gh(`/contents/${encodeURIComponent(DB_FILE)}`, 'PUT', payload);
        return result.data.content.sha;
    } catch (e) {
        // 409/422 视为 SHA 冲突，重新取一次再重试
        if (e.status === 409 || e.status === 422) {
            const fresh = await gh(`/contents/${encodeURIComponent(DB_FILE)}?ref=${BRANCH}`);
            if (fresh.data && fresh.data.sha) {
                payload.sha = fresh.data.sha;
                const retry = await gh(`/contents/${encodeURIComponent(DB_FILE)}`, 'PUT', payload);
                return retry.data.content.sha;
            }
        }
        throw e;
    }
}

// 整体覆盖写：读最新 SHA 再写，避免用过期 SHA 硬覆盖
async function writeDb(data) {
    let sha = null;
    try {
        const fresh = await gh(`/contents/${encodeURIComponent(DB_FILE)}?ref=${BRANCH}`);
        if (fresh.data && fresh.data.sha) sha = fresh.data.sha;
    } catch (e) {
        // 文件还不存在——直接新建
    }
    return await saveDb(data, sha);
}

// ---------- 文件写入（GitHub contents API 封装） ----------

async function getFileSha(filePath) {
    try {
        const res = await gh(`/contents/${encodePath(filePath)}?ref=${BRANCH}`);
        return (res.data && res.data.sha) || null;
    } catch (e) {
        if (e.status === 404) return null;
        throw e;
    }
}

async function putFile(filePath, base64Content, message) {
    const sha = await getFileSha(filePath);
    const payload = { message, content: base64Content, branch: BRANCH };
    if (sha) payload.sha = sha;
    const res = await gh(`/contents/${encodePath(filePath)}`, 'PUT', payload);
    return (res.data && res.data.content && res.data.content.sha) || null;
}

// 读文件内容（base64）。
// 注意：Contents API 只对 **小于 1MB** 的文件内联返回 content；
// 达到 1MB 时返回 content:"" / encoding:"none"，必须改用 Blob API（上限 100MB）。
// 分片正好是 1MB，所以之前的实现在这里全军覆没 —— 这就是"读取失败"的来源。
async function readFileBase64(filePath) {
    let res;
    try {
        res = await gh(`/contents/${encodePath(filePath)}?ref=${BRANCH}`);
    } catch (e) {
        throw new Error(`读取失败(${e.status || '?'}): ${filePath}`);
    }
    const d = res.data || {};
    if (d.content && d.encoding !== 'none') return d.content;
    if (d.sha) {
        const blob = await gh(`/git/blobs/${d.sha}`);
        const b = blob.data || {};
        if (b.content) return b.content;
    }
    throw new Error(`读取失败(内容为空): ${filePath}`);
}

async function deleteFileAt(filePath) {
    const sha = await getFileSha(filePath);
    if (!sha) return;
    await gh(`/contents/${encodePath(filePath)}`, 'DELETE', {
        message: 'Remove ' + filePath,
        sha,
        branch: BRANCH
    });
}

// ---------- 大文件分片上传 ----------
// Netlify Function 入站请求体上限 6MB，超过就 413。
// 所以大文件由浏览器切成若干片，逐片经由本函数写进仓库的临时目录，
// 最后再单独调一次 assemble 把分片拼回完整文件。

const CHUNK_ROOT = `${FILES_DIR}/.chunks`;

// 批次编号可能较长，为避免单条请求路径过长，把它从中间劈成两段作为目录
function chunkDir(uploadId) {
    const id = safeName(uploadId);
    if (!id) throw new Error('上传批次编号不合法');
    const half = Math.ceil(id.length / 2);
    return { first: id.slice(0, half), rest: id.slice(half), dir: `${CHUNK_ROOT}/${id.slice(0, half)}/${id.slice(half)}` };
}

function chunkFileName(index) {
    const idx = parseInt(index);
    if (!(idx >= 0)) throw new Error('分片序号不合法');
    return `part-${String(idx).padStart(4, '0')}`;
}

function chunkFilePath(uploadId, index) {
    return `${chunkDir(uploadId).dir}/${chunkFileName(index)}`;
}

function pendingPath(uploadId) {
    const { first, rest } = chunkDir(uploadId);
    return `${CHUNK_ROOT}/${first}/${rest}.json`;
}

async function readPending(uploadId) {
    try {
        const res = await gh(`/contents/${encodePath(pendingPath(uploadId))}?ref=${BRANCH}`);
        if (!res.data || !res.data.content) return [];
        const parsed = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        if (e.status === 404) return [];
        throw e;
    }
}

// 兼容旧格式（数字数组）与新格式（{i, sha, size} 对象数组）
function normalizePending(list) {
    const out = [];
    for (const item of list) {
        if (typeof item === 'number') {
            if (Number.isInteger(item) && item >= 0) out.push({ i: item });
        } else if (item && Number.isInteger(item.i) && item.i >= 0) {
            out.push({ i: item.i, sha: item.sha || null, size: item.size || 0 });
        }
    }
    return out;
}

async function writePending(uploadId, list) {
    await putFile(
        pendingPath(uploadId),
        Buffer.from(JSON.stringify(list), 'utf8').toString('base64'),
        'Update chunk index'
    );
}

async function handleChunkUpload(body) {
    const { uploadId, index, base64 } = body;
    if (!uploadId) throw new Error('缺少 uploadId');
    if (!base64) throw new Error('缺少分片内容');

    const idx = parseInt(index);
    if (!(idx >= 0)) throw new Error('分片序号不合法');

    const clean = String(base64).replace(/\s/g, '');
    const chunkBytes = Buffer.from(clean, 'base64').length;

    // putFile 会把新 blob 的 sha 带回来，合并时直接用 Blob API 取，省一次请求
    const blobSha = await putFile(chunkFilePath(uploadId, idx), clean, `Upload chunk ${idx}`);

    // 记录已收到的分片（幂等：重复传同一片不会重复记录，只更新 sha）
    const list = normalizePending(await readPending(uploadId));
    const existing = list.find(x => x.i === idx);
    if (existing) {
        existing.sha = blobSha || existing.sha;
        existing.size = chunkBytes;
    } else {
        list.push({ i: idx, sha: blobSha, size: chunkBytes });
    }
    list.sort((a, b) => a.i - b.i);
    await writePending(uploadId, list);
    return { ok: true, index: idx, received: list.length };
}

// 按索引取回一个分片：优先用记录里的 blob sha 直连 Blob API，否则回退到内容接口
async function readChunk(uploadId, index, entry) {
    if (entry && entry.sha) {
        try {
            const blob = await gh(`/git/blobs/${entry.sha}`);
            const c = blob.data && blob.data.content;
            if (c) {
                const buf = Buffer.from(String(c).replace(/\s/g, ''), 'base64');
                if (!entry.size || buf.length === entry.size) return buf;
            }
        } catch (e) {
            // Blob API 失败就回退，不要直接死掉
        }
    }
    const b64 = await readFileBase64(chunkFilePath(uploadId, index));
    return Buffer.from(String(b64).replace(/\s/g, ''), 'base64');
}

// 放弃一次分片上传：把已传上去的分片和索引都删掉
async function handleChunkAbort(body) {
    const { uploadId } = body;
    if (!uploadId) throw new Error('缺少 uploadId');
    const total = parseInt(body.total) || 0;
    const pending = normalizePending(await readPending(uploadId));
    const maxIndex = Math.max(total, ...pending.map(x => x.i + 1), 0);
    await Promise.all(
        Array.from({ length: maxIndex }, (_, i) =>
            deleteFileAt(chunkFilePath(uploadId, i)).catch(() => {})
        )
    );
    await deleteFileAt(pendingPath(uploadId)).catch(() => {});
    return { ok: true, removed: maxIndex };
}

async function handleAssemble(body) {
    // 魔搭模式：文件已经由浏览器直接传到创空间并提交进仓库了，
    // 这里只需要核对路径、写一条数据库记录。
    if (USE_MODELSCOPE) return await recordModelScopeFile(body);

    const { uploadId, name, size, mime, parent_id, parent_type } = body;
    const total = parseInt(body.total);
    if (!uploadId) throw new Error('缺少 uploadId');
    if (!(total > 0)) throw new Error('缺少分片数量');

    const clean = safeName(name);
    if (!clean) throw new Error('文件名不合法');
    const filePath = `${FILES_DIR}/${clean}`;

    // 校验分片齐全，避免拼出半个文件
    const pending = normalizePending(await readPending(uploadId));
    const byIndex = new Map(pending.map(x => [x.i, x]));
    for (let i = 0; i < total; i++) {
        if (!byIndex.has(i)) {
            const err = new Error(`第 ${i + 1}/${total} 片缺失，请重新上传`);
            err.status = 400;
            throw err;
        }
    }

    // 并行取回所有分片
    const parts = await Promise.all(
        Array.from({ length: total }, (_, i) => readChunk(uploadId, i, byIndex.get(i)))
    );
    const merged = Buffer.concat(parts);

    // 大小校验：防止分片丢失导致拼出半个文件
    const expected = parseInt(size) || 0;
    if (expected && merged.length !== expected) {
        const got = parts.map((p, i) => `${i}:${p.length}`).join(' ');
        throw new Error(`分片不完整：合并后 ${merged.length} 字节，原文件 ${expected} 字节（各片 ${got}）`);
    }

    await putFile(filePath, merged.toString('base64'), `Upload ${clean}`);

    const { data, sha } = await loadDb();
    const overwriteId = body.overwrite_id !== undefined && body.overwrite_id !== null && body.overwrite_id !== ''
        ? parseInt(body.overwrite_id) : null;
    if (overwriteId !== null && !isNaN(overwriteId)) {
        const oi = data.files.findIndex(f => f.id === overwriteId);
        if (oi >= 0) {
            const updated = Object.assign({}, data.files[oi], {
                name,
                original_name: name,
                url: getDownloadUrl(filePath),
                size: merged.length,
                type: mime || data.files[oi].type || '',
                parent_id: parseInt(parent_id),
                parent_type: parent_type,
                updated_at: new Date().toISOString()
            });
            data.files[oi] = updated;
            await saveDb(data, sha);
            await Promise.all(
                Array.from({ length: total }, (_, i) =>
                    deleteFileAt(chunkFilePath(uploadId, i)).catch(() => {})
                )
            );
            await deleteFileAt(pendingPath(uploadId)).catch(() => {});
            return updated;
        }
    }
    const record = {
        id: data.nextId.file++,
        name,
        original_name: name,
        url: getDownloadUrl(filePath),
        size: merged.length,
        type: mime || '',
        parent_id: parseInt(parent_id),
        parent_type: parent_type,
        created_at: new Date().toISOString()
    };
    data.files.push(record);
    await saveDb(data, sha);

    // 清理临时分片与索引；失败不影响上传结果
    await Promise.all(
        Array.from({ length: total }, (_, i) =>
            deleteFileAt(chunkFilePath(uploadId, i)).catch(() => {})
        )
    );
    await deleteFileAt(pendingPath(uploadId)).catch(() => {});

    return record;
}

// ---------- 业务逻辑 ----------

// 魔搭模式下的「上传完成」：创空间已经写好文件，这里落库。
// 传了 overwrite_id 就复用原记录（同名覆盖上传），否则新增一条。
async function recordModelScopeFile(body) {
    const { name, size, mime, parent_id, parent_type, overwrite_id } = body;
    const clean = safeName(name);
    if (!clean) throw new Error('文件名不合法');

    const filePath = body.path ? safeName(body.path) : `${FILES_DIR}/${clean}`;
    if (!filePath) throw new Error('路径不合法');

    const { data, sha } = await loadDb();

    const overwriteId = overwrite_id !== undefined && overwrite_id !== null && overwrite_id !== ''
        ? parseInt(overwrite_id) : null;
    if (overwriteId !== null && !isNaN(overwriteId)) {
        const idx = data.files.findIndex(f => f.id === overwriteId);
        if (idx >= 0) {
            const old = data.files[idx];
            const updated = Object.assign({}, old, {
                name,
                original_name: name,
                path: filePath,
                url: getDownloadUrl(filePath),
                size: parseInt(size) || 0,
                type: mime || old.type || '',
                parent_id: parent_id !== undefined ? parseInt(parent_id) : old.parent_id,
                parent_type: parent_type || old.parent_type,
                updated_at: new Date().toISOString()
            });
            data.files[idx] = updated;
            await saveDb(data, sha);
            return updated;
        }
        // 原记录已被删掉：退回普通新增，避免覆盖动作把上传结果丢掉
    }

    const record = {
        id: data.nextId.file++,
        name,
        original_name: name,
        path: filePath,
        url: getDownloadUrl(filePath),
        size: parseInt(size) || 0,
        type: mime || '',
        parent_id: parseInt(parent_id),
        parent_type: parent_type,
        created_at: new Date().toISOString()
    };
    data.files.push(record);
    await saveDb(data, sha);
    return record;
}

async function handleCreate(type, body) {
    const { data, sha } = await loadDb();

    if (type === 'project') {
        const project = {
            id: data.nextId.project++,
            name: body.name,
            created_at: new Date().toISOString()
        };
        data.projects.push(project);
        await saveDb(data, sha);
        return project;
    }

    if (type === 'folder') {
        const folder = {
            id: data.nextId.folder++,
            name: body.name,
            project_id: parseInt(body.project_id),
            parent_folder_id: body.parent_folder_id ? parseInt(body.parent_folder_id) : null,
            created_at: new Date().toISOString()
        };
        data.folders.push(folder);
        await saveDb(data, sha);
        return folder;
    }

    if (type === 'file') {
        if (USE_MODELSCOPE) {
            throw new Error('新版上传已改走分片通道，请刷新页面后重试');
        }
        const { name, base64, size, mime, parent_id, parent_type } = body;
        if (!name || !base64) throw new Error('缺少文件名或内容');

        const clean = safeName(name);
        if (!clean) throw new Error('文件名不合法');
        const filePath = `${FILES_DIR}/${clean}`;
        const encoded = encodePath(filePath);

        // 已存在则取 SHA（覆盖上传）
        let fileSha = null;
        try {
            const existing = await gh(`/contents/${encoded}?ref=${BRANCH}`);
            if (existing.data && existing.data.sha) fileSha = existing.data.sha;
        } catch (e) {
            if (e.status !== 404) throw e;
        }

        const putPayload = {
            message: fileSha ? `Update ${clean}` : `Upload ${clean}`,
            content: base64,
            branch: BRANCH
        };
        if (fileSha) putPayload.sha = fileSha;
        await gh(`/contents/${encoded}`, 'PUT', putPayload);

        const overwriteId = body.overwrite_id !== undefined && body.overwrite_id !== null && body.overwrite_id !== ''
            ? parseInt(body.overwrite_id) : null;
        if (overwriteId !== null && !isNaN(overwriteId)) {
            const oi = data.files.findIndex(f => f.id === overwriteId);
            if (oi >= 0) {
                const updated = Object.assign({}, data.files[oi], {
                    name,
                    original_name: name,
                    url: getDownloadUrl(filePath),
                    size: size || 0,
                    type: mime || data.files[oi].type || '',
                    parent_id: parseInt(parent_id),
                    parent_type: parent_type,
                    updated_at: new Date().toISOString()
                });
                data.files[oi] = updated;
                await saveDb(data, sha);
                return updated;
            }
        }

        const record = {
            id: data.nextId.file++,
            name,
            original_name: name,
            url: getDownloadUrl(filePath),
            size: size || 0,
            type: mime || '',
            parent_id: parseInt(parent_id),
            parent_type: parent_type,
            created_at: new Date().toISOString()
        };
        data.files.push(record);
        await saveDb(data, sha);
        return record;
    }

    throw new Error('未知的创建类型: ' + type);
}

async function handlePatch(type, id, body) {
    const { data, sha } = await loadDb();
    const nid = parseInt(id);

    if (type === 'project') {
        const project = data.projects.find(p => p.id === nid);
        if (!project) throw new Error('项目不存在');
        if (body.name !== undefined) project.name = body.name;
        await saveDb(data, sha);
        return project;
    }

    if (type === 'folder') {
        const folder = data.folders.find(f => f.id === nid);
        if (!folder) throw new Error('文件夹不存在');

        if (body.parent_folder_id !== undefined) {
            const target = body.parent_folder_id ? parseInt(body.parent_folder_id) : null;
            if (target === nid) throw new Error('不能移动到自身');
            if (target !== null) {
                const isDescendant = (parentId, childId) => {
                    for (const child of data.folders.filter(f => f.parent_folder_id === parentId)) {
                        if (child.id === childId) return true;
                        if (isDescendant(child.id, childId)) return true;
                    }
                    return false;
                };
                if (isDescendant(nid, target)) throw new Error('不能移动到子文件夹中');
            }
            folder.parent_folder_id = target;
        }
        if (body.name !== undefined) folder.name = body.name;
        await saveDb(data, sha);
        return folder;
    }

    if (type === 'file') {
        const file = data.files.find(f => f.id === nid);
        if (!file) throw new Error('文件不存在');
        if (body.parent_id !== undefined) file.parent_id = parseInt(body.parent_id);
        if (body.parent_type !== undefined) file.parent_type = body.parent_type;
        if (body.name !== undefined) {
            file.name = body.name;
            file.original_name = body.name;
        }
        await saveDb(data, sha);
        return file;
    }

    throw new Error('未知的修改类型: ' + type);
}

async function handleDelete(type, id) {
    const { data, sha } = await loadDb();
    const nid = parseInt(id);

    // 被删掉的实体文件（用于魔搭侧清理，避免占着空间）
    const removed = [];

    if (type === 'project') {
        const gone = data.files.filter(f => f.parent_id === nid && f.parent_type === 'project');
        removed.push(...gone);
        data.files = data.files.filter(f => !(f.parent_id === nid && f.parent_type === 'project'));
        data.folders = data.folders.filter(f => f.project_id !== nid);
        data.projects = data.projects.filter(p => p.id !== nid);
        await saveDb(data, sha);
        const purgeErrors = await purgeBlobs(removed);
        return { message: '项目已删除', purgeErrors };
    }

    if (type === 'folder') {
        const collect = (parentId) => {
            const ids = [parentId];
            for (const child of data.folders.filter(f => f.parent_folder_id === parentId)) {
                ids.push(...collect(child.id));
            }
            return ids;
        };
        const all = collect(nid);
        const gone = data.files.filter(f => !(f.parent_type !== 'folder' || !all.includes(f.parent_id)));
        removed.push(...gone);
        data.files = data.files.filter(f => !(f.parent_type === 'folder' && all.includes(f.parent_id)));
        data.folders = data.folders.filter(f => !all.includes(f.id));
        await saveDb(data, sha);
        const purgeErrors = await purgeBlobs(removed);
        return { message: '文件夹已删除', purgeErrors };
    }

    if (type === 'file') {
        const gone = data.files.filter(f => f.id === nid);
        removed.push(...gone);
        data.files = data.files.filter(f => f.id !== nid);
        await saveDb(data, sha);
        const purgeErrors = await purgeBlobs(removed);
        return { message: '文件已删除', purgeErrors };
    }

    throw new Error('未知的删除类型: ' + type);
}

// 批量删除：一次 loadDb + 一次 saveDb，把选中的项目/文件夹/文件在内存里全部剔除。
// 前端串行 N 次单删会超 10 秒函数上限，只成功头几个；这里合成一次提交。
async function handleDeleteBatch(items) {
    const { data, sha } = await loadDb();
    const removed = [];
    let deleted = 0;

    const removeProject = (nid) => {
        const gone = data.files.filter(f => f.parent_id === nid && f.parent_type === 'project');
        removed.push(...gone);
        data.files = data.files.filter(f => !(f.parent_id === nid && f.parent_type === 'project'));
        data.folders = data.folders.filter(f => f.project_id !== nid);
        data.projects = data.projects.filter(p => p.id !== nid);
    };

    const removeFolder = (nid) => {
        const collect = (parentId) => {
            const ids = [parentId];
            for (const child of data.folders.filter(f => f.parent_folder_id === parentId)) {
                ids.push(...collect(child.id));
            }
            return ids;
        };
        const all = collect(nid);
        if (!data.folders.some(f => f.id === nid)) return; // 已被父级连带删除
        removed.push(...data.files.filter(f => f.parent_type === 'folder' && all.includes(f.parent_id)));
        data.files = data.files.filter(f => !(f.parent_type === 'folder' && all.includes(f.parent_id)));
        data.folders = data.folders.filter(f => !all.includes(f.id));
    };

    for (const it of items) {
        const nid = parseInt(it && it.id);
        if (!nid) continue;
        if (it.type === 'project') removeProject(nid);
        else if (it.type === 'folder') removeFolder(nid);
        else if (it.type === 'file') {
            const gone = data.files.filter(f => f.id === nid);
            if (gone.length) {
                removed.push(...gone);
                data.files = data.files.filter(f => f.id !== nid);
            }
        }
        deleted++;
    }

    await saveDb(data, sha);
    // 物理文件清理可能较慢，不让它拖垮响应；失败也不影响记录已删除
    try { await purgeBlobs(removed); } catch (e) { console.error('[api] 批量删除清理物理文件失败:', e.message); }
    return { message: `已删除 ${deleted} 个项目`, deleted };
}

// 删除魔搭仓库里的实体文件。记录已经删了，物理文件删不掉不该让整个删除失败，
// 但会把错误返回给前端做提示（残留能靠后台清理）。
async function purgeBlobs(records) {
    if (!USE_MODELSCOPE || !records || !records.length) return [];
    // 同一条物理文件可能被多个记录共用（复制出来的副本），先去重
    const seen = new Set();
    const paths = [];
    for (const r of records) {
        const p = filePathOf(r);
        if (!p || seen.has(p)) continue;
        seen.add(p);
        paths.push(p);
    }
    if (!paths.length) return [];

    // 其它记录还在引用同一路径的，不能删
    const { data } = await loadDb();
    const stillUsed = new Set(data.files.map(filePathOf));
    const deletable = paths.filter(p => !stillUsed.has(p));
    if (!deletable.length) return [];

    const errors = [];
    for (let i = 0; i < deletable.length; i += 50) {
        const chunk = deletable.slice(i, i + 50);
        try {
            await gateway('/delete', { paths: chunk });
        } catch (e) {
            console.error('[api] 删除魔搭文件失败:', e.message, chunk);
            errors.push(e.message || '网关删除失败');
        }
    }
    return errors;
}

// 复制：只复制数据库记录，实体文件与原件共用同一个 blob，
// 所以复制一个几十 MB 的文件也是瞬间完成、不额外占仓库空间。
// 复制时给副本起名：xxx.html -> xxx - 副本.html
function copyName(name) {
    const s = String(name || '未命名');
    const dot = s.lastIndexOf('.');
    if (dot > 0) return s.slice(0, dot) + ' - 副本' + s.slice(dot);
    return s + ' - 副本';
}

async function handleCopy(type, id, body) {
    const { data, sha } = await loadDb();
    const nid = parseInt(id);

    if (type === 'file') {
        const src = data.files.find(f => f.id === nid);
        if (!src) { const e = new Error('文件不存在'); e.status = 404; throw e; }
        const newName = body.name || copyName(src.name);
        const record = Object.assign({}, src, {
            id: data.nextId.file++,
            name: newName,
            original_name: newName,
            parent_id: body.parent_id !== undefined ? parseInt(body.parent_id) : src.parent_id,
            parent_type: body.parent_type || src.parent_type,
            created_at: new Date().toISOString()
        });
        data.files.push(record);
        await saveDb(data, sha);
        return record;
    }

    if (type === 'folder') {
        const src = data.folders.find(f => f.id === nid);
        if (!src) { const e = new Error('文件夹不存在'); e.status = 404; throw e; }

        const targetParent = body.parent_folder_id !== undefined
            ? (body.parent_folder_id ? parseInt(body.parent_folder_id) : null)
            : src.parent_folder_id;
        const targetProject = body.project_id !== undefined ? parseInt(body.project_id) : src.project_id;

        // 先做快照，避免边遍历边往同一个数组里 push
        const foldersSnap = data.folders.slice();
        const filesSnap = data.files.slice();
        const idMap = new Map();
        const created = [];

        const cloneFolder = (folder, parentFolderId, name) => {
            const nf = {
                id: data.nextId.folder++,
                name,
                project_id: targetProject,
                parent_folder_id: parentFolderId,
                created_at: new Date().toISOString()
            };
            data.folders.push(nf);
            created.push(nf);
            idMap.set(folder.id, nf.id);
            return nf;
        };

        const rootNew = cloneFolder(src, targetParent, body.name || copyName(src.name));

        const walk = (oldId) => {
            for (const child of foldersSnap.filter(f => f.parent_folder_id === oldId)) {
                if (idMap.has(child.id)) continue;
                cloneFolder(child, idMap.get(oldId), copyName(child.name));
                walk(child.id);
            }
        };
        walk(src.id);

        // 复制挂在这些文件夹下的文件记录（共用 blob）
        for (const f of filesSnap) {
            if (f.parent_type !== 'folder' || !idMap.has(f.parent_id)) continue;
            data.files.push(Object.assign({}, f, {
                id: data.nextId.file++,
                parent_id: idMap.get(f.parent_id),
                parent_type: 'folder',
                created_at: new Date().toISOString()
            }));
        }

        await saveDb(data, sha);
        return { folder: rootNew, folders: created.length };
    }

    throw new Error('未知的复制类型: ' + type);
}

// ---------- 入口 ----------

exports.handler = async (event) => {
    // Netlify 会把 /api/xxx 重写成 /.netlify/functions/api/xxx
    const rawPath = event.path || '';
    const sub = rawPath.replace(/^\/\.netlify\/functions\/api/, '').replace(/^\/api/, '');
    const segments = sub.split('/').filter(Boolean);

    const method = event.httpMethod;
    const auth = event.headers['authorization'] || event.headers['Authorization'];

    // 健康检查：不需要登录，也不泄露 Token 的内容，只报告"配没配"
    // 放在环境变量校验之前，这样配置缺失时前端也能看到具体原因
    if (method === 'GET' && segments[0] === 'health') {
        const warnings = [];
        if (!TOKEN) warnings.push('未配置 GITHUB_TOKEN，所有写操作都会失败');
        if (!PASSWORD) warnings.push('未配置 ADMIN_PASSWORD，无法登录');
        if (PASSWORD && PASSWORD.length < 8) warnings.push('ADMIN_PASSWORD 太短，建议至少 8 位');
        if (!USE_MODELSCOPE && (process.env.MODELSCOPE_GATEWAY_BASE_URL || process.env.MODELSCOPE_REPO_ID)) {
            warnings.push('魔搭配置不完整，暂时仍用 GitHub 存储');
        }
        if (USE_MODELSCOPE && !process.env.GATEWAY_SECRET) {
            warnings.push('未配置 GATEWAY_SECRET，正在用 ADMIN_PASSWORD 签发票据（建议单独设一个）');
        }

        return json(200, {
            ok: !!(TOKEN && PASSWORD),
            tokenConfigured: !!TOKEN,
            passwordConfigured: !!PASSWORD,
            owner: OWNER,
            repo: REPO,
            branch: BRANCH,
            storage: USE_MODELSCOPE ? 'modelscope' : 'github',
            modelscopeRepo: USE_MODELSCOPE ? MS_REPO_ID : null,
            warnings
        });
    }

    if (!TOKEN || !PASSWORD) {
        return fail(500, '服务器未配置 GITHUB_TOKEN 或 ADMIN_PASSWORD');
    }

    // 只读数据库：让浏览器走同源请求，避免国内直连 api.github.com 动辄几秒甚至被墙。
    // 仓库本身是 public，这里不返回任何密钥，所以不需要登录。
    // 带上 ETag + 短缓存，重复访问直接 304，几乎零成本。
    if (method === 'GET' && segments[0] === 'db') {
        try {
            const { data } = await loadDb();
            const payload = JSON.stringify(data);
            const tag = '"' + crypto.createHash('sha1').update(payload).digest('hex').slice(0, 16) + '"';

            const inm = event.headers['if-none-match'] || event.headers['If-None-Match'];
            if (inm && inm === tag) {
                return {
                    statusCode: 304,
                    headers: {
                        'ETag': tag,
                        'Cache-Control': 'public, max-age=10, must-revalidate'
                    },
                    body: ''
                };
            }

            return {
                statusCode: 200,
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Cache-Control': 'public, max-age=10, must-revalidate',
                    'ETag': tag,
                    'Access-Control-Allow-Origin': '*'
                },
                body: payload
            };
        } catch (e) {
            return fail(500, '读取数据库失败: ' + e.message);
        }
    }

    // 登录
    if (method === 'POST' && segments[0] === 'login') {
        let body = {};
        try { body = JSON.parse(event.body || '{}'); } catch (e) { return fail(400, '请求体不是合法 JSON'); }

        if (!passwordMatches(body.password)) {
            return json(401, { error: '密码错误' });
        }
        return json(200, { token: makeSession(), expiresIn: SESSION_TTL_MS });
    }

    // 读接口（GET）允许匿名访问：别人可以浏览项目和下载文件，但改不了任何东西。
    // 所有写操作（POST / PATCH / DELETE）仍然必须登录。
    if (method !== 'GET' && !verifySession(auth)) {
        return json(401, { error: '未登录或登录已过期' });
    }

    try {
        // POST /api/upload-ticket —— 签发魔搭直传票据
        // 浏览器拿 gateway + ticket 就直接对创空间发分片，文件不经过 Netlify
        if (method === 'POST' && segments[0] === 'upload-ticket') {
            if (!USE_MODELSCOPE) return fail(404, '未配置魔搭存储（MODELSCOPE_GATEWAY_BASE_URL / MODELSCOPE_REPO_ID）');
            return json(200, {
                gateway: MS_GATEWAY,
                ticket: makeTicket(),
                chunkSize: 4 * 1024 * 1024,
                expiresIn: TICKET_TTL_MS
            });
        }

        // POST /api/database/reset —— 把数据库清空（危险操作）
        if (method === 'POST' && segments[0] === 'database' && segments[1] === 'reset') {
            let body = {};
            try { body = JSON.parse(event.body || '{}'); } catch (e) { body = {}; }
            if (body.confirm !== true) {
                return fail(400, '重置数据库需要显式确认 (confirm: true)');
            }
            await writeDb({ projects: [], folders: [], files: [], nextId: { project: 1, folder: 1, file: 1 } });
            return json(200, { ok: true, message: '数据库已重置' });
        }

        // POST /api/files/chunk —— 上传一个分片（大文件专用）
        if (method === 'POST' && segments[0] === 'files' && segments[1] === 'chunk') {
            let body = {};
            try { body = JSON.parse(event.body || '{}'); } catch (e) { return fail(400, '请求体不是合法 JSON'); }
            return json(200, await handleChunkUpload(body));
        }

        // DELETE /api/files/chunk —— 放弃一次分片上传，清掉已上传的临时分片
        if (method === 'DELETE' && segments[0] === 'files' && segments[1] === 'chunk') {
            let body = {};
            try { body = JSON.parse(event.body || '{}'); } catch (e) { return fail(400, '请求体不是合法 JSON'); }
            return json(200, await handleChunkAbort(body));
        }

        // POST /api/files/assemble —— 把分片拼成完整文件并入库
        if (method === 'POST' && segments[0] === 'files' && segments[1] === 'assemble') {
            let body = {};
            try { body = JSON.parse(event.body || '{}'); } catch (e) { return fail(400, '请求体不是合法 JSON'); }
            return json(200, await handleAssemble(body));
        }

        // POST /api/(files|folders)/:id/copy —— 复制到指定位置（必须放在创建路由之前，否则 /api/files/1/copy 会被当成创建文件）
        if (method === 'POST' && segments.length === 3 && segments[2] === 'copy') {
            const type = segments[0].replace(/s$/, '');
            let body = {};
            try { body = JSON.parse(event.body || '{}'); } catch (e) { return fail(400, '请求体不是合法 JSON'); }
            return json(200, await handleCopy(type, segments[1], body));
        }

        // POST /api/(projects|folders|files)
        if (method === 'POST' && ['projects', 'folders', 'files'].includes(segments[0])) {
            let body = {};
            try { body = JSON.parse(event.body || '{}'); } catch (e) { return fail(400, '请求体不是合法 JSON'); }
            const type = segments[0].replace(/s$/, '');
            const result = await handleCreate(type, body);
            return json(200, result);
        }

        // PATCH /api/(projects|folders|files)/:id
        if (method === 'PATCH' && segments.length === 2) {
            const type = segments[0].replace(/s$/, '');
            const body = JSON.parse(event.body || '{}');
            const result = await handlePatch(type, segments[1], body);
            return json(200, result);
        }

        // DELETE /api/batch —— 批量删除（一次 db 读写，避免多次 commit 撞 10 秒函数超时）
        if (method === 'DELETE' && segments[0] === 'batch') {
            let body = {};
            try { body = JSON.parse(event.body || '{}'); } catch (e) { return fail(400, '请求体不是合法 JSON'); }
            const items = Array.isArray(body.items) ? body.items : [];
            if (!items.length) return fail(400, '没有要删除的项目');
            const result = await handleDeleteBatch(items);
            return json(200, result);
        }

        // DELETE /api/(projects|folders|files)/:id
        if (method === 'DELETE' && segments.length === 2) {
            const type = segments[0].replace(/s$/, '');
            const result = await handleDelete(type, segments[1]);
            return json(200, result);
        }

        return fail(404, '未知接口: ' + method + ' ' + rawPath);
    } catch (e) {
        console.error('[api]', e);
        return fail(e.status && e.status < 500 ? 400 : 500, e.message || '服务器错误');
    }
};