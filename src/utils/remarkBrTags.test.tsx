import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkBrTags } from './remarkBrTags';

const render = (md: string) =>
  renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm, remarkBrTags]}>{md}</ReactMarkdown>).replace(/\n/g, '');

describe('remarkBrTags', () => {
  it('breaks the line on <br> in a table cell', () => {
    const html = render('| A | B |\n|---|---|\n| un<br>deux<BR/>trois | **gras** |');
    expect(html).toContain('<td>un<br/>deux<br/>trois</td>');
    expect(html).toContain('<td><strong>gras</strong></td>');
  });

  it('leaves any other HTML out of the page', () => {
    expect(render('a <b>b</b> <img src=x onerror=alert(1)>')).not.toMatch(/<b>|<img/);
  });
});
