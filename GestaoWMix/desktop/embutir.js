// Usado só na hora de gerar o .exe: coloca o código (biblioteca do Supabase, versao.js, config.js e app.js)
// dentro do próprio index.html, para o programa não depender de carregar arquivos separados.
const fs = require('fs'), path = require('path');
const w = path.join(__dirname, 'www');
let h = fs.readFileSync(path.join(w, 'index.html'), 'utf8');
const inl = f => { const p = path.join(w, f); if (!fs.existsSync(p)) return ''; return '<script>\n' + fs.readFileSync(p, 'utf8').replace(/<\/script/gi, '<\\/script') + '\n</script>'; };
const troca = (tag, novo) => { if (!h.includes(tag)) throw new Error('Não achei ' + tag + ' no index.html'); h = h.replace(tag, () => novo); };
const logo = 'data:image/png;base64,' + fs.readFileSync(path.join(w, 'icons', 'icon-192.png')).toString('base64');
troca('<script src="versao.js"></script>', '<script>window.WMIX_LOGO = "' + logo + '";</script>\n' + inl('vendor/supabase.js') + '\n' + inl('versao.js'));
h = h.split('src="icons/icon-192.png"').join('src="' + logo + '"').split('href="icons/icon-192.png"').join('href="' + logo + '"');
troca('<script src="config.js"></script>', inl('config.js'));
troca('<script src="app.js"></script>', inl('app.js'));
fs.writeFileSync(path.join(w, 'index.html'), h);
console.log('index.html com o código embutido: ' + Math.round(h.length / 1024) + ' KB');
