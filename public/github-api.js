// ==================== GitHub API 前端封装 ====================
// 仓库管理系统 - Netlify Functions 版（Token 只在服务器）
//
// ===== 安全模型（重要，别改回去）=====
// 1. 浏览/下载：仓库已公开，直接走 raw / jsdelivr 直链，浏览器不需要任何 Token。
// 2. 读目录：直接调 api.github.com，公开仓库匿名即可（每小时 60 次额度）。
//    CONFIG.READ_TOKEN 留空即可；真要填也只许填「只读」Token。
// 3. 上传/改名/删除：全部走后端 /api/*。真正的读写 Token 只存在
//    Netlify 环境变量 GITHUB_TOKEN 里，浏览器永远拿不到。
// 4. 管理员登录：浏览器只提交密码到 /api/login，服务器校验后
//    返回一个 HMAC 签名的会话令牌（12 小时有效），以后写操作带它即可。
//    令牌泄露了也没用——它只能操作本站后端，不能直接改 GitHub。
// 5. 任何情况下都不要把这个文件里塞进 GitHub Token 或明文密码。
//

// ===== 用户配置区域 =====
const CONFIG = {
    // 只读 Token：留空即可（公开仓库匿名可读）。
    // 只有在遇到 GitHub 限流（403）时才需要填一个「只读」Fine-grained PAT。
    // 创建地址：https://github.com/settings/tokens?type=beta
    // ⚠️ 绝不能填读写 Token——那样又会把写权限暴露给所有人。
    READ_TOKEN: '',

    // GitHub 仓库信息（通常不需要修改）
    OWNER: 'LSjian35',
    REPO: 'warehouse-management',
    BRANCH: 'main',

    // 数据库文件路径（通常不需要修改）
    DB_FILE: 'serverless-db.json',
    // 上传文件存放目录（通常不需要修改）
    FILES_DIR: 'files'
};

// ===== 内部状态 =====
let dataCache = null;
let dataSha = null;
let isAdminMode = false;

// ===== 管理员会话管理 =====
// 登录成功后，后端返回一个 HMAC 签名的会话令牌（不是 GitHub Token）。
// 令牌里只含过期时间和随机串，泄露了也无法用来改 GitHub。
const SESSION_KEY = 'adminSession';
const SESSION_EXP_KEY = 'adminSessionExp';

function getSession() {
    try {
        const token = localStorage.getItem(SESSION_KEY);
        if (!token) return '';
        const exp = parseInt(localStorage.getItem(SESSION_EXP_KEY) || '0', 10);
        if (!exp || Date.now() > exp) {
            clearSession();
            return '';
        }
        return token;
    } catch (e) { return ''; }
}

function setSession(token, ttlMs) {
    try {
        localStorage.setItem(SESSION_KEY, token);
        localStorage.setItem(SESSION_EXP_KEY, String(Date.now() + (ttlMs || 12 * 3600 * 1000)));
    } catch (e) { /* 隐私模式忽略 */ }
}

function clearSession() {
    try {
        localStorage.removeItem(SESSION_KEY);
        localStorage.removeItem(SESSION_EXP_KEY);
    } catch (e) { /* 忽略 */ }
}

// ===== 配置检查 =====
function checkConfig() {
    const missing = [];
    if (!CONFIG.OWNER) missing.push('OWNER');
    if (!CONFIG.REPO) missing.push('REPO');
    return {
        ok: missing.length === 0,
        missing: missing,
        message: missing.length > 0 ? `配置缺失: ${missing.join(', ')}` : '配置完整'
    };
}

// 读操作直接用浏览器请求 GitHub（仓库公开后匿名即可读）
// 写操作一律走后端，浏览器永远拿不到 GitHub Token
function getToken() {
    return CONFIG.READ_TOKEN || '';
}

function hasWriteAccess() {
    return isAdminMode && !!getSession();
}

// ===== 数据初始化 =====
function createEmptyData() {
    return {
        projects: [],
        folders: [],
        files: [],
        nextId: { project: 1, folder: 1, file: 1 }
    };
}

// ===== 后端请求（写操作用）=====
// 所有会改仓库的动作都经过这里，GitHub Token 只在服务器端
async function apiRequest(path, method = 'POST', body = null) {
    const headers = { 'Content-Type': 'application/json' };
    const session = getSession();
    if (session) headers['Authorization'] = 'Bearer ' + session;

    let response;
    try {
        response = await fetch('/api/' + path.replace(/^\//, ''), {
            method,
            headers,
            body: body ? JSON.stringify(body) : null
        });
    } catch (e) {
        throw new Error('无法连接后端服务，请确认已通过 Netlify 部署（含 Functions）');
    }

    let data = null;
    const text = await response.text();
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }

    if (response.status === 401) {
        clearSession();
        isAdminMode = false;
        window.adminModeEnabled = false;
        localStorage.removeItem('adminMode');
        throw new Error((data && data.error) || '登录已过期，请重新登录');
    }
    if (!response.ok) {
        throw new Error((data && data.error) || `请求失败 HTTP ${response.status}`);
    }
    return data;
}

// ===== GitHub API 请求（只读）=====
async function githubRequest(url, method = 'GET', body = null) {
    const m = (method || 'GET').toUpperCase();

    // 写操作不该走这里——防止将来又被误用成前端直连
    if (m !== 'GET' && m !== 'HEAD') {
        throw new Error('写操作必须走后端 apiRequest()，不允许在前端直接调用 GitHub');
    }

    const token = getToken();
    const headers = {
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'warehouse-app'
    };
    if (token) {
        headers['Authorization'] = `token ${token}`;
    }

    const response = await fetch(url, {
        method: m,
        headers
    });

    if (response.status === 401) {
        throw new Error('Token 无效或已过期');
    }
    if (response.status === 404) {
        return { status: 404, data: null };
    }
    if (response.status === 422) {
        const err = await response.json();
        throw new Error(`GitHub API 错误 422: ${err.message || '请求参数错误'}`);
    }
    if (!response.ok) {
        const text = await response.text();
        throw new Error(`GitHub API 错误 ${response.status}: ${text.substring(0, 200)}`);
    }

    const data = await response.json().catch(() => null);
    return { status: response.status, data };
}

// ===== 数据库读写 =====
async function loadDataFromGitHub(forceRefresh = false) {
    if (dataCache && !forceRefresh) {
        return dataCache;
    }

    const config = checkConfig();
    if (!config.ok) {
        if (!dataCache) dataCache = createEmptyData();
        return dataCache;
    }

    // 优先走自己的后端：同源请求 + 服务端代取 GitHub，
    // 避免浏览器跨境直连 api.github.com（国内经常要好几秒甚至超时）。
    // forceRefresh 时加时间戳绕过缓存，保证写完立刻能看到最新列表。
    try {
        const bust = forceRefresh ? ('?t=' + Date.now()) : '';
        const resp = await fetch('/api/db' + bust, { cache: forceRefresh ? 'no-store' : 'no-cache' });
        if (resp.ok) {
            const d = await resp.json();
            if (d && Array.isArray(d.projects)) {
                dataCache = d;
                dataSha = null;
                return dataCache;
            }
        }
    } catch (e) {
        console.warn('后端 /api/db 不可用，回退到直连 GitHub:', e.message);
    }

    try {
        const url = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(CONFIG.DB_FILE)}?ref=${CONFIG.BRANCH}`;
        const result = await githubRequest(url);
        if (result.data && result.data.content) {
            const content = decodeURIComponent(escape(atob(result.data.content)));
            dataSha = result.data.sha;
            dataCache = JSON.parse(content);
            return dataCache;
        }
    } catch (e) {
        if (e.message.includes('404')) {
            dataCache = createEmptyData();
            return dataCache;
        }
        console.error('从 GitHub 读取数据失败:', e.message);
    }

    if (!dataCache) dataCache = createEmptyData();
    return dataCache;
}

// 数据库不再由前端直接写 GitHub。
// 前端只维护本地 dataCache，每个写操作交给后端一次性完成（读-改-写都在服务器），
// 这样既不会泄露 Token，也不会出现多人同时改导致的 SHA 冲突。
function saveDataToGitHub() {
    // 保留这个函数名是为了兼容旧调用；真正的持久化由各写操作调用 apiRequest 完成。
    return Promise.resolve();
}

// 写操作成功后刷新本地缓存，保证界面拿到最新数据
async function refreshDataCache() {
    dataCache = null;
    dataSha = null;
    return await loadDataFromGitHub(true);
}

// ===== 文件上传（走后端）=====
// 前端只负责把文件读成 base64，上传和写数据库都由服务器完成
async function uploadFileToBackend(filename, base64Content, meta, onProgress) {
    const payload = {
        name: filename,
        base64: base64Content,
        size: meta.size,
        mime: meta.mime,
        parent_id: meta.parent_id,
        parent_type: meta.parent_type
    };
    if (meta.overwrite_id) payload.overwrite_id = meta.overwrite_id;
    return await apiRequestWithProgress('files', payload, onProgress);
}

// ===== 魔搭直传（默认通道）=====
// 浏览器把 4MB 二进制分片直接发给魔搭创空间，再由创空间提交进模型仓库。
// 这样既绕开 Netlify 函数 6MB 请求体上限，也不用让文件在 Netlify 中转一遍。
// 没配魔搭时 /api/upload-ticket 会 404，自动回退到原来的通道。
const MS_CHUNK_SIZE = 4 * 1024 * 1024;   // 与创空间端保持一致
const MS_TICKET_TTL_MS = 60 * 60 * 1000;            // 与后端 TICKET_TTL_MS 保持一致
const MS_TICKET_REFRESH_MARGIN_MS = 10 * 60 * 1000; // 剩余不足 10 分钟就提前刷新，避免传一半过期
let _msTicket = undefined;                          // undefined=还没问；null=不支持；对象=可用
let _msTicketFetchedAt = 0;

// 票据有 1 小时有效期。页面开太久后缓存的票据会过期，必须在临近过期时重新拿，
// 否则后续上传永远报"票据已过期"。forceRefresh=true 时强制重新签发。
async function getUploadTicket(forceRefresh) {
    if (!forceRefresh) {
        if (_msTicket === null) return null;   // 后端不支持魔搭，别反复请求
        if (_msTicket !== undefined) {
            const ttl = (_msTicket && _msTicket.expiresIn) || MS_TICKET_TTL_MS;
            if (Date.now() - _msTicketFetchedAt < ttl - MS_TICKET_REFRESH_MARGIN_MS) {
                return _msTicket;
            }
        }
    }
    try {
        const data = await apiRequest('upload-ticket', 'POST', {});
        _msTicket = (data && data.gateway && data.ticket) ? data : null;
        _msTicketFetchedAt = Date.now();
    } catch (e) {
        console.warn('[upload] 魔搭通道不可用，回退旧通道:', e.message);
        _msTicket = null;
    }
    return _msTicket;
}

function isTicketExpiredError(e) {
    const msg = (e && e.message) || '';
    return /票据.*过期|ticket.*expired|expired/i.test(msg);
}

function gatewayPutChunk(gateway, ticket, uploadId, index, total, blob, onProgress, attempt) {
    const n = attempt || 0;
    return new Promise((resolve, reject) => {
        const form = new FormData();
        form.append('file', blob, 'chunk.bin');
        form.append('uploadId', uploadId);
        form.append('index', String(index));
        form.append('total', String(total));

        const xhr = new XMLHttpRequest();
        // 票据走查询参数：魔搭入口会剥掉 X-Studio-Token，且预检白名单不放行 X-Ticket，
        // 而 FormData 是 simple request，不触发预检，?ticket= 能原样穿透入口。
        xhr.open('POST', gateway + '/chunk?ticket=' + encodeURIComponent(ticket), true);
        xhr.timeout = 180000;

        const retry = () => setTimeout(() => {
            gatewayPutChunk(gateway, ticket, uploadId, index, total, blob, onProgress, n + 1)
                .then(resolve, reject);
        }, 1000);

        if (onProgress) {
            xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
        }
        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) return resolve();
            if (n === 0 && xhr.status >= 500) return retry();   // 服务端抖动重试一次
            let msg = `HTTP ${xhr.status}`;
            try {
                const d = JSON.parse(xhr.responseText);
                msg = d.detail || d.error || msg;
            } catch (e) { /* ignore */ }
            reject(new Error(`第 ${index + 1}/${total} 片上传失败：${msg}`));
        };
        xhr.onerror = () => (n === 0 ? retry() : reject(new Error('网络中断，上传失败（请检查网络后重试）')));
        xhr.ontimeout = () => (n === 0 ? retry() : reject(new Error('上传超时（网络太慢），请稍后重试')));
        xhr.send(form);
    });
}

function gatewayAbort(gateway, ticket, uploadId) {
    return fetch(gateway + '/abort?ticket=' + encodeURIComponent(ticket), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId })
    });
}

async function _uploadViaGatewayOnce(file, parent_id, parent_type, ms, options) {
    const overwriteId = options && options.overwriteId;
    const uploadId = makeUploadId();
    const total = Math.max(1, Math.ceil(file.size / MS_CHUNK_SIZE));
    const gateway = String(ms.gateway).replace(/\/+$/, '');

    console.log('[upload] 魔搭直传:', file.name, '大小:', file.size, '分片数:', total);
    reportUploadProgress(0, file.size, file.name, 'upload');

    try {
        for (let i = 0; i < total; i++) {
            const start = i * MS_CHUNK_SIZE;
            const blob = file.slice(start, Math.min(start + MS_CHUNK_SIZE, file.size));
            await gatewayPutChunk(gateway, ms.ticket, uploadId, i, total, blob, (loaded, xferTotal) => {
                const ratio = xferTotal > 0 ? (loaded / xferTotal) : 0;
                reportUploadProgress(start + Math.min(blob.size, Math.round(blob.size * ratio)),
                    file.size, file.name, 'upload');
            });
            reportUploadProgress(Math.min(file.size, start + blob.size), file.size, file.name, 'upload');
        }

        // 创空间只把分片存到临时目录，必须显式调 /finalize 才会合并并提交进仓库。
        // 少这一步文件永远不会出现在仓库里，但数据库会照常记账，形成幽灵记录。
        reportUploadProgress(file.size, file.size, file.name, 'finalize');
        const fin = await fetch(gateway + '/finalize?ticket=' + encodeURIComponent(ms.ticket), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                uploadId: uploadId,
                destPath: 'files/' + file.name,
                total: total,
                size: file.size,
                message: 'Upload ' + file.name
            })
        });
        if (!fin.ok) {
            const detail = await fin.text().catch(() => '');
            throw new Error('提交到魔搭失败：' + (detail || ('HTTP ' + fin.status)));
        }

        // 文件已入库，这里只让后端落一条数据库记录。
        // overwrite_id：同名覆盖时复用原记录，不再新增一条指向同一物理文件的记录。
        reportUploadProgress(file.size, file.size, file.name, 'assemble');
        const assembleBody = {
            path: 'files/' + file.name,
            name: file.name,
            size: file.size,
            mime: file.type,
            parent_id: parent_id,
            parent_type: parent_type
        };
        if (overwriteId) assembleBody.overwrite_id = overwriteId;
        const record = await apiRequest('files/assemble', 'POST', assembleBody);

        reportUploadProgress(file.size, file.size, file.name, 'refresh');
        await refreshDataCache();
        return record;
    } catch (e) {
        // 中途失败：让创空间把这次上传的临时分片删掉
        try { await gatewayAbort(gateway, ms.ticket, uploadId); } catch (ignored) { /* ignore */ }
        throw e;
    }
}

async function uploadFileViaGateway(file, parent_id, parent_type, ms, options) {
    try {
        return await _uploadViaGatewayOnce(file, parent_id, parent_type, ms, options);
    } catch (e) {
        // 票据过期（多半是页面开太久）：强制刷新一张新票据后重试一次
        if (isTicketExpiredError(e)) {
            console.warn('[upload] 票据已过期，刷新后重试:', e.message);
            const fresh = await getUploadTicket(true);
            if (fresh) return await _uploadViaGatewayOnce(file, parent_id, parent_type, fresh, options);
        }
        throw e;
    }
}

// ===== 大文件分片上传（旧通道，GitHub 存储时使用）=====
// Netlify Function 的入站请求体上限是 6MB，超了直接 413。
// 单文件 base64 后约放大 1.33 倍，所以原始文件超过 3.5MB 就必须分片。
const SINGLE_UPLOAD_MAX = 3.5 * 1024 * 1024;       // 3.5MB 以内一次传完
const CHUNK_RAW_SIZE = 1 * 1024 * 1024;            // 每片原始 1MB → base64 约 1.33MB，留足余量

// 带真实字节进度的 POST（用 XHR，因为 fetch 没有上传进度事件）
function apiRequestWithProgress(path, body, onProgress) {
    return new Promise((resolve, reject) => {
        const session = getSession();
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/' + path.replace(/^\//, ''), true);
        xhr.setRequestHeader('Content-Type', 'application/json');
        if (session) xhr.setRequestHeader('Authorization', 'Bearer ' + session);
        xhr.timeout = 180000; // 3 分钟，慢速网络传 1.33MB 也够

        if (onProgress) {
            xhr.upload.onprogress = (e) => {
                if (e.lengthComputable) onProgress(e.loaded, e.total);
            };
        }

        xhr.onload = () => {
            let data = null;
            try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch (e) { data = null; }

            if (xhr.status === 401) {
                clearSession();
                isAdminMode = false;
                window.adminModeEnabled = false;
                localStorage.removeItem('adminMode');
                reject(new Error((data && data.error) || '登录已过期，请重新登录'));
                return;
            }
            if (xhr.status < 200 || xhr.status >= 300) {
                reject(new Error((data && data.error) || `请求失败 HTTP ${xhr.status}`));
                return;
            }
            resolve(data);
        };
        xhr.onerror = () => reject(new Error('网络中断，上传失败（请检查网络后重试）'));
        xhr.ontimeout = () => reject(new Error('上传超时（网络太慢），请稍后重试'));

        xhr.send(JSON.stringify(body));
    });
}

// 把字节转 base64：分段处理，避免超大数组用 apply 爆栈
function bytesToBase64(bytes) {
    const STEP = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += STEP) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP));
    }
    return btoa(binary);
}

function makeUploadId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function reportUploadProgress(done, total, name, phase) {
    // warehouse.html 里如果定义了进度提示就用，没有就静默
    if (typeof window.updateUploadProgress === 'function') {
        try { window.updateUploadProgress(done, total, name, phase); } catch (e) { /* ignore */ }
    }
}

async function uploadFileInChunks(file, parent_id, parent_type, options) {
    const overwriteId = options && options.overwriteId;
    const uploadId = makeUploadId();
    const total = Math.max(1, Math.ceil(file.size / CHUNK_RAW_SIZE));

    console.log('[uploadFile] 分片上传:', file.name, '大小:', file.size, '分片数:', total);

    // 整体按「原始字节」计量，进度条才是连续线性走的
    reportUploadProgress(0, file.size, file.name, 'upload');

    try {
        for (let i = 0; i < total; i++) {
            const start = i * CHUNK_RAW_SIZE;
            const blob = file.slice(start, Math.min(start + CHUNK_RAW_SIZE, file.size));
            const bytes = new Uint8Array(await blob.arrayBuffer());
            try {
                await apiRequestWithProgress(
                    'files/chunk',
                    { uploadId, index: i, base64: bytesToBase64(bytes) },
                    (loaded, xferTotal) => {
                        // 本片已发字节按比例折算成原始字节，累加到整文件进度上
                        const ratio = xferTotal > 0 ? (loaded / xferTotal) : 0;
                        const bytesDone = start + Math.min(blob.size, Math.round(blob.size * ratio));
                        reportUploadProgress(bytesDone, file.size, file.name, 'upload');
                    }
                );
            } catch (e) {
                throw new Error(`第 ${i + 1}/${total} 片上传失败：${e.message}`);
            }
            reportUploadProgress(Math.min(file.size, start + blob.size), file.size, file.name, 'upload');
        }

        // 所有分片到位，服务器开始合并 + 写 GitHub
        reportUploadProgress(file.size, file.size, file.name, 'assemble');

        const assembleBody = {
            uploadId,
            name: file.name,
            size: file.size,
            mime: file.type,
            parent_id: parent_id,
            parent_type: parent_type,
            total
        };
        if (overwriteId) assembleBody.overwrite_id = overwriteId;
        const record = await apiRequest('files/assemble', 'POST', assembleBody);

        reportUploadProgress(file.size, file.size, file.name, 'refresh');

        await refreshDataCache();
        return record;
    } catch (e) {
        // 中途失败（网络断了、某片报错）：把已经传上去的分片清掉，别在仓库里留垃圾
        try {
            await apiRequest('files/chunk', 'DELETE', { uploadId, total });
        } catch (cleanupErr) {
            console.warn('[uploadFile] 清理临时分片失败（不影响结果）:', cleanupErr.message);
        }
        throw e;
    }
}

// ===== API 接口 =====
const GitHubAPI = {
    // 配置检查
    checkConfig,

    // 项目
    async getProjects() {
        const data = await loadDataFromGitHub();
        return data.projects;
    },

    async createProject(name) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const project = await apiRequest('projects', 'POST', { name });
        await refreshDataCache();
        return project;
    },

    async deleteProject(id) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const result = await apiRequest('projects/' + id, 'DELETE');
        await refreshDataCache();
        return result;
    },

    async renameProject(id, name) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const project = await apiRequest('projects/' + id, 'PATCH', { name });
        await refreshDataCache();
        return project;
    },

    // 文件夹
    async getFolders(projectId, parentFolderId = null) {
        const data = await loadDataFromGitHub();
        const pid = parseInt(projectId);
        const pfid = parentFolderId ? parseInt(parentFolderId) : null;
        return data.folders.filter(f => {
            if (f.project_id !== pid) return false;
            return (f.parent_folder_id || null) === pfid;
        });
    },

    async getFolder(id) {
        const data = await loadDataFromGitHub();
        return data.folders.find(f => f.id === parseInt(id));
    },

    async createFolder(name, project_id, parent_folder_id) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const folder = await apiRequest('folders', 'POST', { name, project_id, parent_folder_id });
        await refreshDataCache();
        return folder;
    },

    async deleteFolder(id) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const result = await apiRequest('folders/' + id, 'DELETE');
        await refreshDataCache();
        return result;
    },

    async patchFolder(id, updates) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const folder = await apiRequest('folders/' + id, 'PATCH', updates);
        await refreshDataCache();
        return folder;
    },

    // 文件
    async getFiles(parent_id, parent_type) {
        const data = await loadDataFromGitHub();
        return data.files.filter(f => f.parent_id === parseInt(parent_id) && f.parent_type === parent_type);
    },

    async getFile(id) {
        const data = await loadDataFromGitHub();
        return data.files.find(f => f.id === parseInt(id));
    },

    async uploadFile(file, parent_id, parent_type, options) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const overwriteId = options && options.overwriteId;
        const opts = { overwriteId };

        // 默认走魔搭直传；后端没配魔搭时回退到原来的通道
        const ms = await getUploadTicket();
        if (ms) {
            return await uploadFileViaGateway(file, parent_id, parent_type, ms, opts);
        }

        // 大文件走分片：绕过 Netlify 6MB 的请求体上限
        if (file.size > SINGLE_UPLOAD_MAX) {
            return await uploadFileInChunks(file, parent_id, parent_type, opts);
        }

        // 读取文件为 base64
        const arrayBuffer = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);
        const base64Content = bytesToBase64(bytes);

        reportUploadProgress(0, file.size, file.name, 'upload');
        console.log('[uploadFile] 开始上传:', file.name, '大小:', file.size);
        const fileRecord = await uploadFileToBackend(file.name, base64Content, {
            size: file.size,
            mime: file.type,
            parent_id: parent_id,
            parent_type: parent_type,
            overwrite_id: overwriteId
        }, (loaded, xferTotal) => {
            const ratio = xferTotal > 0 ? (loaded / xferTotal) : 0;
            reportUploadProgress(Math.round(file.size * ratio), file.size, file.name, 'upload');
        });
        console.log('[uploadFile] 上传成功, URL:', fileRecord && fileRecord.url);

        await refreshDataCache();
        return fileRecord;
    },

    async deleteFile(id) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const result = await apiRequest('files/' + id, 'DELETE');
        await refreshDataCache();
        return result;
    },

    // 批量删除：一次请求删多个，后端一次 db 提交搞定。
    // 逐条删会累积超过函数 10 秒上限，表现成"只删了一个"。
    async deleteBatch(items) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const result = await apiRequest('batch', 'DELETE', { items });
        await refreshDataCache();
        return result;
    },

    async patchFile(id, updates) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const result = await apiRequest('files/' + id, 'PATCH', updates);
        await refreshDataCache();
        return result;
    },

    // 复制文件/文件夹：只复制数据库记录，实体文件与原件共用同一个 GitHub blob，
    // 所以复制很大的文件也是秒完成，而且不会额外占用仓库空间。
    async copyItem(kind, id, body) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const seg = kind === 'folders' ? 'folders' : 'files';
        const result = await apiRequest(seg + '/' + id + '/copy', 'POST', body || {});
        await refreshDataCache();
        return result;
    },

    // 管理员登录：只提交密码，由后端校验。
    // 密码本身不会以明文留在浏览器里，后端只会返回一个 12 小时有效的会话令牌。
    async login(password) {
        const pwd = (password || '').trim();
        if (!pwd) {
            return { success: false, message: '请输入管理员密码' };
        }

        try {
            const res = await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: pwd })
            });

            let data = null;
            try { data = await res.json(); } catch (e) { data = null; }

            if (res.status === 404) {
                return { success: false, message: '后端未部署：请在 Netlify 上启用 Functions 后重试' };
            }
            if (!res.ok) {
                return { success: false, message: (data && data.error) || ('密码错误 (HTTP ' + res.status + ')') };
            }
            if (!data || !data.token) {
                return { success: false, message: '后端响应异常，未返回会话令牌' };
            }

            setSession(data.token, (data.expiresIn || 43200) * 1000);
            isAdminMode = true;
            window.adminModeEnabled = true;
            localStorage.setItem('adminMode', 'true');

            // 顺手确认运维配置是否完整（缺配置会在写操作时才报错，这里提前暴露）
            try {
                const health = await apiRequest('health', 'GET');
                if (health && health.warnings && health.warnings.length) {
                    console.warn('[login] 后端配置提醒:', health.warnings);
                }
            } catch (e) { /* health 失败不影响登录 */ }

            return { success: true };
        } catch (e) {
            return { success: false, message: '无法连接后端：' + e.message };
        }
    },

    // 退出管理员模式（服务端会话无法主动撤销，清除本地令牌即可）
    logout() {
        isAdminMode = false;
        window.adminModeEnabled = false;
        clearSession();
        localStorage.removeItem('adminMode');
    },

    // 检查运行状态，排查问题时用
    async testToken() {
        const config = checkConfig();
        if (!config.ok) {
            return { success: false, message: config.message };
        }

        // 1) 读：匿名（或只读 Token）能否拿到仓库信息
        let read = { label: 'read', ok: false };
        try {
            const token = getToken();
            const headers = {
                'Accept': 'application/vnd.github.v3+json',
                'User-Agent': 'warehouse-app'
            };
            if (token) headers['Authorization'] = `token ${token}`;
            const res = await fetch(`https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}`, { headers });
            if (res.ok) {
                const data = await res.json();
                read = {
                    label: 'read',
                    ok: true,
                    repo: data.full_name,
                    private: data.private,
                    anonymous: !token
                };
            } else {
                read = { label: 'read', ok: false, status: res.status };
            }
        } catch (e) {
            read = { label: 'read', ok: false, error: e.message };
        }

        // 2) 写：只问后端「你有没有配好」，不暴露 Token
        let backend = { label: 'backend', ok: false };
        try {
            const health = await apiRequest('health', 'GET');
            backend = {
                label: 'backend',
                ok: !!(health && health.ok),
                tokenConfigured: !!(health && health.tokenConfigured),
                branch: health && health.branch,
                warnings: (health && health.warnings) || []
            };
        } catch (e) {
            backend = { label: 'backend', ok: false, error: e.message };
        }

        return { success: read.ok, read, backend, loggedIn: !!getSession() };
    },

    // 用代码把数据库重置为空（危险操作，仅管理员可用）
    async initDatabase() {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        await apiRequest('database/reset', 'POST', { confirm: true });
        dataCache = null;
        dataSha = null;
        return await loadDataFromGitHub(true);
    }
};

// ===== 兼容旧代码 =====
function getAdminToken() { return ''; }
function setAdminToken() { /* 旧接口已废弃：Token 不再存前端 */ }

// 管理员模式标志（从 localStorage 恢复；没有有效会话就自动失效）
if (localStorage.getItem('adminMode') === 'true' && getSession()) {
    isAdminMode = true;
    window.adminModeEnabled = true;
} else {
    isAdminMode = false;
    window.adminModeEnabled = false;
    if (localStorage.getItem('adminMode') === 'true') {
        localStorage.removeItem('adminMode');
    }
}

// 全局暴露
window.GitHubAPI = GitHubAPI;
window.CONFIG = CONFIG;
window.checkConfig = checkConfig;
window.getToken = getToken;
window.hasWriteAccess = hasWriteAccess;
