// Genera FutQuiz.html: un solo archivo con el CSS y el JS adentro.
// Uso: node build-single.js
const fs = require('fs');
const read = (f) => fs.readFileSync(__dirname + '/public/' + f, 'utf8');
let html = read('index.html');
html = html.replace('<link rel="stylesheet" href="style.css" />', () => `<style>\n${read('style.css')}\n</style>`);
html = html.replace('<script src="quizzes.js"></script>', () => `<script>\n${read('quizzes.js')}\n</script>`);
html = html.replace('<script src="app.js"></script>', () => `<script>\n${read('app.js').replace(/<\/script/gi, '<\\/script')}\n</script>`);
fs.writeFileSync(__dirname + '/FutQuiz.html', html);
console.log('Listo: FutQuiz.html');
