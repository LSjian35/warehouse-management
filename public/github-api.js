// ==================== GitHub API 前端封装 ====================
<<<<<<< HEAD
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
=======
// 仓库管理系统 - 纯前端版本
// 直接通过浏览器调用 GitHub API，无需后端服务器

const GITHUB_OWNER = 'LSjian35';
const GITHUB_REPO = 'warehouse-management';
const GITHUB_BRANCH = 'main';
const DB_FILE_PATH = 'serverless-db.json';

let dataCache = null;
let dataSha = null;

function getToken() {
    return localStorage.getItem('github_token') || '';
}

function setToken(token) {
    localStorage.setItem('github_token', token);
}

function getAdminPassword() {
    return localStorage.getItem('admin_password') || '';
}

function setAdminPassword(password) {
    localStorage.setItem('admin_password', password);
}

// 初始化空数据
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
function createEmptyData() {
    return {
        projects: [],
        folders: [],
        files: [],
        nextId: { project: 1, folder: 1, file: 1 }
    };
}

<<<<<<< HEAD
// ===== GitHub API 请求 =====
async function githubRequest(url, method = 'GET', body = null) {
    const token = getToken();
    if (!token) {
        throw new Error('GitHub Token 未配置，请在 github-api.js 中填写 CONFIG.GITHUB_TOKEN');
=======
// GitHub API 请求辅助函数
async function githubRequest(url, method = 'GET', body = null) {
    const token = getToken();
    if (!token) {
        throw new Error('请先配置 GitHub Token');
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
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
<<<<<<< HEAD
        throw new Error('GitHub Token 无效或已过期，请检查 CONFIG.GITHUB_TOKEN');
=======
        throw new Error('GitHub Token 无效或已过期');
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
    }
    if (response.status === 404) {
        return { status: 404, data: null };
    }
    if (response.status === 422) {
        const err = await response.json();
        throw new Error(err.message || '请求参数错误');
    }
    if (!response.ok) {
        const text = await response.text();
        throw new Error(`GitHub API 错误 ${response.status}: ${text.substring(0, 200)}`);
    }

    const data = await response.json().catch(() => null);
    return { status: response.status, data };
}

<<<<<<< HEAD
// ===== 数据库读写 =====
async function loadDataFromGitHub() {
    const config = checkConfig();
    if (!config.ok) {
=======
// 从 GitHub 读取数据库
async function loadDataFromGitHub() {
    const token = getToken();
    if (!token) {
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
        if (!dataCache) dataCache = createEmptyData();
        return dataCache;
    }

    try {
<<<<<<< HEAD
        const url = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(CONFIG.DB_FILE)}?ref=${CONFIG.BRANCH}`;
=======
        const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(DB_FILE_PATH)}?ref=${GITHUB_BRANCH}`;
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
        const result = await githubRequest(url);
        if (result.data && result.data.content) {
            const content = atob(result.data.content);
            dataSha = result.data.sha;
            dataCache = JSON.parse(content);
            return dataCache;
        }
    } catch (e) {
        if (e.message.includes('404')) {
<<<<<<< HEAD
=======
            // 文件不存在，创建新数据
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
            dataCache = createEmptyData();
            return dataCache;
        }
        console.error('从 GitHub 读取数据失败:', e.message);
    }

    if (!dataCache) dataCache = createEmptyData();
    return dataCache;
}

<<<<<<< HEAD
async function saveDataToGitHub() {
    const config = checkConfig();
    if (!config.ok || !dataCache) return;

    try {
        const getUrl = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(CONFIG.DB_FILE)}?ref=${CONFIG.BRANCH}`;
=======
// 保存数据到 GitHub
async function saveDataToGitHub() {
    const token = getToken();
    if (!token || !dataCache) return;

    try {
        // 获取最新 SHA
        const getUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(DB_FILE_PATH)}?ref=${GITHUB_BRANCH}`;
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
        let sha = dataSha;
        try {
            const getResult = await githubRequest(getUrl);
            if (getResult.data && getResult.data.sha) {
                sha = getResult.data.sha;
            }
        } catch (e) {
            // 文件可能不存在
        }

        const content = btoa(unescape(encodeURIComponent(JSON.stringify(dataCache, null, 2))));
        const payload = {
            message: 'Update database',
            content: content,
<<<<<<< HEAD
            branch: CONFIG.BRANCH
        };
        if (sha) payload.sha = sha;

        const putUrl = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(CONFIG.DB_FILE)}`;
=======
            branch: GITHUB_BRANCH
        };
        if (sha) payload.sha = sha;

        const putUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(DB_FILE_PATH)}`;
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
        const putResult = await githubRequest(putUrl, 'PUT', payload);
        if (putResult.data && putResult.data.content) {
            dataSha = putResult.data.content.sha;
        }
    } catch (e) {
        console.error('保存数据到 GitHub 失败:', e.message);
        throw e;
    }
}

<<<<<<< HEAD
// ===== 文件上传到 GitHub =====
async function uploadFileToGitHub(filename, base64Content) {
    const token = getToken();
    if (!token) throw new Error('GitHub Token 未配置');

    const filePath = `${CONFIG.FILES_DIR}/${filename}`;
=======
// 上传文件到 GitHub
async function uploadFileToGitHub(filename, base64Content) {
    const token = getToken();
    if (!token) throw new Error('GITHUB_TOKEN 未配置');

    const filePath = `files/${filename}`;
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360

    // 获取现有文件 SHA
    let sha = null;
    try {
<<<<<<< HEAD
        const getUrl = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(filePath)}?ref=${CONFIG.BRANCH}`;
=======
        const getUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(filePath)}?ref=${GITHUB_BRANCH}`;
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
        const getResult = await githubRequest(getUrl);
        if (getResult.data && getResult.data.sha) {
            sha = getResult.data.sha;
        }
    } catch (e) {
        // 文件不存在
    }

    const payload = {
        message: sha ? `Update ${filename}` : `Upload ${filename}`,
        content: base64Content,
<<<<<<< HEAD
        branch: CONFIG.BRANCH
    };
    if (sha) payload.sha = sha;

    const putUrl = `https://api.github.com/repos/${CONFIG.OWNER}/${CONFIG.REPO}/contents/${encodeURIComponent(filePath)}`;
    const putResult = await githubRequest(putUrl, 'PUT', payload);
    if (putResult.data && putResult.data.content) {
        return `https://raw.githubusercontent.com/${CONFIG.OWNER}/${CONFIG.REPO}/${CONFIG.BRANCH}/${filePath}`;
=======
        branch: GITHUB_BRANCH
    };
    if (sha) payload.sha = sha;

    const putUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(filePath)}`;
    const putResult = await githubRequest(putUrl, 'PUT', payload);
    if (putResult.data && putResult.data.content) {
        return `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${filePath}`;
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
    }
    throw new Error('文件上传失败');
}

<<<<<<< HEAD
// ===== API 接口 =====
const GitHubAPI = {
    // 配置检查
    checkConfig,

=======
// ==================== API 接口（与后端兼容） ====================

const GitHubAPI = {
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
    // 项目
    async getProjects() {
        const data = await loadDataFromGitHub();
        return data.projects;
    },

    async createProject(name) {
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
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
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
        const data = await loadDataFromGitHub();
        const projectId = parseInt(id);
        data.files = data.files.filter(f => !(f.parent_id === projectId && f.parent_type === 'project'));
        data.folders = data.folders.filter(f => f.project_id !== projectId);
        data.projects = data.projects.filter(p => p.id !== projectId);
        await saveDataToGitHub();
        return { message: '项目已删除' };
    },

    async renameProject(id, name) {
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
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
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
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
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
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
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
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
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
        const token = getToken();
        if (!token) throw new Error('GITHUB_TOKEN 未配置，无法上传文件');
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360

        // 读取文件为 base64
        const arrayBuffer = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        const base64Content = btoa(binary);

        const downloadUrl = await uploadFileToGitHub(file.name, base64Content);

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
        await saveDataToGitHub();
        return fileRecord;
    },

    async deleteFile(id) {
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
        const data = await loadDataFromGitHub();
        const fileId = parseInt(id);
        data.files = data.files.filter(f => f.id !== fileId);
        await saveDataToGitHub();
        return { message: '文件已删除' };
    },

    async patchFile(id, updates) {
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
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

<<<<<<< HEAD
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
            return { success: true };
        }
        return { success: false, message: '密码错误' };
    },

    // 退出管理员模式
    logout() {
        isAdminMode = false;
        window.adminModeEnabled = false;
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
=======
    // 管理员
    async login(password) {
        const adminPassword = getAdminPassword();
        if (!adminPassword) {
            // 首次登录，设置密码
            setAdminPassword(password);
            return { success: true };
        }
        return { success: password === adminPassword };
    },

    // 配置
    async testToken(token) {
        try {
            const response = await fetch('https://api.github.com/user', {
                headers: {
                    'Authorization': `token ${token}`,
                    'Accept': 'application/vnd.github.v3+json',
                    'User-Agent': 'warehouse-app'
                }
            });
            if (response.ok) {
                const user = await response.json();
                return { success: true, login: user.login };
            }
            return { success: false };
        } catch (e) {
            return { success: false };
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
        }
    },

    async initDatabase() {
<<<<<<< HEAD
        if (!hasWriteAccess()) throw new Error('需要管理员权限');
=======
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
        dataCache = createEmptyData();
        dataSha = null;
        await saveDataToGitHub();
    }
};

<<<<<<< HEAD
// ===== 兼容旧代码 =====
function getAdminToken() { return CONFIG.GITHUB_TOKEN; }
function setAdminToken() { /* 不再需要 */ }
function getAdminPassword() { return CONFIG.ADMIN_PASSWORD; }
function setAdminPassword() { /* 不再需要 */ }

// 管理员模式标志
window.adminModeEnabled = false;

// 全局暴露
window.GitHubAPI = GitHubAPI;
window.CONFIG = CONFIG;
window.checkConfig = checkConfig;
window.getToken = getToken;
window.hasWriteAccess = hasWriteAccess;
=======
// ==================== 全局暴露 ====================
window.GitHubAPI = GitHubAPI;
window.setToken = setToken;
window.getToken = getToken;
window.setAdminPassword = setAdminPassword;
window.getAdminPassword = getAdminPassword;
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
