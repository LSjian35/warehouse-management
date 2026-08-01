// ==================== GitHub API 前端封装 ====================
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
function createEmptyData() {
    return {
        projects: [],
        folders: [],
        files: [],
        nextId: { project: 1, folder: 1, file: 1 }
    };
}

// GitHub API 请求辅助函数
async function githubRequest(url, method = 'GET', body = null) {
    const token = getToken();
    if (!token) {
        throw new Error('请先配置 GitHub Token');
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
        throw new Error('GitHub Token 无效或已过期');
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

// 从 GitHub 读取数据库
async function loadDataFromGitHub() {
    const token = getToken();
    if (!token) {
        if (!dataCache) dataCache = createEmptyData();
        return dataCache;
    }

    try {
        const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(DB_FILE_PATH)}?ref=${GITHUB_BRANCH}`;
        const result = await githubRequest(url);
        if (result.data && result.data.content) {
            const content = atob(result.data.content);
            dataSha = result.data.sha;
            dataCache = JSON.parse(content);
            return dataCache;
        }
    } catch (e) {
        if (e.message.includes('404')) {
            // 文件不存在，创建新数据
            dataCache = createEmptyData();
            return dataCache;
        }
        console.error('从 GitHub 读取数据失败:', e.message);
    }

    if (!dataCache) dataCache = createEmptyData();
    return dataCache;
}

// 保存数据到 GitHub
async function saveDataToGitHub() {
    const token = getToken();
    if (!token || !dataCache) return;

    try {
        // 获取最新 SHA
        const getUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(DB_FILE_PATH)}?ref=${GITHUB_BRANCH}`;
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
            branch: GITHUB_BRANCH
        };
        if (sha) payload.sha = sha;

        const putUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(DB_FILE_PATH)}`;
        const putResult = await githubRequest(putUrl, 'PUT', payload);
        if (putResult.data && putResult.data.content) {
            dataSha = putResult.data.content.sha;
        }
    } catch (e) {
        console.error('保存数据到 GitHub 失败:', e.message);
        throw e;
    }
}

// 上传文件到 GitHub
async function uploadFileToGitHub(filename, base64Content) {
    const token = getToken();
    if (!token) throw new Error('GITHUB_TOKEN 未配置');

    const filePath = `files/${filename}`;

    // 获取现有文件 SHA
    let sha = null;
    try {
        const getUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(filePath)}?ref=${GITHUB_BRANCH}`;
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
        branch: GITHUB_BRANCH
    };
    if (sha) payload.sha = sha;

    const putUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(filePath)}`;
    const putResult = await githubRequest(putUrl, 'PUT', payload);
    if (putResult.data && putResult.data.content) {
        return `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${filePath}`;
    }
    throw new Error('文件上传失败');
}

// ==================== API 接口（与后端兼容） ====================

const GitHubAPI = {
    // 项目
    async getProjects() {
        const data = await loadDataFromGitHub();
        return data.projects;
    },

    async createProject(name) {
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
        const data = await loadDataFromGitHub();
        const projectId = parseInt(id);
        data.files = data.files.filter(f => !(f.parent_id === projectId && f.parent_type === 'project'));
        data.folders = data.folders.filter(f => f.project_id !== projectId);
        data.projects = data.projects.filter(p => p.id !== projectId);
        await saveDataToGitHub();
        return { message: '项目已删除' };
    },

    async renameProject(id, name) {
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
        const token = getToken();
        if (!token) throw new Error('GITHUB_TOKEN 未配置，无法上传文件');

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
        const data = await loadDataFromGitHub();
        const fileId = parseInt(id);
        data.files = data.files.filter(f => f.id !== fileId);
        await saveDataToGitHub();
        return { message: '文件已删除' };
    },

    async patchFile(id, updates) {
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
        }
    },

    async initDatabase() {
        dataCache = createEmptyData();
        dataSha = null;
        await saveDataToGitHub();
    }
};

// ==================== 全局暴露 ====================
window.GitHubAPI = GitHubAPI;
window.setToken = setToken;
window.getToken = getToken;
window.setAdminPassword = setAdminPassword;
window.getAdminPassword = getAdminPassword;
