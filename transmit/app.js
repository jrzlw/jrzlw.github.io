(function () {
  'use strict';
  const el = id => document.getElementById(id);
  const status = el('transmitStatus');
  const actionStatus = el('transmitActionStatus');
  const configStatus = el('transmitConfigStatus');
  const dialog = el('transmitConfigDialog');
  const endpointInput = el('transmitEndpoint');
  const tokenInput = el('transmitToken');
  const nicknameInput = el('transmitNickname');
  const timeline = el('transmitTimeline');
  const messages = el('transmitMessages');
  const moreButton = el('transmitMore');
  const textInput = el('transmitText');
  const sendButton = el('transmitSend');
  const attachButton = el('transmitAttach');
  const filesInput = el('transmitFiles');
  const chat = el('transmitChat');
  const dropHint = el('transmitDropHint');
  const configKey = 'transmit.config.v1';
  const clientKey = 'transmit.clientId.v1';
  let endpoint = '';
  let token = '';
  let nickname = '';
  let clientId = '';
  let maxUploadBytes = Infinity;
  let connected = false;
  let events = [];
  let hasMore = false;
  let busy = false;
  let polling = false;
  let dragDepth = 0;

  function setStatus(node, message, error) {
    node.textContent = message;
    node.classList.toggle('error', !!error);
  }

  function parseEndpoint(value) {
    let url;
    try { url = new URL(value.trim()); } catch { throw new Error('请输入有效的服务地址。'); }
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw new Error('服务地址只填写协议、域名和端口，不含路径或参数。');
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      throw new Error('远程服务必须使用 HTTPS；HTTP 仅限本机地址。');
    }
    return url.origin;
  }

  async function api(path, options = {}) {
    const headers = new Headers(options.headers || {});
    headers.set('Authorization', 'Bearer ' + token);
    let response;
    try {
      response = await fetch(endpoint + path, { ...options, headers, cache: 'no-store' });
    } catch {
      throw new Error('无法连接服务。请检查服务是否启动、地址、HTTPS 和浏览器的本地网络权限。');
    }
    if (!response.ok) {
      const errors = {
        unauthorized: '访问令牌不正确。',
        origin_not_allowed: '服务未允许当前博客域名，请检查 allowedOrigins。',
        file_too_large: '文件超过服务设置的大小限制。',
        file_missing: '文件在服务机器上已丢失。',
        invalid_filename: '文件名不符合要求。',
        invalid_message: '消息不能为空，且最多 4000 字。'
      };
      const body = await response.json().catch(() => ({}));
      throw new Error(errors[body.error] || `请求失败（HTTP ${response.status}）。`);
    }
    return response;
  }

  function setConnected(value) {
    connected = value;
    textInput.disabled = sendButton.disabled = attachButton.disabled = !value;
  }

  function openConfig() {
    endpointInput.value = endpoint;
    tokenInput.value = token;
    nicknameInput.value = nickname;
    setStatus(configStatus, '');
    if (!dialog.open) dialog.showModal();
    endpointInput.focus();
  }

  function fileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KiB', 'MiB', 'GiB'];
    let amount = bytes;
    let index = -1;
    do { amount /= 1024; index++; } while (amount >= 1024 && index < units.length - 1);
    return `${amount.toFixed(amount < 10 ? 1 : 0)} ${units[index]}`;
  }

  function eventOrder(a, b) {
    return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  }

  function mergeEvents(incoming, replace = false) {
    const map = new Map((replace ? [] : events).map(item => [item.id, item]));
    incoming.forEach(item => map.set(item.id, item));
    events = [...map.values()].sort(eventOrder);
  }

  function renderEvents(mode = 'latest') {
    const nearBottom = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 90;
    const oldHeight = timeline.scrollHeight;
    const oldTop = timeline.scrollTop;
    messages.replaceChildren();
    if (!events.length) {
      const empty = document.createElement('p');
      empty.className = 'transmit-empty';
      empty.textContent = '还没有消息。可以发送文本或文件。';
      messages.appendChild(empty);
    }
    events.forEach(item => {
      const wrapper = document.createElement('div');
      wrapper.className = 'transmit-message' + (item.clientId && item.clientId === clientId ? ' mine' : '');
      const meta = document.createElement('div');
      meta.className = 'transmit-meta';
      const time = new Date(item.createdAt).toLocaleString();
      meta.textContent = `${item.sender || '历史文件'} · ${time}`;
      const bubble = document.createElement('div');
      bubble.className = 'transmit-bubble';
      if (item.type === 'file') {
        const name = document.createElement('span');
        name.className = 'transmit-file-name';
        name.textContent = `📎 ${item.name}`;
        const size = document.createElement('span');
        size.className = 'transmit-file-size';
        size.textContent = fileSize(item.size);
        const download = document.createElement('button');
        download.type = 'button';
        download.className = 'transmit-download';
        download.textContent = '下载文件';
        download.addEventListener('click', () => downloadFile(item, download));
        bubble.append(name, size, download);
      } else {
        bubble.textContent = item.text;
      }
      wrapper.append(meta, bubble);
      messages.appendChild(wrapper);
    });
    moreButton.hidden = !hasMore;
    if (mode === 'older') timeline.scrollTop = oldTop + timeline.scrollHeight - oldHeight;
    else if (mode === 'initial' || nearBottom) timeline.scrollTop = timeline.scrollHeight;
  }

  async function fetchEvents(mode = 'latest') {
    const isOlder = mode === 'older';
    if (isOlder && (!events.length || !hasMore)) return;
    let path = '/api/v1/events?limit=50';
    if (isOlder) {
      const first = events[0];
      path += `&before=${encodeURIComponent(first.createdAt)}&beforeId=${encodeURIComponent(first.id)}`;
    }
    const data = await api(path).then(response => response.json());
    if (!Array.isArray(data.events) || typeof data.hasMore !== 'boolean') throw new Error('服务返回的聊天记录格式不兼容。');
    const previousCount = events.length;
    mergeEvents(data.events, mode === 'initial');
    if (mode === 'initial' || isOlder) hasMore = data.hasMore;
    if (events.length !== previousCount || mode !== 'latest') renderEvents(mode);
  }

  async function connect() {
    setConnected(false);
    setStatus(status, '正在连接…');
    try {
      const health = await api('/api/v1/health').then(response => response.json());
      if (health.service !== 'transmit' || health.apiVersion !== 1 || !health.features?.includes('messages')) {
        throw new Error('服务程序需要更新并重启，当前版本没有聊天接口。');
      }
      maxUploadBytes = health.maxUploadBytes;
      await fetchEvents('initial');
      setConnected(true);
      setStatus(status, '已连接 · 消息会自动更新');
    } catch (error) {
      setStatus(status, error.message, true);
    }
  }

  async function sendText() {
    const text = textInput.value.trim();
    if (!connected || busy || !text) return;
    busy = true;
    sendButton.disabled = true;
    setStatus(actionStatus, '正在发送…');
    try {
      await api('/api/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sender-Name': encodeURIComponent(nickname), 'X-Client-Id': clientId },
        body: JSON.stringify({ text })
      });
      textInput.value = '';
      await fetchEvents();
      setStatus(actionStatus, '');
      textInput.focus();
    } catch (error) { setStatus(actionStatus, error.message, true); }
    finally { busy = false; sendButton.disabled = !connected; }
  }

  async function sendFiles(files) {
    if (!connected || busy || !files.length) return;
    const tooLarge = files.find(file => file.size > maxUploadBytes);
    if (tooLarge) return setStatus(actionStatus, `${tooLarge.name} 超过单文件大小限制（${fileSize(maxUploadBytes)}）。`, true);
    busy = true;
    attachButton.disabled = true;
    try {
      for (let i = 0; i < files.length; i++) {
        setStatus(actionStatus, `正在发送文件 ${i + 1}/${files.length}：${files[i].name}`);
        await api('/api/v1/files', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(files[i].name), 'X-Sender-Name': encodeURIComponent(nickname), 'X-Client-Id': clientId },
          body: files[i]
        });
      }
      await fetchEvents();
      setStatus(actionStatus, `已发送 ${files.length} 个文件。`);
    } catch (error) { setStatus(actionStatus, error.message, true); }
    finally { busy = false; attachButton.disabled = !connected; }
  }

  async function downloadFile(item, button) {
    button.disabled = true;
    try {
      const response = await api(`/api/v1/files/${encodeURIComponent(item.id)}/download`);
      const blob = await response.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = item.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch (error) { setStatus(actionStatus, error.message, true); }
    finally { button.disabled = false; }
  }

  el('transmitOpenConfig').addEventListener('click', openConfig);
  el('transmitCloseConfig').addEventListener('click', () => dialog.close());
  el('transmitClearConfig').addEventListener('click', () => {
    try { localStorage.removeItem(configKey); localStorage.removeItem('transmit.endpoint'); } catch {}
    endpoint = token = '';
    endpointInput.value = tokenInput.value = '';
    events = [];
    hasMore = false;
    setConnected(false);
    renderEvents('initial');
    setStatus(status, '配置已清除。');
    setStatus(configStatus, '配置已清除。');
  });
  el('transmitSaveConfig').addEventListener('click', () => {
    try {
      const nextEndpoint = parseEndpoint(endpointInput.value);
      const nextToken = tokenInput.value.trim();
      const nextNickname = nicknameInput.value.trim().slice(0, 40) || `设备-${clientId.slice(0, 6)}`;
      if (!nextToken) throw new Error('请输入访问令牌。');
      localStorage.setItem(configKey, JSON.stringify({ endpoint: nextEndpoint, token: nextToken, nickname: nextNickname }));
      localStorage.removeItem('transmit.endpoint');
      endpoint = nextEndpoint;
      token = nextToken;
      nickname = nextNickname;
      dialog.close();
      connect();
    } catch (error) { setStatus(configStatus, error.message || '无法保存配置，请检查浏览器存储权限。', true); }
  });
  sendButton.addEventListener('click', sendText);
  textInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendText();
    }
  });
  attachButton.addEventListener('click', () => filesInput.click());
  filesInput.addEventListener('change', () => {
    const selected = [...filesInput.files];
    filesInput.value = '';
    sendFiles(selected);
  });
  moreButton.addEventListener('click', async () => {
    moreButton.disabled = true;
    try { await fetchEvents('older'); }
    catch (error) { setStatus(actionStatus, error.message, true); }
    finally { moreButton.disabled = false; }
  });
  chat.addEventListener('dragenter', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragDepth++;
    dropHint.hidden = false;
  });
  chat.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  chat.addEventListener('dragleave', event => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropHint.hidden = true;
  });
  chat.addEventListener('drop', event => {
    event.preventDefault();
    dragDepth = 0;
    dropHint.hidden = true;
    if (!connected) return setStatus(actionStatus, '请先连接服务。', true);
    sendFiles([...event.dataTransfer.files]);
  });
  setInterval(async () => {
    if (!connected || document.hidden || polling) return;
    polling = true;
    try { await fetchEvents(); }
    catch (error) { setStatus(status, error.message, true); }
    finally { polling = false; }
  }, 5000);

  try {
    clientId = localStorage.getItem(clientKey) || crypto.randomUUID();
    localStorage.setItem(clientKey, clientId);
    const saved = JSON.parse(localStorage.getItem(configKey) || 'null');
    if (saved?.endpoint && saved?.token) {
      endpoint = parseEndpoint(saved.endpoint);
      token = saved.token;
      nickname = saved.nickname || `设备-${clientId.slice(0, 6)}`;
    } else {
      endpoint = localStorage.getItem('transmit.endpoint') || '';
      nickname = `设备-${clientId.slice(0, 6)}`;
    }
  } catch {
    clientId ||= String(Date.now());
    nickname ||= `设备-${clientId.slice(0, 6)}`;
  }
  if (endpoint && token) connect();
  else { setStatus(status, '请配置文件服务。'); openConfig(); }
})();
