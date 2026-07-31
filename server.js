const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const https = require('https');

const app = express();
const PORT = process.env.PORT || 3002;

// GitHub 配置
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const GITHUB_OWNER = 'LSjian35';
const GITHUB_REPO = 'warehouse-management';
const GITHUB_BRANCH = 'main';

// 临时文件存储目录（用于接收上传文件后再推送到 GitHub）
const STORAGE_ROOT = process.env.STORAGE_ROOT || path.join(__dirname, 'storage');
const uploadsDir = path.join(STORAGE_ROOT, 'uploads');
const dataDir = path.join(STORAGE_ROOT, 'data');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

// 修复文件名编码问题（处理 UTF-8 被当作 Latin-1 的情况）
function fixFilename(name) {
    if (!name) return name;
    try {
        return Buffer.from(name, 'latin1').toString('utf8');
    } catch (e) {
        return name;
    }
}

// 数据文件路径
const DATA_FILE = path.join(dataDir, 'db.json');

// 初始化数据
function initData() {
    if (!fs.existsSync(DATA_FILE)) {
        const initialData = {
            projects: [],
            folders: [],
            files: [],
            nextId: { project: 1, folder: 1, file: 1 }
        };
        fs.writeFileSync(DATA_FILE, JSON.stringify(initialData, null, 2));
        return initialData;
    }
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}

// 保存数据
function saveData(data) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

// GitHub API 上传文件
function uploadToGitHub(filename, contentBase64) {
    return new Promise((resolve, reject) => {
        if (!GITHUB_TOKEN) {
            return reject(new Error('GITHUB_TOKEN 未配置'));
        }

        const filePath = `files/${filename}`;
        
        // Step 1: 尝试获取现有文件的 SHA（用于更新已存在文件）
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
        
        const getReq = https.request(getOptions, (getRes) => {
            let body = '';
            getRes.on('data', chunk => body += chunk);
            getRes.on('end', () => {
                let sha = null;
                if (getRes.statusCode === 200) {
                    try {
                        const data = JSON.parse(body);
                        sha = data.sha;
                    } catch(e) {}
                }
                
                // Step 2: 创建或更新文件
                const payload = {
                    message: sha ? `Update ${filename}` : `Upload ${filename}`,
                    content: contentBase64,
                    branch: GITHUB_BRANCH
                };
                if (sha) payload.sha = sha;
                
                const putData = JSON.stringify(payload);
                
                const putOptions = {
                    hostname: 'api.github.com',
                    path: `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(filePath)}`,
                    method: 'PUT',
                    headers: {
                        'Authorization': `token ${GITHUB_TOKEN}`,
                        'User-Agent': 'warehouse-app',
                        'Accept': 'application/vnd.github.v3+json',
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(putData)
                    }
                };
                
                const putReq = https.request(putOptions, (putRes) => {
                    let putBody = '';
                    putRes.on('data', chunk => putBody += chunk);
                    putRes.on('end', () => {
                        if (putRes.statusCode === 200 || putRes.statusCode === 201) {
                            try {
                                const result = JSON.parse(putBody);
                                // 构建 raw GitHub URL
                                const rawUrl = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${filePath}`;
                                resolve(rawUrl);
                            } catch(e) {
                                reject(new Error('解析 GitHub 响应失败'));
                            }
                        } else {
                            reject(new Error(`GitHub API 错误: ${putRes.statusCode} ${putBody}`));
                        }
                    });
                });
                
                putReq.on('error', reject);
                putReq.write(putData);
                putReq.end();
            });
        });
        
        getReq.on('error', (err) => {
            // 如果 GET 失败，直接尝试创建
            const putData = JSON.stringify({
                message: `Upload ${filename}`,
                content: contentBase64,
                branch: GITHUB_BRANCH
            });
            
            const putOptions = {
                hostname: 'api.github.com',
                path: `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${encodeURIComponent(filePath)}`,
                method: 'PUT',
                headers: {
                    'Authorization': `token ${GITHUB_TOKEN}`,
                    'User-Agent': 'warehouse-app',
                    'Accept': 'application/vnd.github.v3+json',
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(putData)
                }
            };
            
            const putReq = https.request(putOptions, (putRes) => {
                let putBody = '';
                putRes.on('data', chunk => putBody += chunk);
                putRes.on('end', () => {
                    if (putRes.statusCode === 200 || putRes.statusCode === 201) {
                        try {
                            const result = JSON.parse(putBody);
                            const rawUrl = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${filePath}`;
                            resolve(rawUrl);
                        } catch(e) {
                            reject(new Error('解析 GitHub 响应失败'));
                        }
                    } else {
                        reject(new Error(`GitHub API 错误: ${putRes.statusCode} ${putBody}`));
                    }
                });
            });
            
            putReq.on('error', reject);
            putReq.write(putData);
            putReq.end();
        });
        
        getReq.end();
    });
}

// 配置文件上传（临时存储到本地，然后推送到 GitHub）
const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadsDir);
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const fixedName = fixFilename(file.originalname);
        cb(null, uniqueSuffix + '-' + fixedName);
    }
});
const upload = multer({ storage: storage });

// 中间件
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// ===== API 路由 =====

// 获取所有项目
app.get('/api/projects', (req, res) => {
    const data = initData();
    res.json(data.projects);
});

// 创建项目
app.post('/api/projects', (req, res) => {
    const data = initData();
    const { name } = req.body;
    const project = {
        id: data.nextId.project++,
        name,
        created_at: new Date().toISOString()
    };
    data.projects.push(project);
    saveData(data);
    res.json(project);
});

// 删除项目
app.delete('/api/projects/:id', (req, res) => {
    const data = initData();
    const projectId = parseInt(req.params.id);
    
    data.files = data.files.filter(f => !(f.parent_id === projectId && f.parent_type === 'project'));
    data.folders = data.folders.filter(f => f.project_id !== projectId);
    data.projects = data.projects.filter(p => p.id !== projectId);
    
    saveData(data);
    res.json({ message: '项目已删除' });
});

// 获取项目下的文件夹
app.get('/api/projects/:id/folders', (req, res) => {
    const data = initData();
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
app.get('/api/folders/:id', (req, res) => {
    const data = initData();
    const folderId = parseInt(req.params.id);
    const folder = data.folders.find(f => f.id === folderId);
    if (!folder) return res.status(404).json({ error: '文件夹不存在' });
    res.json(folder);
});

// 创建文件夹
app.post('/api/folders', (req, res) => {
    const data = initData();
    const { name, project_id, parent_folder_id } = req.body;
    const folder = {
        id: data.nextId.folder++,
        name,
        project_id: parseInt(project_id),
        parent_folder_id: parent_folder_id ? parseInt(parent_folder_id) : null,
        created_at: new Date().toISOString()
    };
    data.folders.push(folder);
    saveData(data);
    res.json(folder);
});

// 删除文件夹
app.delete('/api/folders/:id', (req, res) => {
    const data = initData();
    const folderId = parseInt(req.params.id);
    
    // 递归获取所有子文件夹 ID
    function getAllSubFolderIds(parentId) {
        const ids = [parentId];
        const children = data.folders.filter(f => f.parent_folder_id === parentId);
        for (const child of children) {
            ids.push(...getAllSubFolderIds(child.id));
        }
        return ids;
    }
    
    const allFolderIds = getAllSubFolderIds(folderId);
    
    // 删除这些文件夹中的所有文件
    data.files = data.files.filter(f => !(f.parent_type === 'folder' && allFolderIds.includes(f.parent_id)));
    // 删除这些文件夹
    data.folders = data.folders.filter(f => !allFolderIds.includes(f.id));
    
    saveData(data);
    res.json({ message: '文件夹已删除' });
});

// 移动或重命名文件夹
app.patch('/api/folders/:id', (req, res) => {
    const data = initData();
    const folderId = parseInt(req.params.id);
    const { parent_folder_id, name } = req.body;
    const folder = data.folders.find(f => f.id === folderId);
    if (!folder) return res.status(404).json({ error: '文件夹不存在' });
    if (parent_folder_id !== undefined) {
        // 防止移动到自身或其子文件夹中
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
    saveData(data);
    res.json(folder);
});

// 重命名项目
app.patch('/api/projects/:id', (req, res) => {
    const data = initData();
    const projectId = parseInt(req.params.id);
    const { name } = req.body;
    const project = data.projects.find(p => p.id === projectId);
    if (!project) return res.status(404).json({ error: '项目不存在' });
    if (name !== undefined) project.name = name;
    saveData(data);
    res.json(project);
});

// 移动或重命名文件
app.patch('/api/files/:id', (req, res) => {
    const data = initData();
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
    saveData(data);
    res.json(file);
});

// 获取文件列表
app.get('/api/files', (req, res) => {
    const data = initData();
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
            // 有 Token 时推送到 GitHub
            const fileContent = fs.readFileSync(file.path);
            const base64Content = fileContent.toString('base64');
            downloadUrl = await uploadToGitHub(fixedName, base64Content);
            // 删除临时文件
            try { fs.unlinkSync(file.path); } catch(e) {}
        } else {
            // 没有 Token 时保存到本地 storage 目录
            const localDir = path.join(STORAGE_ROOT, 'files');
            if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
            const localPath = path.join(localDir, fixedName);
            fs.renameSync(file.path, localPath);
            downloadUrl = `/local-files/${encodeURIComponent(fixedName)}`;
        }

        const data = initData();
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
        saveData(data);
        res.json(fileRecord);
    } catch (err) {
        console.error('文件上传错误:', err);
        // 删除临时文件
        try { fs.unlinkSync(file.path); } catch(e) {}
        res.status(500).json({ error: '文件上传失败', details: err.message });
    }
});

// 本地文件下载（Express 已自动解码 URL 参数，不需要再 decodeURIComponent）
app.get('/local-files/:filename', (req, res) => {
    try {
        const filePath = path.join(STORAGE_ROOT, 'files', req.params.filename);
        if (fs.existsSync(filePath)) {
            res.sendFile(filePath);
        } else {
            res.status(404).json({ error: '文件不存在' });
        }
    } catch (err) {
        console.error('local-files error:', err);
        res.status(500).json({ error: '文件读取失败' });
    }
});

// 获取单个文件信息
app.get('/api/files/:id', (req, res) => {
    const data = initData();
    const fileId = parseInt(req.params.id);
    const file = data.files.find(f => f.id === fileId);
    if (!file) return res.status(404).json({ error: '文件不存在' });
    res.json(file);
});

// 预览文件 -> 根据类型返回 HTML 页面
app.get('/api/files/:id/preview', (req, res) => {
    try {
    const data = initData();
    const fileId = parseInt(req.params.id);
    const file = data.files.find(f => f.id === fileId);
    if (!file) return res.status(404).send('文件不存在');

    let filePath;
    if (file.url && file.url.startsWith('/local-files/')) {
        filePath = path.join(STORAGE_ROOT, 'files', file.name);
    } else if (file.url) {
        // GitHub 文件 -> 用 iframe 嵌入 URL
        res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${file.name}</title>
<style>*{margin:0;padding:0}body{background:#f8f7f4}</style></head><body>
<iframe src="${file.url}" style="width:100%;height:100vh;border:none"></iframe></body></html>`);
        return;
    } else {
        return res.status(404).send('文件链接不可用');
    }

    if (!fs.existsSync(filePath)) return res.status(404).send('文件不存在');

    const ext = file.name.split('.').pop().toLowerCase();
    const imageExts = ['jpg','jpeg','png','gif','bmp','webp','svg','ico'];
    const videoExts = ['mp4','webm','ogg','mov','avi'];
    const audioExts = ['mp3','wav','ogg','flac','aac'];

    if (imageExts.includes(ext)) {
        // 图片 -> 内嵌显示
        const imgSrc = `/local-files/${encodeURIComponent(file.name)}`;
        res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${file.name}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#f8f7f4;display:flex;flex-direction:column;align-items:center;min-height:100vh;padding:20px}
.header{width:100%;max-width:900px;display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid #d8d5ce;margin-bottom:20px}
.header h1{font-size:16px;color:#4c1d95;font-weight:600}
.header a{color:#7a7a7a;text-decoration:none;font-size:13px}
.header a:hover{color:#4c1d95}
img{max-width:100%;max-height:80vh;border-radius:8px;box-shadow:0 4px 24px rgba(0,0,0,0.1)}
</style></head><body>
<div class="header"><h1>${file.name}</h1><a href="/api/files/${file.id}/download" download>下载文件</a></div>
<img src="${imgSrc}" /></body></html>`);
    } else if (videoExts.includes(ext)) {
        const vidSrc = `/local-files/${encodeURIComponent(file.name)}`;
        res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${file.name}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#f8f7f4;display:flex;flex-direction:column;align-items:center;min-height:100vh;padding:20px}
.header{width:100%;max-width:900px;display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid #d8d5ce;margin-bottom:20px}
.header h1{font-size:16px;color:#4c1d95;font-weight:600}
.header a{color:#7a7a7a;text-decoration:none;font-size:13px}
.header a:hover{color:#4c1d95}
video{max-width:100%;max-height:80vh;border-radius:8px}
</style></head><body>
<div class="header"><h1>${file.name}</h1><a href="/api/files/${file.id}/download" download>下载文件</a></div>
<video controls autoplay src="${vidSrc}"></video></body></html>`);
    } else if (audioExts.includes(ext)) {
        const audSrc = `/local-files/${encodeURIComponent(file.name)}`;
        res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${file.name}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#f8f7f4;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;padding:20px}
.header{width:100%;max-width:900px;display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid #d8d5ce;margin-bottom:40px}
.header h1{font-size:16px;color:#4c1d95;font-weight:600}
.header a{color:#7a7a7a;text-decoration:none;font-size:13px}
.header a:hover{color:#4c1d95}
audio{width:100%;max-width:600px}
</style></head><body>
<div class="header"><h1>${file.name}</h1><a href="/api/files/${file.id}/download" download>下载文件</a></div>
<audio controls autoplay src="${audSrc}"></audio></body></html>`);
    } else if (ext === 'pdf' || ext === 'html' || ext === 'htm') {
        const src = `/local-files/${encodeURIComponent(file.name)}`;
        res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${file.name}</title>
<style>*{margin:0;padding:0}body{background:#f8f7f4}</style></head><body>
<iframe src="${src}" style="width:100%;height:100vh;border:none"></iframe></body></html>`);
    } else {
        // 文本/代码/其他 -> 纯文本预览
        fs.readFile(filePath, 'utf-8', (err, content) => {
            if (err) return res.status(500).send('读取失败');
            const escaped = content.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
            res.send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${file.name}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#f8f7f4;color:#2c2c2c;font-family:'Cascadia Code','Fira Code','Consolas',monospace;padding:20px 32px}
.header{display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid #d8d5ce;margin-bottom:16px}
.header h1{font-size:16px;color:#4c1d95;font-weight:600}
.header a{color:#7a7a7a;text-decoration:none;font-size:13px}
.header a:hover{color:#4c1d95}
pre{white-space:pre-wrap;word-break:break-all;line-height:1.7;font-size:14px;tab-size:4}
</style></head><body>
<div class="header"><h1>${file.name}</h1><a href="/api/files/${file.id}/download" download>下载文件</a></div>
<pre><code>${escaped}</code></pre>
</body></html>`);
        });
    }
    } catch (err) {
        console.error('预览错误:', err);
        res.status(500).send('预览失败: ' + err.message);
    }
});

// 下载文件 -> GitHub 重定向 或 本地文件下载
app.get('/api/files/:id/download', (req, res) => {
    const data = initData();
    const fileId = parseInt(req.params.id);
    const file = data.files.find(f => f.id === fileId);
    
    if (!file) {
        return res.status(404).json({ error: '文件不存在' });
    }
    
    if (file.url && file.url.startsWith('/local-files/')) {
        // 本地文件
        const filePath = path.join(STORAGE_ROOT, 'files', decodeURIComponent(file.name));
        if (fs.existsSync(filePath)) {
            res.download(filePath, file.name);
        } else {
            res.status(404).json({ error: '本地文件不存在' });
        }
    } else if (file.url) {
        // GitHub 文件，重定向
        res.redirect(file.url);
    } else {
        res.status(404).json({ error: '文件链接不可用' });
    }
});

// 删除文件 -> 只删除本地记录（GitHub 文件保留，永久可用）
app.delete('/api/files/:id', (req, res) => {
    const data = initData();
    const fileId = parseInt(req.params.id);
    
    data.files = data.files.filter(f => f.id !== fileId);
    saveData(data);
    res.json({ message: '文件已删除' });
});

// 移动文件
app.patch('/api/files/:id', (req, res) => {
    const data = initData();
    const fileId = parseInt(req.params.id);
    const { parent_id, parent_type } = req.body;
    const file = data.files.find(f => f.id === fileId);
    if (!file) return res.status(404).json({ error: '文件不存在' });
    if (parent_id !== undefined) file.parent_id = parseInt(parent_id);
    if (parent_type !== undefined) file.parent_type = parent_type;
    saveData(data);
    res.json(file);
});

// 管理员登录验证（密码必须从环境变量读取，不要硬编码）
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

// 启动服务器
if (process.env.VERCEL !== '1') {
    app.listen(8080, () => {
        console.log('Server running on http://localhost:8080');
    });
}

module.exports = app;
