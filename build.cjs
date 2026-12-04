const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
let html = fs.readFileSync(path.join(root, 'template.html'), 'utf8');
html = html.replace(/\/\* INLINE:([\w.-]+) \*\//g, (_, name) => fs.readFileSync(path.join(root, name), 'utf8').replace(/<\/script/gi, '<\\/script'));
fs.writeFileSync(path.join(root, 'index.html'), html);
fs.mkdirSync(path.join(root, 'dist'), {recursive: true});
fs.writeFileSync(path.join(root, 'dist/index.html'), html);
console.log('Built index.html and dist/index.html');
