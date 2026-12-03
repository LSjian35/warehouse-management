// ==================== GitHub API 前端封装 ====================
// 仓库管理系统 - 纯前端版本（读写权限分离）
//
// ===== 安全模型（重要，别改回去）=====
// 1. 浏览/下载只需要「只读 Token」，放在下面 CONFIG.READ_TOKEN 里。
//    只读 Token 即使被别人看到，也只能读，不能改、不能删。
// 2. 上传/改名/删除需要「读写 Token」，**绝不写进代码**。
//    进入管理员模式时手动粘贴，只存在你自己浏览器的 localStorage 里。
// 3. 仓库公开后，只读 Token 留空也能访问（匿名每小时 60 次额度）。
// 4. 任何情况下都不要把读写 Token 写进这个文件、也不要提交到 git。
//

// ===== 用户配置区域 =====
const CONFIG = {
    // 只读 Token：GitHub Fine-grained PAT，权限只勾 Contents -> Read-only
    // 创建地址：https://github.com/settings/tokens?type=beta
    // 留空则匿名访问（公开仓库可用，但每小时只有 60 次额度）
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

// ===== 读写 Token 管理 =====
const WRITE_TOKEN_KEY = 'ghWriteToken';

// 读取管理员 Token（只存在本机浏览器，不随页面发布）
function getWriteToken() {
    try { return localStorage.getItem(WRITE_TOKEN_KEY) || ''; } catch (e) { return ''; }
}

function setWriteToken(token) {
    try {
        if (token) localStorage.setItem(WRITE_TOKEN_KEY, token);
        else localStorage.removeItem(WRITE_TOKEN_KEY);
    } catch (e) { /* 隐私模式下 localStorage 可能不可用，忽略 */ }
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

function getToken(method) {
    const m = (method || 'GET').toUpperCase();
    // 读：只读 Token 优先，退回到管理员 Token（未配置只读 Token 时）
    if (m === 'GET' || m === 'HEAD') {
        return CONFIG.READ_TOKEN || getWriteToken();
    }
    // 写：只认管理员手动粘贴的 Token
    return getWriteToken();
}

function hasWriteAccess() {
    return isAdminMode && !!getWriteToken();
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

// ===== GitHub API 请求 =====
async function githubRequest(url, method = 'GET', body = null) {
    const m = (method || 'GET').toUpperCase();
    const token = getToken(m);

    // 写操作没有管理员 Token 就直接报错，不发无效请求
    if (m !== 'GET' && m !== 'HEAD' && !token) {
        throw new Error('修改仓库需要管理员 Token，请先点击「管理员模式」粘贴 Token');
    }

    const headers = {
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'warehouse-app'
    };
    if (token) {
        headers['Authorization'] = `token ${token}`;
    }

    if (body && typeof body === 'object') {
        headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : null
    });

    if (response.status === 401) {
        throw new Error('GitHub Token 无效或已过期');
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

async function saveDataToGitHub() {
    const config = checkConfig();
    if (!config.ok || !dataCache) return;

    const content = btoa(unescape(encodeURIComponent(JSON.stringify(dataCache, null, 2))));
    const payload = {
        message: 'Update database',
        content: content,
        branch: CONFIG.BRANCH
    };
    if (dataSha) payload.sha = dataSha;

    const putUrl = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(CONFIG.DB_FILE)}`;
    try {
        const putResult = await githubRequest(putUrl, 'PUT', payload);
        if (putResult.data && putResult.data.content && putResult.data.content.sha) {
            dataSha = putResult.data.content.sha;
            console.log('[saveDataToGitHub] 保存成功, sha:', dataSha);
        } else {
            console.error('[saveDataToGitHub] 响应异常:', putResult);
            throw new Error('GitHub 保存响应异常');
        }
    } catch (e) {
        // SHA 过期或冲突，重新获取 SHA 后重试一次
        if (e.message.includes('409') || e.message.includes('422')) {
            const getUrl = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(CONFIG.DB_FILE)}?ref=${CONFIG.BRANCH}`;
            const getResult = await githubRequest(getUrl);
            if (getResult.data && getResult.data.sha) {
                dataSha = getResult.data.sha;
                payload.sha = dataSha;
                const retryResult = await githubRequest(putUrl, 'PUT', payload);
                if (retryResult.data && retryResult.data.content && retryResult.data.content.sha) {
                    dataSha = retryResult.data.content.sha;
                    console.log('[saveDataToGitHub] 重试保存成功, sha:', dataSha);
                } else {
                    throw new Error('GitHub 重试保存失败');
                }
            } else {
                throw new Error('无法获取最新 SHA');
            }
        } else {
            console.error('保存数据到 GitHub 失败:', e.message);
            throw e;
        }
    }
}

// ===== 文件上传到 GitHub =====
async function uploadFileToGitHub(filename, base64Content) {
    const token = getToken();
    if (!token) throw new Error('GitHub Token 未配置');

    // 清理文件名，防止路径安全问题
    const safeFilename = filename.replace(/^\/+|\/+$/g, '').replace(/\.{2}\//g, '');
    const filePath = `${CONFIG.FILES_DIR}/${safeFilename}`;

    // 获取现有文件 SHA
    let sha = null;
    try {
        const getUrl = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(filePath)}?ref=${CONFIG.BRANCH}`;
        const getResult = await githubRequest(getUrl);
        if (getResult.data && getResult.data.sha) {
            sha = getResult.data.sha;
        }
    } catch (e) {
        // 文件不存在
    }

    const payload = {
        message: sha ? `Update ${safeFilename}` : `Upload ${safeFilename}`,
        content: base64Content,
        branch: CONFIG.BRANCH
    };
    if (sha) payload.sha = sha;

    const putUrl = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(filePath)}`;
    const putResult = await githubRequest(putUrl, 'PUT', payload);
    if (putResult.data && putResult.data.content) {
        // 使用 jsdelivr CDN（国内可访问）替代 raw.githubusercontent.com
        // 路径分段编码，保留 / 作为分隔符
        const encodedPath = filePath.split('/').map(p => encodeURIComponent(p)).join('/');
        return `https://cdn.jsdelivr.net/gh/${CONFIG.OWNER}/${CONFIG.REPO}@${CONFIG.BRANCH}/${encodedPath}`;
    }
    throw new Error('文件上传失败');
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
        const data = await loadDataFromGitHub();
        const project = {
            id: data.nextId.project++,
            name,
            created_at: new Date().toISOString()
        };
        data.projects.push(project);
        await saveDataToGitHub();
        return project;
    },

    async deleteProject(id) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const data = await loadDataFromGitHub();
        const projectId = parseInt(id);
        data.files = data.files.filter(f => !(f.parent_id === projectId && f.parent_type === 'project'));
        data.folders = data.folders.filter(f => f.project_id !== projectId);
        data.projects = data.projects.filter(p => p.id !== projectId);
        await saveDataToGitHub();
        return { message: '项目已删除' };
    },

    async renameProject(id, name) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const data = await loadDataFromGitHub();
        const projectId = parseInt(id);
        const project = data.projects.find(p => p.id === projectId);
        if (!project) throw new Error('项目不存在');
        project.name = name;
        await saveDataToGitHub();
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
        const data = await loadDataFromGitHub();
        const folder = {
            id: data.nextId.folder++,
            name,
            project_id: parseInt(project_id),
            parent_folder_id: parent_folder_id ? parseInt(parent_folder_id) : null,
            created_at: new Date().toISOString()
        };
        data.folders.push(folder);
        await saveDataToGitHub();
        return folder;
    },

    async deleteFolder(id) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const data = await loadDataFromGitHub();
        const folderId = parseInt(id);

        function getAllSubFolderIds(parentId) {
            const ids = [parentId];
            const children = data.folders.filter(f => f.parent_folder_id === parentId);
            for (const child of children) {
                ids.push(...getAllSubFolderIds(child.id));
            }
            return ids;
        }

        const allFolderIds = getAllSubFolderIds(folderId);
        data.files = data.files.filter(f => !(f.parent_type === 'folder' && allFolderIds.includes(f.parent_id)));
        data.folders = data.folders.filter(f => !allFolderIds.includes(f.id));
        await saveDataToGitHub();
        return { message: '文件夹已删除' };
    },

    async patchFolder(id, updates) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const data = await loadDataFromGitHub();
        const folderId = parseInt(id);
        const folder = data.folders.find(f => f.id === folderId);
        if (!folder) throw new Error('文件夹不存在');

        if (updates.parent_folder_id !== undefined) {
            if (updates.parent_folder_id === folderId) {
                throw new Error('不能移动到自身');
            }
            function isDescendant(parentId, childId) {
                const children = data.folders.filter(f => f.parent_folder_id === parentId);
                for (const child of children) {
                    if (child.id === childId) return true;
                    if (isDescendant(child.id, childId)) return true;
                }
                return false;
            }
            if (updates.parent_folder_id && isDescendant(folderId, parseInt(updates.parent_folder_id))) {
                throw new Error('不能移动到子文件夹中');
            }
            folder.parent_folder_id = updates.parent_folder_id ? parseInt(updates.parent_folder_id) : null;
        }
        if (updates.name !== undefined) folder.name = updates.name;
        await saveDataToGitHub();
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

    async uploadFile(file, parent_id, parent_type) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');

        // 读取文件为 base64
        const arrayBuffer = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        const base64Content = btoa(binary);

        console.log('[uploadFile] 开始上传:', file.name, '大小:', file.size);
        const downloadUrl = await uploadFileToGitHub(file.name, base64Content);
        console.log('[uploadFile] GitHub文件上传成功, URL:', downloadUrl);

        const data = await loadDataFromGitHub();
        const fileRecord = {
            id: data.nextId.file++,
            name: file.name,
            original_name: file.name,
            url: downloadUrl,
            size: file.size,
            type: file.type,
            parent_id: parseInt(parent_id),
            parent_type: parent_type,
            created_at: new Date().toISOString()
        };

        data.files.push(fileRecord);
        console.log('[uploadFile] 保存数据库, 当前文件数:', data.files.length);
        await saveDataToGitHub();
        console.log('[uploadFile] 数据库保存成功');
        return fileRecord;
    },

    async deleteFile(id) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const data = await loadDataFromGitHub();
        const fileId = parseInt(id);
        data.files = data.files.filter(f => f.id !== fileId);
        await saveDataToGitHub();
        return { message: '文件已删除' };
    },

    async patchFile(id, updates) {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        const data = await loadDataFromGitHub();
        const fileId = parseInt(id);
        const file = data.files.find(f => f.id === fileId);
        if (!file) throw new Error('文件不存在');
        if (updates.parent_id !== undefined) file.parent_id = parseInt(updates.parent_id);
        if (updates.parent_type !== undefined) file.parent_type = updates.parent_type;
        if (updates.name !== undefined) {
            file.name = updates.name;
            file.original_name = updates.name;
        }
        await saveDataToGitHub();
        return file;
    },

    // 管理员登录：粘贴一个拥有 Contents 读写权限的 Token
    // Token 只保存在本机 localStorage，不会上传到任何服务器
    async login(token) {
        const t = (token || '').trim();
        if (!t) {
            return { success: false, message: '请输入 GitHub Token' };
        }

        try {
            const res = await fetch(`https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}`, {
                headers: {
                    'Authorization': `token ${t}`,
                    'Accept': 'application/vnd.github.v3+json',
                    'User-Agent': 'warehouse-app'
                }
            });

            if (res.status === 401) return { success: false, message: 'Token 无效或已过期' };
            if (res.status === 404) return { success: false, message: '该 Token 无权访问此仓库' };
            if (!res.ok) return { success: false, message: '验证失败 HTTP ' + res.status };

            const repo = await res.json();
            if (!repo.permissions || !repo.permissions.push) {
                return { success: false, message: '这是只读 Token，无法上传或删除文件' };
            }

            setWriteToken(t);
            isAdminMode = true;
            window.adminModeEnabled = true;
            localStorage.setItem('adminMode', 'true');
            return { success: true };
        } catch (e) {
            return { success: false, message: '网络错误: ' + e.message };
        }
    },

    // 退出管理员模式（同时清除本机保存的 Token）
    logout() {
        isAdminMode = false;
        window.adminModeEnabled = false;
        setWriteToken('');
        localStorage.removeItem('adminMode');
    },

    // 检查两类 Token 的状态，排查问题时用
    async testToken() {
        const config = checkConfig();
        if (!config.ok) {
            return { success: false, message: config.message };
        }

        async function probe(method, label) {
            const token = getToken(method);
            const headers = {
                'Accept': 'application/vnd.github.v3+json',
                'User-Agent': 'warehouse-app'
            };
            if (token) headers['Authorization'] = `token ${token}`;
            try {
                const res = await fetch(`https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}`, { headers });
                if (!res.ok) return { label, ok: false, status: res.status };
                const data = await res.json();
                return {
                    label,
                    ok: true,
                    repo: data.full_name,
                    private: data.private,
                    canWrite: !!(data.permissions && data.permissions.push),
                    anonymous: !token
                };
            } catch (e) {
                return { label, ok: false, error: e.message };
            }
        }

        const read = await probe('GET', 'read');
        const write = await probe('PUT', 'write');
        return { success: read.ok, read, write };
    },

    async initDatabase() {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        dataCache = createEmptyData();
        dataSha = null;
        await saveDataToGitHub();
    }
};

// ===== 兼容旧代码 =====
function getAdminToken() { return getWriteToken(); }
function setAdminToken(token) { setWriteToken(token); }

// 管理员模式标志（从 localStorage 恢复；Token 已清除时自动失效）
if (localStorage.getItem('adminMode') === 'true' && getWriteToken()) {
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
