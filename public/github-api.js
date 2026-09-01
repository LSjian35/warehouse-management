// ==================== GitHub API 前端封装 ====================
// 仓库管理系统 - 纯前端版本（内置配置版）
// 部署前请先填写下方的 CONFIG 配置
//
// 使用说明：
// 1. 访客：无需任何操作，直接浏览和下载文件
// 2. 管理员：点击"管理员模式"按钮，输入密码即可上传/删除
//

// ===== 用户配置区域（部署前必须填写）=====
const CONFIG = {
    // 你的管理员密码（自己记住的简单密码，如你的生日、手机号等）
    // 留空则任何人都可以进入管理员模式（不推荐）
    ADMIN_PASSWORD: 'trip:59880723',

    // GitHub Fine-grained Personal Access Token
    // 需要权限：Contents -> Read and Write
    // 创建地址：https://github.com/settings/tokens?type=beta
    // 这个 Token 用于读写仓库数据，内置在代码中方便使用
    GITHUB_TOKEN: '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',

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

// ===== 配置检查 =====
function checkConfig() {
    const missing = [];
    if (!CONFIG.GITHUB_TOKEN) missing.push('GITHUB_TOKEN');
    if (!CONFIG.OWNER) missing.push('OWNER');
    if (!CONFIG.REPO) missing.push('REPO');
    return {
        ok: missing.length === 0,
        missing: missing,
        message: missing.length > 0 ? `配置缺失: ${missing.join(', ')}` : '配置完整'
    };
}

function getToken() {
    return CONFIG.GITHUB_TOKEN;
}

function hasWriteAccess() {
    return isAdminMode;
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
    const token = getToken();
    if (!token) {
        throw new Error('GitHub Token 未配置，请在 github-api.js 中填写 CONFIG.GITHUB_TOKEN');
    }

    const headers = {
        'Authorization': `token ${token}`,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'warehouse-app'
    };

    if (body && typeof body === 'object') {
        headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : null
    });

    if (response.status === 401) {
        throw new Error('GitHub Token 无效或已过期，请检查 CONFIG.GITHUB_TOKEN');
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

    // 管理员登录（纯前端验证）
    async login(password) {
        const config = checkConfig();
        if (!config.ok) {
            return { success: false, message: '系统配置不完整: ' + config.message };
        }

        // 如果未设置密码，则任何密码都可以通过（用于首次配置）
        if (!CONFIG.ADMIN_PASSWORD) {
            return { success: true, message: '警告：未设置管理员密码，当前任何人都可以进入管理员模式' };
        }

        if (password === CONFIG.ADMIN_PASSWORD) {
            isAdminMode = true;
            window.adminModeEnabled = true;
            localStorage.setItem('adminMode', 'true');
            return { success: true };
        }
        return { success: false, message: '密码错误' };
    },

    // 退出管理员模式
    logout() {
        isAdminMode = false;
        window.adminModeEnabled = false;
        localStorage.removeItem('adminMode');
    },

    // 测试 Token 是否有效
    async testToken() {
        const config = checkConfig();
        if (!config.ok) {
            return { success: false, message: config.message };
        }
        try {
            const url = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}`;
            const result = await githubRequest(url);
            if (result.data) {
                return {
                    success: true,
                    repo: result.data.full_name,
                    private: result.data.private
                };
            }
            return { success: false, message: '无法访问仓库' };
        } catch (e) {
            return { success: false, message: e.message };
        }
    },

    async initDatabase() {
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
        dataCache = createEmptyData();
        dataSha = null;
        await saveDataToGitHub();
    }
};

// ===== 兼容旧代码 =====
function getAdminToken() { return CONFIG.GITHUB_TOKEN; }
function setAdminToken() { /* 不再需要 */ }
function getAdminPassword() { return CONFIG.ADMIN_PASSWORD; }
function setAdminPassword() { /* 不再需要 */ }

// 管理员模式标志（从 localStorage 恢复）
if (localStorage.getItem('adminMode') === 'true') {
    isAdminMode = true;
    window.adminModeEnabled = true;
} else {
    window.adminModeEnabled = false;
}

// 全局暴露
window.GitHubAPI = GitHubAPI;
window.CONFIG = CONFIG;
window.checkConfig = checkConfig;
window.getToken = getToken;
window.hasWriteAccess = hasWriteAccess;
