(() => {
  const reader = document.getElementById('knowledgeReader');
  const editor = document.getElementById('knowledgeEditor');
  if (!reader && !editor) return;
  const el = id => document.getElementById('knowledge' + id);
  const base = editor ? '/api/admin/support/knowledge' : '/api/support/knowledge';
  const status = el(editor ? 'AdminStatus' : 'Status');
  const list = el(editor ? 'AdminList' : 'List');
  const more = el(editor ? 'AdminMore' : 'More');
  const search = el(editor ? 'AdminSearch' : 'Search');
  let cursor = null, term = '', selected = null, busy = false;
  const run = async fn => {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (error) { status.textContent = error.message || 'Knowledge request failed.'; }
    finally { busy = false; }
  };
  const load = async append => {
    const params = new URLSearchParams({ limit: '20' });
    if (term) params.set('search', term);
    if (append && cursor) params.set('after', cursor);
    const result = (await request(base + '?' + params))?.data;
    if (!result || !Array.isArray(result.items)) throw new Error('Invalid article list.');
    if (!append) list.replaceChildren();
    cursor = result.next_cursor; more.hidden = !cursor;
    for (const item of result.items) {
      const card = document.createElement('article');
      card.className = 'payment-method-card';
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'btn btn-light';
      button.textContent = item.title + ' · ' + item.category + (editor ? ' · ' + item.status : '');
      button.addEventListener('click', () => void run(() => open(item.id)));
      const excerpt = document.createElement('p'); excerpt.textContent = item.excerpt;
      card.append(button, excerpt); list.append(card);
    }
    status.textContent = list.children.length ? 'Articles loaded.' : 'No matching articles.';
  };
  const open = async id => {
    const article = (await request(base + '/' + encodeURIComponent(id)))?.data;
    if (!article) throw new Error('Article unavailable.');
    selected = article;
    if (editor) {
      const form = el('EditForm');
      el('HistoryList').replaceChildren();
      el('History').disabled = false;
      for (const key of ['slug', 'title', 'category', 'body', 'status']) form.elements[key].value = article[key];
      form.elements.slug.readOnly = true; form.elements.status.disabled = false;
      form.hidden = false;
    } else {
      el('Title').textContent = article.title; el('Body').textContent = article.body;
      el('Detail').hidden = false;
    }
    status.textContent = editor ? 'Editing version ' + article.version + '.' : 'Article loaded.';
  };
  search.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      term = String(new FormData(search).get('search') || '').trim(); cursor = null;
      if (reader) { selected = null; el('Detail').hidden = true; }
      await load(false);
    });
  });
  more.addEventListener('click', () => void run(() => load(true)));
  if (reader) {
    for (const [name, helpful] of [['Helpful', true], ['Unhelpful', false]]) {
      el(name).addEventListener('click', () => void run(async () => {
        if (!selected) return;
        await request(base + '/' + encodeURIComponent(selected.id) + '/feedback', { method: 'POST', body: { helpful } });
        status.textContent = 'Feedback saved.';
      }));
    }
  } else {
    const form = el('EditForm');
    el('New').addEventListener('click', () => {
      selected = null; form.reset(); form.elements.slug.readOnly = false;
      el('HistoryList').replaceChildren(); el('History').disabled = true;
      form.elements.status.value = 'DRAFT'; form.elements.status.disabled = true; form.hidden = false;
      status.textContent = 'New articles are saved as drafts.';
    });
    el('Cancel').addEventListener('click', () => {
      selected = null; form.hidden = true; el('HistoryList').replaceChildren();
    });
    const history = async (before, append = false) => {
      if (!selected) return;
      const id = selected.id;
      const result = (await request(base + '/' + encodeURIComponent(id) + '/history' +
        (before ? '?before=' + before : '')))?.data;
      if (!result || !Array.isArray(result.items)) throw new Error('Invalid history response.');
      const target = el('HistoryList');
      if (!append) target.replaceChildren();
      else target.lastElementChild?.remove();
      for (const revision of result.items) {
        const line = document.createElement('p');
        line.textContent = 'Version ' + revision.version + ' · ' + revision.status + ' · ' +
          new Date(revision.created_at).toLocaleString() + ' ';
        const restore = document.createElement('button');
        restore.type = 'button'; restore.className = 'btn btn-light'; restore.textContent = 'Restore content';
        restore.addEventListener('click', () => {
          if (!window.confirm('Restore this content? Unsaved edits will be discarded. Published articles update immediately.')) return;
          void run(async () => {
            const restored = (await request(base + '/' + encodeURIComponent(id) + '/restore', { method: 'POST',
              body: { version: revision.version, expected_version: selected.version } }))?.data;
            if (!restored) throw new Error('Invalid restore response.');
            await open(id); await load(false); status.textContent = 'Content restored as version ' + restored.version + '.';
          });
        });
        line.append(restore); target.append(line);
      }
      if (result.next_before) {
        const moreHistory = document.createElement('button');
        moreHistory.type = 'button'; moreHistory.className = 'btn btn-light'; moreHistory.textContent = 'Older versions';
        moreHistory.addEventListener('click', () => void run(() => history(result.next_before, true)));
        target.append(moreHistory);
      }
    };
    el('History').addEventListener('click', () => void run(() => history(null)));
    form.addEventListener('submit', event => {
      event.preventDefault();
      void run(async () => {
        const fields = form.elements;
        const data = { title: fields.title.value.trim(), category: fields.category.value.trim(), body: fields.body.value.trim() };
        const result = selected
          ? await request(base + '/' + encodeURIComponent(selected.id), { method: 'PUT',
            body: { ...data, status: fields.status.value, version: selected.version } })
          : await request(base, { method: 'POST', body: { ...data, slug: fields.slug.value.trim() } });
        if (!result?.data) throw new Error('Invalid save response.');
        selected = result.data; fields.slug.readOnly = true; fields.status.disabled = false;
        el('History').disabled = false; el('HistoryList').replaceChildren();
        fields.status.value = selected.status;
        await load(false); status.textContent = 'Article saved. Version ' + selected.version + '.';
      });
    });
  }
  void run(() => load(false));
})();
