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
