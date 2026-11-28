// src/index.html に src/app.js を埋め込み、public/ と一緒に dist/ へ出力する
import fs from 'fs';
const html = fs.readFileSync('src/index.html', 'utf8').replace('/*APP*/', () => fs.readFileSync('src/app.js', 'utf8'));
fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync('dist');
fs.writeFileSync('dist/index.html', html);
for (const f of fs.readdirSync('public')) fs.copyFileSync('public/' + f, 'dist/' + f);
console.log('dist/index.html', (html.length / 1024).toFixed(0) + 'KB');
