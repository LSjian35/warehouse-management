// 本地冒烟测试服务器：只用于验证前端 JS 改动没有把它跑崩。
// - 静态服务 public/
// - /api/* 用假响应顶替（本机 Node 出网被阻断，真后端只能在 Netlify 上跑）
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, 'public');
const PORT = process.env.PORT || 8787;
const PASSWORD = process.env.ADMIN_PASSWORD || 'test1234';

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml'
};

// 假数据库，让前端在没有真后端的情况下也能渲染出内容
const FAKE_DB = {
    projects: [{ id: 1, name: 'C++ 学习', created_at: '2026-12-03T00:00:00.000Z' }],
    folders: [
        { id: 1, name: '基础', project_id: 1, parent_folder_id: null, created_at: '2026-12-03T00:00:00.000Z' },
        { id: 2, name: '进阶', project_id: 1, parent_folder_id: 1, created_at: '2026-12-03T00:00:00.000Z' }
    ],
    files: [
        { id: 1, name: 'STL.html', original_name: 'STL.html', size: 912142, type: 'text/html', parent_id: 1, parent_type: 'folder', url: 'https://raw.githubusercontent.com/LSjian35/warehouse-management/main/files/STL.html', created_at: '2026-12-03T00:00:00.000Z' },
        { id: 2, name: 'notes.md', original_name: 'notes.md', size: 2048, type: 'text/markdown', parent_id: 1, parent_type: 'project', url: 'https://raw.githubusercontent.com/LSjian35/warehouse-management/main/files/notes.md', created_at: '2026-12-03T00:00:00.000Z' }
    ],
    nextId: { project: 2, folder: 3, file: 3 }
};

function json(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
}

const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let p = url.pathname;

    if (p.startsWith('/api/')) {
        const sub = p.slice(5);
        if (sub === 'health') return json(res, 200, { ok: true, tokenConfigured: true, passwordConfigured: true, owner: 'LSjian35', repo: 'warehouse-management', branch: 'main', warnings: [] });
        if (sub === 'db') return json(res, 200, FAKE_DB);
        const patchMatch = sub.match(/^(files|folders)\/(\d+)$/);
        if (patchMatch && req.method === 'PATCH') {
            let raw = '';
            req.on('data', c => raw += c);
            req.on('end', () => {
                let body = {};
                try { body = JSON.parse(raw || '{}'); } catch (e) {}
                const arr = patchMatch[1] === 'files' ? FAKE_DB.files : FAKE_DB.folders;
                const rec = arr.find(x => x.id === parseInt(patchMatch[2]));
                if (!rec) return json(res, 404, { error: '不存在' });
                if (body.name) rec.name = body.name;
                if (body.parent_id !== undefined && patchMatch[1] === 'files') {
                    rec.parent_id = parseInt(body.parent_id);
                    if (body.parent_type) rec.parent_type = body.parent_type;
                }
                if (body.parent_folder_id !== undefined && patchMatch[1] === 'folders') {
                    rec.parent_folder_id = body.parent_folder_id ? parseInt(body.parent_folder_id) : null;
                    if (body.project_id) rec.project_id = parseInt(body.project_id);
                }
                return json(res, 200, rec);
            });
            return;
        }
        const copyMatch = sub.match(/^(files|folders)\/(\d+)\/copy$/);        if (copyMatch) {
            let raw = '';
            req.on('data', c => raw += c);
            req.on('end', () => {
                let body = {};
                try { body = JSON.parse(raw || '{}'); } catch (e) {}
                const kind = copyMatch[1];
                const id = parseInt(copyMatch[2]);
                if (kind === 'files') {
                    const src = FAKE_DB.files.find(f => f.id === id);
                    if (!src) return json(res, 404, { error: '文件不存在' });
                    const dot = src.name.lastIndexOf('.');
                    const name = dot > 0 ? src.name.slice(0, dot) + ' - 副本' + src.name.slice(dot) : src.name + ' - 副本';
                    const rec = Object.assign({}, src, {
                        id: FAKE_DB.nextId.file++, name, original_name: name,
                        parent_id: body.parent_id !== undefined ? parseInt(body.parent_id) : src.parent_id,
                        parent_type: body.parent_type || src.parent_type
                    });
                    FAKE_DB.files.push(rec);
                    return json(res, 200, rec);
                }
                const src = FAKE_DB.folders.find(f => f.id === id);
                if (!src) return json(res, 404, { error: '文件夹不存在' });
                const rec = Object.assign({}, src, {
                    id: FAKE_DB.nextId.folder++,
                    name: src.name + ' - 副本',
                    parent_folder_id: body.parent_folder_id !== undefined ? (body.parent_folder_id ? parseInt(body.parent_folder_id) : null) : src.parent_folder_id
                });
                FAKE_DB.folders.push(rec);
                return json(res, 200, { folder: rec, folders: 1 });
            });
            return;
        }
        if (sub === 'login') {
            let raw = '';
            req.on('data', c => raw += c);
            req.on('end', () => {
                let body = {};
                try { body = JSON.parse(raw || '{}'); } catch (e) {}
                if (body.password === PASSWORD) return json(res, 200, { token: 'fake.token', expiresIn: 43200 });
                json(res, 401, { error: '密码错误' });
            });
            return;
        }
        return json(res, 501, { error: '本地冒烟服务器未实现: ' + sub });
    }

    if (p === '/') p = '/index.html';
    const file = path.join(ROOT, p.replace(/^\/+/, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
});

server.listen(PORT, () => console.log('smoke server on http://localhost:' + PORT + '  password=' + PASSWORD));
