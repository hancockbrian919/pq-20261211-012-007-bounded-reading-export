import {button, element} from './dom.js';

// 选页证据的引文登记：段落来自已核对的版页原文，笔记可选。
export function quoteEditor(host, page, previous, save, cancel) {
  const paragraph = element('select', {name: 'paragraph', 'data-quote-paragraph': true,
    disabled: Boolean(previous)},
    ...page.paragraphs.map((_, i) => element('option', {value: i + 1}, '第 ' + (i + 1) + ' 段')));
  paragraph.value = String(previous?.paragraph ?? 1);
  const quote = element('blockquote', {'data-quote-preview': true},
    page.paragraphs[Number(paragraph.value) - 1] ?? previous?.quote ?? '');
  paragraph.addEventListener('change', () => {
    quote.textContent = page.paragraphs[Number(paragraph.value) - 1] ?? '';
  });
  const explanation = element('textarea', {name: 'explanation', maxlength: 180, rows: 3,
    placeholder: '可写核对笔记（选填，最多 180 字）', 'data-quote-note': true});
  explanation.value = previous?.explanation ?? '';
  const form = element('form', {class: 'editor quote-editor'},
    element('h3', {}, previous ? '编辑选中引文' : '登记选中引文'),
    element('label', {}, '原文段落', paragraph),
    quote,
    element('label', {}, '研学笔记（选填）', explanation),
    element('div', {class: 'actions'},
      element('button', {type: 'submit', 'data-save-quote': true}, '保存选中引文'),
      button('关闭', cancel, {class: 'secondary', 'data-cancel-quote': true})));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[data-save-quote]');
    submit.disabled = true;
    try {
      await save({
        book: page.book, version: page.version, page: page.page,
        paragraph: Number(paragraph.value), explanation: explanation.value,
      });
    } finally {
      submit.disabled = false;
    }
  });
  host.replaceChildren(form);
  explanation.focus();
}
