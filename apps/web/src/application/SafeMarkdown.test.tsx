import 'fake-indexeddb/auto';
import {it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {SafeMarkdown} from './SafeMarkdown';
import {create,save,list} from '../storage';
const render=(source:string)=>renderToStaticMarkup(<SafeMarkdown source={source}/>);
it('renders inline and display notation with accessible MathML',()=>{
 for(const source of ['$x^2 + \\alpha_1$','$$\n\\sum_{k=1}^n \\frac{k}{2}\n$$','$$\n\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\n$$','$\\int_0^1 x dx + \\lim_{n\\to\\infty} a_n$'])expect(render(source)).toContain('<math');
 expect(render('$$\nx\n$$')).toContain('katex-display');
});
it('renders single-line and multi-line double-dollar equations in display mode while keeping inline math inline',()=>{
 for(const expr of [
  '$$\\int_0^1 x^2\\,dx$$',
  '$$\\int_{-\\infty}^{+\\infty} e^{-x^2}\\,dx$$',
  '$$\\sum_{n=1}^{\\infty} \\frac{1}{n^2}$$',
  '$$\\frac{a+b}{c+d}$$',
  '$$\n\\int_0^1 x^2\\,dx\n$$',
 ]) {
  const html=render(expr);
  expect(html).toContain('katex-display');
  expect(html).toContain('<math');
 }
 expect(render('$$\\int_0^1 x^2\\,dx$$')).toContain('large-op');
 const inline=render('An inline integral $\\int_0^1 x^2\\,dx$ inside prose.');
 expect(inline).toContain('<math');
 expect(inline).not.toContain('katex-display');
 expect(inline).toContain('small-op');
});
it('preserves mixed Markdown, escaped currency and literal code including math fences',()=>{
 expect(render('# Title\n\n**bold** and $x$')).toContain('<strong>bold</strong>');
 expect(render('Cost \\$5 and \\$10; $5.')).not.toContain('class="katex"');
 for(const lang of ['','latex','math']) {const html=render('```'+lang+'\n$x$\n```');expect(html).toContain('<pre>');expect(html).not.toContain('class="katex"');}
 expect(render('`$x$`')).toContain('<code>$x$</code>');
});
it('keeps errors readable and unrelated formulas renderable',()=>{
 for(const bad of ['\\frac{','\\unknowncommand','\\def\\a{\\a}\\a']) {const html=render('$'+bad+'$\n\nGood $y$');expect(html).toContain('Good');expect(html).toContain('<math');}
 expect(render('Incomplete $x')).toContain('$x');
});
it('blocks HTML, unsafe links and remote resources',()=>{
 const html=render('<script>alert(1)</script>\n\n[bad](javascript:alert%281%29) [good](https://example.com) ![alt](https://example.com/a.png)\n\n$\\includegraphics{https://example.com/a.png}$ $\\href{javascript:alert(1)}{x}$ $\\htmlClass{evil}{x}$');
 expect(html).not.toMatch(/<script|<img|href="javascript:|class="evil"/);expect(html).toContain('href="https://example.com"');
});
it('does not share macro definitions between renders',()=>{render('$\\gdef\\owned{123}$');expect(render('$\\owned$')).toContain('\\owned');});
it('stores original source unchanged',async()=>{const source='Inline $x$\n\n$$\n\\frac{1}{2}\n$$';let note=create();note.cells=[{id:crypto.randomUUID(),type:'markdown',source,order:0}];note=await save(note);render(source);expect((await list()).notebooks.find(n=>n.id===note.id)?.cells[0].source).toBe(source);});
