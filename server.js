const express = require('express');
const cors = require('cors');
const multer = require('multer');
const https = require('https');

const app = express();

// GitHub 配置
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const GITHUB_OWNER = 'LSjian35';
const GITHUB_REPO = 'warehouse-management';
const GITHUB_BRANCH = 'main';
const DB_FILE_PATH = 'serverless-db.json';

// 内存缓存
dataCache = null;
dataSha = null;

// 修复文件名编码问题
function fixFilename(name) {
    if (!name) return name;
    try {
        return Buffer.from(name, 'latin1').toString('utf8');
    } catch (e) {
        return name;
    }
}

// GitHub API 请求辅助函数
function githubRequest(options, payload = null) {
    return new Promise((resolve, reject) => {
        const req = https.request(options, (res) => {
            let body = '';
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                try {
                    const data = body ? JSON.parse(body) : {};
                    resolve({ statusCode: res.statusCode, data });
                } catch (e) {
                    resolve({ statusCode: res.statusCode, data: body });
                }
            });
        });
        req.on('error', reject);
        if (payload) {
            req.write(JSON.stringify(payload));
        }
        req.end();
    });
}

// 从 GitHub 读取 db.json
async function loadDataFromGitHub() {
    if (!GITHUB_TOKEN) {
        // 没有 Token 时使用内存数据
        if (!dataCache) {
            dataCache = {
                projects: [],
                folders: [],
                files: [],
                nextId: { project: 1, folder: 1, file: 1 }
            };
        }
        return dataCache;
    }

    try {
        const options = {
            hostname: 'api.github.com',
            path: `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(DB_FILE_PATH)}?ref=${GITHUB_BRANCH}`,
            method: 'GET',
            headers: {
                'Authorization': `token ${GITHUB_TOKEN}`,
                'User-Agent': 'warehouse-app',
                'Accept': 'application/vnd.github.v3+json'
            }
        };
        const result = await githubRequest(options);
        if (result.statusCode === 200 && result.data.content) {
            const content = Buffer.from(result.data.content, 'base64').toString('utf8');
            dataSha = result.data.sha;
            dataCache = JSON.parse(content);
            return dataCache;
        }
    } catch (e) {
        console.error('从 GitHub 读取数据失败:', e.message);
    }

    // 如果读取失败，初始化空数据
    if (!dataCache) {
        dataCache = {
            projects: [],
            folders: [],
            files: [],
            nextId: { project: 1, folder: 1, file: 1 }
        };
    }
    return dataCache;
}

// 保存数据到 GitHub
async function saveDataToGitHub() {
    if (!GITHUB_TOKEN || !dataCache) return;

    try {
        // 先获取最新的 SHA（防止冲突）
        const getOptions = {
            hostname: 'api.github.com',
            path: `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(DB_FILE_PATH)}?ref=${GITHUB_BRANCH}`,
            method: 'GET',
            headers: {
                'Authorization': `token ${GITHUB_TOKEN}`,
                'User-Agent': 'warehouse-app',
                'Accept': 'application/vnd.github.v3+json'
            }
        };
        const getResult = await githubRequest(getOptions);
        let sha = dataSha;
        if (getResult.statusCode === 200 && getResult.data.sha) {
            sha = getResult.data.sha;
        }

        const content = Buffer.from(JSON.stringify(dataCache, null, 2)).toString('base64');
        const payload = {
            message: 'Update database',
            content: content,
            branch: GITHUB_BRANCH
        };
        if (sha) payload.sha = sha;

        const putOptions = {
            hostname: 'api.github.com',
            path: `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(DB_FILE_PATH)}`,
            method: 'PUT',
            headers: {
                'Authorization': `token ${GITHUB_TOKEN}`,
                'User-Agent': 'warehouse-app',
                'Accept': 'application/vnd.github.v3+json',
                'Content-Type': 'application/json'
            }
        };
        const putResult = await githubRequest(putOptions, payload);
        if (putResult.statusCode === 200 || putResult.statusCode === 201) {
            dataSha = putResult.data.content?.sha || sha;
        }
    } catch (e) {
        console.error('保存数据到 GitHub 失败:', e.message);
    }
}

// 初始化数据（从 GitHub 加载）
async function initData() {
    return await loadDataFromGitHub();
}

// 保存数据（同步到 GitHub）
async function saveData() {
    await saveDataToGitHub();
}

// GitHub API 上传文件
function uploadToGitHub(filename, contentBase64) {
    return new Promise(async (resolve, reject) => {
        if (!GITHUB_TOKEN) {
            return reject(new Error('GITHUB_TOKEN 未配置'));
        }

        const filePath = `files/${filename}`;

        // Step 1: 尝试获取现有文件的 SHA
        const getOptions = {
            hostname: 'api.github.com',
            path: `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(filePath)}?ref=${GITHUB_BRANCH}`,
            method: 'GET',
            headers: {
                'Authorization': `token ${GITHUB_TOKEN}`,
                'User-Agent': 'warehouse-app',
                'Accept': 'application/vnd.github.v3+json'
            }
        };

        try {
            const getResult = await githubRequest(getOptions);
            let sha = null;
            if (getResult.statusCode === 200 && getResult.data.sha) {
                sha = getResult.data.sha;
            }

            // Step 2: 创建或更新文件
            const payload = {
                message: sha ? `Update ${filename}` : `Upload ${filename}`,
                content: contentBase64,
                branch: GITHUB_BRANCH
            };
            if (sha) payload.sha = sha;

            const putOptions = {
                hostname: 'api.github.com',
                path: `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(filePath)}`,
                method: 'PUT',
                headers: {
                    'Authorization': `token ${GITHUB_TOKEN}`,
                    'User-Agent': 'warehouse-app',
                    'Accept': 'application/vnd.github.v3+json',
                    'Content-Type': 'application/json'
                }
            };

            const putResult = await githubRequest(putOptions, payload);
            if (putResult.statusCode === 200 || putResult.statusCode === 201) {
                const rawUrl = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${filePath}`;
                resolve(rawUrl);
            } else {
                reject(new Error(`GitHub API 错误: ${putResult.statusCode}`));
            }
        } catch (err) {
            reject(err);
        }
    });
}

// 配置文件上传（使用内存存储，然后推送到 GitHub）
const storage = multer.memoryStorage();
const upload = multer({ storage: storage });

// 中间件
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static('public'));

// ===== API 路由 =====

// 获取所有项目
app.get('/api/projects', async (req, res) => {
    const data = await initData();
    res.json(data.projects);
});

// 创建项目
app.post('/api/projects', async (req, res) => {
    const data = await initData();
    const { name } = req.body;
    const project = {
        id: data.nextId.project++,
        name,
        created_at: new Date().toISOString()
    };
    data.projects.push(project);
    await saveData();
    res.json(project);
});

// 删除项目
app.delete('/api/projects/:id', async (req, res) => {
    const data = await initData();
    const projectId = parseInt(req.params.id);

    data.files = data.files.filter(f => !(f.parent_id === projectId && f.parent_type === 'project'));
    data.folders = data.folders.filter(f => f.project_id !== projectId);
    data.projects = data.projects.filter(p => p.id !== projectId);

    await saveData();
    res.json({ message: '项目已删除' });
});

// 获取项目下的文件夹
app.get('/api/projects/:id/folders', async (req, res) => {
    const data = await initData();
    const projectId = parseInt(req.params.id);
    const parentFolderId = req.query.parent_folder_id ? parseInt(req.query.parent_folder_id) : null;
    const folders = data.folders.filter(f => {
        if (f.project_id !== projectId) return false;
        const folderParentId = f.parent_folder_id || null;
        return folderParentId === parentFolderId;
    });
    res.json(folders);
});

// 获取单个文件夹
app.get('/api/folders/:id', async (req, res) => {
    const data = await initData();
    const folderId = parseInt(req.params.id);
    const folder = data.folders.find(f => f.id === folderId);
    if (!folder) return res.status(404).json({ error: '文件夹不存在' });
    res.json(folder);
});

// 创建文件夹
app.post('/api/folders', async (req, res) => {
    const data = await initData();
    const { name, project_id, parent_folder_id } = req.body;
    const folder = {
        id: data.nextId.folder++,
        name,
        project_id: parseInt(project_id),
        parent_folder_id: parent_folder_id ? parseInt(parent_folder_id) : null,
        created_at: new Date().toISOString()
    };
    data.folders.push(folder);
    await saveData();
    res.json(folder);
});

// 删除文件夹
app.delete('/api/folders/:id', async (req, res) => {
    const data = await initData();
    const folderId = parseInt(req.params.id);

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

    await saveData();
    res.json({ message: '文件夹已删除' });
});

// 移动或重命名文件夹
app.patch('/api/folders/:id', async (req, res) => {
    const data = await initData();
    const folderId = parseInt(req.params.id);
    const { parent_folder_id, name } = req.body;
    const folder = data.folders.find(f => f.id === folderId);
    if (!folder) return res.status(404).json({ error: '文件夹不存在' });
    if (parent_folder_id !== undefined) {
        if (parent_folder_id === folderId) {
            return res.status(400).json({ error: '不能移动到自身' });
        }
        function isDescendant(parentId, childId) {
            const children = data.folders.filter(f => f.parent_folder_id === parentId);
            for (const child of children) {
                if (child.id === childId) return true;
                if (isDescendant(child.id, childId)) return true;
            }
            return false;
        }
        if (parent_folder_id && isDescendant(folderId, parseInt(parent_folder_id))) {
            return res.status(400).json({ error: '不能移动到子文件夹中' });
        }
        folder.parent_folder_id = parent_folder_id ? parseInt(parent_folder_id) : null;
    }
    if (name !== undefined) folder.name = name;
    await saveData();
    res.json(folder);
});

// 重命名项目
app.patch('/api/projects/:id', async (req, res) => {
    const data = await initData();
    const projectId = parseInt(req.params.id);
    const { name } = req.body;
    const project = data.projects.find(p => p.id === projectId);
    if (!project) return res.status(404).json({ error: '项目不存在' });
    if (name !== undefined) project.name = name;
    await saveData();
    res.json(project);
});

// 移动或重命名文件
app.patch('/api/files/:id', async (req, res) => {
    const data = await initData();
    const fileId = parseInt(req.params.id);
    const { parent_id, parent_type, name } = req.body;
    const file = data.files.find(f => f.id === fileId);
    if (!file) return res.status(404).json({ error: '文件不存在' });
    if (parent_id !== undefined) file.parent_id = parseInt(parent_id);
    if (parent_type !== undefined) file.parent_type = parent_type;
    if (name !== undefined) {
        file.name = name;
        file.original_name = name;
    }
    await saveData();
    res.json(file);
});

// 获取文件列表
app.get('/api/files', async (req, res) => {
    const data = await initData();
    const parent_id = parseInt(req.query.parent_id);
    const parent_type = req.query.parent_type;
    const files = data.files.filter(f => f.parent_id === parent_id && f.parent_type === parent_type);
    res.json(files);
});

// 上传文件 -> 推送到 GitHub
app.post('/api/files', upload.single('file'), async (req, res) => {
    const file = req.file;
    if (!file) {
        return res.status(400).json({ error: '没有上传文件' });
    }

    try {
        const fixedName = fixFilename(file.originalname);
        let downloadUrl = null;

        if (GITHUB_TOKEN) {
            const base64Content = file.buffer.toString('base64');
            downloadUrl = await uploadToGitHub(fixedName, base64Content);
        } else {
            return res.status(500).json({ error: 'GITHUB_TOKEN 未配置，无法上传文件' });
        }

        const data = await initData();
        const { parent_id, parent_type } = req.body;
        const fileRecord = {
            id: data.nextId.file++,
            name: fixedName,
            original_name: fixedName,
            url: downloadUrl,
            size: file.size,
            type: file.mimetype,
            parent_id: parseInt(parent_id),
            parent_type: parent_type,
            created_at: new Date().toISOString()
        };

        data.files.push(fileRecord);
        await saveData();
        res.json(fileRecord);
    } catch (err) {
        console.error('文件上传错误:', err);
        res.status(500).json({ error: '文件上传失败', details: err.message });
    }
});

// 获取单个文件信息
app.get('/api/files/:id', async (req, res) => {
    const data = await initData();
    const fileId = parseInt(req.params.id);
    const file = data.files.find(f => f.id === fileId);
    if (!file) return res.status(404).json({ error: '文件不存在' });
    res.json(file);
});

// 预览文件 -> 根据类型返回 HTML 页面
app.get('/api/files/:id/preview', async (req, res) => {
    try {
        const data = await initData();
        const fileId = parseInt(req.params.id);
        const file = data.files.find(f => f.id === fileId);
        if (!file) return res.status(404).send('文件不存在');

        if (file.url) {
            // GitHub 文件 -> 用 iframe 嵌入 URL
            res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${file.name}</title>
<style>*{margin:0;padding:0}body{background:#f8f7f4}</style></head><body>
<iframe src="${file.url}" style="width:100%;height:100vh;border:none"></iframe></body></html>`);
            return;
        } else {
            return res.status(404).send('文件链接不可用');
        }
    } catch (err) {
        console.error('预览错误:', err);
        res.status(500).send('预览失败: ' + err.message);
    }
});

// 下载文件 -> GitHub 重定向
app.get('/api/files/:id/download', async (req, res) => {
    const data = await initData();
    const fileId = parseInt(req.params.id);
    const file = data.files.find(f => f.id === fileId);

    if (!file) {
        return res.status(404).json({ error: '文件不存在' });
    }

    if (file.url) {
        // GitHub 文件，重定向
        res.redirect(file.url);
    } else {
        res.status(404).json({ error: '文件链接不可用' });
    }
});

// 删除文件 -> 只删除本地记录（GitHub 文件保留，永久可用）
app.delete('/api/files/:id', async (req, res) => {
    const data = await initData();
    const fileId = parseInt(req.params.id);

    data.files = data.files.filter(f => f.id !== fileId);
    await saveData();
    res.json({ message: '文件已删除' });
});

// 移动文件
app.patch('/api/files/:id', async (req, res) => {
    const data = await initData();
    const fileId = parseInt(req.params.id);
    const { parent_id, parent_type } = req.body;
    const file = data.files.find(f => f.id === fileId);
    if (!file) return res.status(404).json({ error: '文件不存在' });
    if (parent_id !== undefined) file.parent_id = parseInt(parent_id);
    if (parent_type !== undefined) file.parent_type = parent_type;
    await saveData();
    res.json(file);
});

// 管理员登录验证
app.post('/api/admin/login', (req, res) => {
    const { password } = req.body;
    const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
    if (!ADMIN_PASSWORD) {
        return res.status(500).json({ success: false, error: '服务器未配置管理员密码' });
    }
    if (password === ADMIN_PASSWORD) {
        res.json({ success: true });
    } else {
        res.json({ success: false });
    }
});

// 健康检查
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
<<<<<<< HEAD

// 本地开发时使用端口监听
if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL) {
    const PORT = process.env.PORT || 3002;
    app.listen(PORT, () => console.log('Server running on port', PORT));
}

module.exports = app;
=======
PORT
>>>>>>> e283d85f67d8c8f7111d9900c52cc2d719a82360
