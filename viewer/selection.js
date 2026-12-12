import {button, element, notice, citation} from './dom.js';
import {query} from './client.js';
import {createScrollReader} from './scroll-reader.js';

const domainKeyValue = (book, version) => book + '/' + version;

function integerInput(input, fallback) {
  const value = Number(input.value);
  return Number.isInteger(value) ? value : fallback;
}

export function selection(host, initial, actions) {
  let model = initial;
  const firstVolume = initial.volumes.find(volume => volume.id === 'letters') ?? initial.volumes[0];
  let current = {
    book: firstVolume?.id ?? 'letters',
    version: firstVolume?.versions[0]?.version ?? 1,
  };
  let activeKey = null;
  let openSerial = 0;
  const catalogCache = new Map();

  const volumeSelect = element('select', {'data-volume': true, 'aria-label': '选择卷'});
  const editionSelect = element('select', {'data-edition': true, 'aria-label': '选择版次'});
  const fromInput = element('input', {type: 'number', min: '1', value: '2',
    'data-range-from': true, 'aria-label': '起始页', inputmode: 'numeric'});
  const toInput = element('input', {type: 'number', min: '1', value: '5',
    'data-range-to': true, 'aria-label': '结束页', inputmode: 'numeric'});
  const applyButton = button('选定页段并快读', () => actions.guard(applyRange),
    {'data-apply-range': true});
  const statusLine = element('p', {class: 'sel-status', 'data-selection-status': true},
    '选择卷、版次与连续页段后打开快读；选择按卷与版次分别保存。');
  const readerHost = element('div', {'data-scroll-reader-host': true});
  const missingHost = element('div', {'data-missing': true, class: 'missing-panel'});
  const evidenceHost = element('div', {'data-evidence': true, class: 'evidence-panel'});
  const exportHost = element('div', {'data-export-box': true, class: 'export-box'});

  const reader = createScrollReader(readerHost, {
    signal: actions.signal,
    submit: actions.submit,
  });
  actions.signal.addEventListener('abort', () => reader.destroy(), {once: true});

  host.replaceChildren(
    element('h2', {}, '成套通信 · 选页快读'),
    element('p', {}, '新的研学活动使用页数较多的成套通信。选定一段连续页后跨屏滚动快读，'
      + '只登记已经核对的段落引文并导出选中证据；校外席遇到仅到馆页时会标明未收入。'),
    element('div', {class: 'sel-bar card'},
      element('div', {class: 'sel-field'}, element('label', {for: 'sel-volume'}, '卷'), volumeSelect),
      element('div', {class: 'sel-field'}, element('label', {for: 'sel-edition'}, '版次'), editionSelect),
      element('div', {class: 'sel-field sel-range'},
        element('label', {}, '连续页段'),
        element('div', {class: 'range-inputs'}, fromInput, element('span', {}, '–'), toInput)),
      element('div', {class: 'sel-apply'}, applyButton)),
    statusLine,
    element('div', {class: 'sel-reader-shell card'}, readerHost),
    missingHost,
    evidenceHost,
    exportHost,
  );
  volumeSelect.id = 'sel-volume';
  editionSelect.id = 'sel-edition';

  function volumeOf(book = current.book) {
    return model.volumes.find(volume => volume.id === book) ?? model.volumes[0];
  }

  function editionSize(book = current.book, version = current.version) {
    const volume = volumeOf(book);
    return volume.versions.find(item => item.version === version)?.size ?? volume.versions[0]?.size ?? 1;
  }

  function populateEditions() {
    const volume = volumeOf();
    editionSelect.replaceChildren(...volume.versions.map(item =>
      element('option', {value: String(item.version)}, '第' + item.version + '版 · ' + item.date + '（' + item.size + '页）')));
    editionSelect.value = String(current.version);
    const size = editionSize();
    fromInput.max = String(size);
    toInput.max = String(size);
  }

  function populateVolumes() {
    volumeSelect.replaceChildren(...model.volumes.map(volume => {
      const maxPages = Math.max(...volume.versions.map(item => item.size));
      return element('option', {value: volume.id},
        volume.name + '（' + volume.accession + '，最多 ' + maxPages + ' 页）');
    }));
    volumeSelect.value = current.book;
    populateEditions();
  }

  function currentDomain() {
    return model.domains[domainKeyValue(current.book, current.version)] ?? null;
  }

  function exportHref(domain) {
    const params = new URLSearchParams();
    params.set('book', domain.book);
    params.set('version', String(domain.version));
    params.set('from', String(domain.range.from));
    params.set('to', String(domain.range.to));
    const keys = Object.values(domain.quotes)
      .filter(note => note.book === domain.book && note.version === domain.version
        && note.page >= domain.range.from && note.page <= domain.range.to)
      .map(note => note.citation)
      .sort();
    params.set('citations', keys.join(','));
    params.set('revision', String(model.revision));
    return '/api/selection/export.txt?' + params.toString();
  }

  function renderPanels() {
    const domain = activeKey === domainKeyValue(current.book, current.version) ? currentDomain() : null;
    const catalog = catalogCache.get(domain ? domainKeyValue(domain.book, domain.version) : null);

    // 缺页说明：页段内当前席位无权阅读的页。
    missingHost.replaceChildren();
    if (domain?.range && catalog) {
      const missing = catalog.leaves
        .filter(leaf => leaf.number >= domain.range.from && leaf.number <= domain.range.to && !leaf.available);
      const heading = element('h3', {}, '缺页说明 · 页段 ' + domain.range.from + '–' + domain.range.to);
      if (!missing.length) {
        missingHost.append(heading,
          element('p', {'data-missing-all': true}, '本段各页在当前阅览席均可查阅；导出不会遗漏未授权证据。'));
      } else {
        const list = element('ul', {class: 'missing-list'}, ...missing.map(leaf =>
          element('li', {'data-missing-page': String(leaf.number)},
            '第 ' + leaf.number + ' 页《' + leaf.title + '》仅到馆演示席可查，未收入下载证据。')));
        missingHost.append(heading, list);
      }
    }

    // 已登记引文：当前页段内的是导出范围，段外引文保留但不进本次导出。
    evidenceHost.replaceChildren();
    exportHost.replaceChildren();
    if (!domain?.range) {
      evidenceHost.append(element('h3', {}, '选中引文'),
        element('p', {}, '尚未选定页段。选定后可在页卡上登记已核对的段落引文。'));
      return;
    }
    const allNotes = Object.values(domain.quotes).sort((a, b) =>
      a.page - b.page || a.paragraph - b.paragraph);
    const inRange = allNotes.filter(note =>
      note.page >= domain.range.from && note.page <= domain.range.to);
    const outside = allNotes.filter(note => !inRange.includes(note));
    evidenceHost.append(element('h3', {'data-evidence-title': true},
      '选中引文（当前页段 ' + inRange.length + ' 条）'));
    if (!allNotes.length) {
      evidenceHost.append(element('p', {}, '还没有登记引文。先在页卡上「登记本页已读」，再「登记引文 / 写笔记」。'));
    } else {
      evidenceHost.append(renderEvidenceList(inRange, true));
      if (outside.length) {
        evidenceHost.append(element('h4', {class: 'outside-title'},
          '段外保留（' + outside.length + ' 条，不在本次导出内）'),
          renderEvidenceList(outside, false));
      }
    }

    const href = exportHref(domain);
    exportHost.append(
      element('p', {class: 'export-hint'},
        '下载链接固定点击时的卷、版次、页段、引文清单与工作版次；点击后再改选，已发出的下载仍对应这次选择。'),
      element('a', {class: 'download', href, 'data-export-selection': true},
        '下载选中证据（TXT · ' + inRange.length + ' 条引文）'));
  }

  function renderEvidenceList(notes, editable) {
    return element('ul', {class: 'notes selection-notes'}, ...notes.map(note =>
      element('li', {'data-evidence-citation': note.citation},
        element('p', {class: 'citation'}, citation(note)),
        element('blockquote', {}, note.quote),
        note.explanation ? element('p', {}, '笔记 · ' + note.explanation) : null,
        editable ? element('div', {class: 'actions'},
          button('在页卡中编辑', () => actions.guard(() => reader.editQuote(note.citation)),
            {class: 'secondary', 'data-edit-evidence': note.citation}),
          button('移除', () => actions.submit('select_remove', {citation: note.citation}),
            {class: 'secondary', 'data-remove-evidence': note.citation})) : null)));
  }

  async function openDomain(key, draftRange = null) {
    const serial = ++openSerial;
    const [book, versionText] = key.split('/');
    const version = Number(versionText);
    current = {book, version};
    volumeSelect.value = book;
    populateEditions();
    let catalog = catalogCache.get(key);
    if (!catalog) {
      try {
        catalog = await query('catalog/' + book + '/' + version, {signal: actions.signal});
      } catch (error) {
        if (actions.signal.aborted || error?.name === 'AbortError') return;
        const announcement = document.getElementById('announcement');
        if (announcement) notice(announcement, error.message || '卷目录读取失败', true);
        return;
      }
      catalogCache.set(key, catalog);
    }
    if (serial !== openSerial || actions.signal.aborted) return;
    const domain = model.domains[key];
    const range = draftRange ?? domain?.range ?? null;
    activeKey = key;
    if (!range) {
      readerHost.replaceChildren();
      reader.destroy();
      statusLine.textContent = '第 ' + version + ' 版还没有选定页段，请设置起止页后打开快读。';
      renderPanels();
      return;
    }
    fromInput.value = String(range.from);
    toInput.value = String(range.to);
    statusLine.textContent = '正在快读 ' + catalog.name + ' · 第' + version + '版 · 第'
      + range.from + '–' + range.to + ' 页；影印随滚动按需加载。';
    reader.render({book, version, range}, catalog, model);
    renderPanels();
  }

  async function applyRange() {
    const size = editionSize();
    const from = integerInput(fromInput, -1);
    const to = integerInput(toInput, -1);
    if (!Number.isInteger(from) || !Number.isInteger(to)
      || from < 1 || to > size || from > to) {
      const announcement = document.getElementById('announcement');
      if (announcement) announcement.textContent = '请输入有效连续页段：起始与结束为 1–' + size + ' 的整数，且起始不晚于结束。';
      announcement?.setAttribute('data-kind', 'error');
      return;
    }
    const ok = await actions.submit('select_range', {
      book: current.book, version: current.version, from, to,
    });
    if (ok) await openDomain(domainKeyValue(current.book, current.version), {from, to});
  }

  volumeSelect.addEventListener('change', () => {
    current.book = volumeSelect.value;
    populateEditions();
    restorePickerDomain();
  });
  editionSelect.addEventListener('change', () => {
    current.version = Number(editionSelect.value);
    populateEditions();
    restorePickerDomain();
  });

  function restorePickerDomain() {
    const key = domainKeyValue(current.book, current.version);
    const domain = model.domains[key];
    if (domain?.range) {
      fromInput.value = String(domain.range.from);
      toInput.value = String(domain.range.to);
      openDomain(key);
    } else {
      activeKey = key;
      readerHost.replaceChildren();
      reader.destroy();
      statusLine.textContent = '该卷版尚未保存页段；设置起止页后点击「选定页段并快读」。';
      renderPanels();
    }
  }

  populateVolumes();
  const remembered = currentDomain();
  if (remembered?.range) {
    fromInput.value = String(remembered.range.from);
    toInput.value = String(remembered.range.to);
    openDomain(domainKeyValue(current.book, current.version));
  } else {
    renderPanels();
  }

  return revised => {
    model = revised;
    reader.sync(model);
    renderPanels();
  };
}
