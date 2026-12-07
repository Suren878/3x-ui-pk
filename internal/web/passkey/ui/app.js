const base = document.querySelector('meta[name="base-path"]').content;
const csrf = document.querySelector('meta[name="csrf-token"]').content;
const mode = document.body.dataset.mode;
const ru = navigator.language.toLowerCase().startsWith('ru');
const strings = ru ? {
  back: '← Вернуться в панель', users: 'Пользователи', name: 'Отображаемое имя',
  generate: 'Создать ссылку', share: 'Ссылка-приглашение', copy: 'Копировать', copied: 'Скопировано',
  validity: 'Ссылка действует один час, воспользоваться ей можно один раз.', invite: 'Пригласить пользователя',
  enroll: 'Зарегистрируйте ключ доступа', create: 'Создать ключ доступа', login: 'Вход',
  signIn: 'Войти с ключом доступа', owner: 'Владелец', active: 'Активен',
  pending: 'Действует до', unavailable: 'Действие истекло или ссылка уже использована.',
  failed: 'Действие не выполнено. Попробуйте ещё раз.', missing: 'Откройте полную ссылку-приглашение.',
  unsupported: 'Для ключей доступа нужен современный браузер и соединение по HTTPS.',
} : {
  back: '← Back to panel', users: 'Users', name: 'Display name', generate: 'Create link',
  share: 'Invitation link', copy: 'Copy', copied: 'Copied',
  validity: 'The link is valid for one hour and can be used once.', invite: 'Invite user',
  enroll: 'Create a passkey', create: 'Create passkey', login: 'Sign in',
  signIn: 'Sign in with a passkey', owner: 'Owner', active: 'Active', pending: 'Expires at',
  unavailable: 'This request expired or the link has already been used.',
  failed: 'The request could not be completed. Try again.', missing: 'Open the full invitation link.',
  unsupported: 'Passkeys require a modern browser and an HTTPS connection.',
};

document.documentElement.lang = ru ? 'ru' : 'en';
for (const element of document.querySelectorAll('[data-text]')) {
  element.textContent = strings[element.dataset.text];
}
const status = document.getElementById('status');

async function request(path, body, ceremony) {
  const headers = { 'X-CSRF-Token': csrf };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (ceremony) headers['X-Passkey-Ceremony'] = ceremony;
  const response = await fetch(`${base}passkeys/${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(response.status === 410 ? strings.unavailable : strings.failed);
  return response.status === 204 ? undefined : response.json();
}

function enableSignIn() {
  const button = document.getElementById('continue');
  const enroll = mode === 'enroll';
  const token = enroll ? window.location.hash.slice(1) : '';
  if (token) history.replaceState(null, '', window.location.pathname);
  if (!window.isSecureContext || !window.PublicKeyCredential?.parseCreationOptionsFromJSON ||
      !window.PublicKeyCredential?.parseRequestOptionsFromJSON || !PublicKeyCredential.prototype.toJSON) {
    button.disabled = true;
    status.textContent = strings.unsupported;
    return;
  }
  if (enroll && !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    button.disabled = true;
    status.textContent = strings.missing;
    return;
  }
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = '';
    try {
      const ceremony = enroll ? 'register' : 'login';
      const { id, options } = await request(`${ceremony}/begin`, enroll ? { token } : {});
      const credential = enroll
        ? await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options.publicKey) })
        : await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey) });
      if (!credential) return;
      await request(`${ceremony}/finish`, credential.toJSON(), id);
      window.location.replace(`${base}panel/`);
    } catch (error) {
      status.textContent = error.message === strings.unavailable ? strings.unavailable : strings.failed;
    } finally {
      button.disabled = false;
    }
  });
}

function enableUsers() {
  const add = document.getElementById('add');
  const form = document.getElementById('invite');
  const name = document.getElementById('name');
  const result = document.getElementById('invite-result');
  const link = document.getElementById('link');
  const users = document.getElementById('users');
  const copy = document.getElementById('copy');
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
  add.setAttribute('aria-label', strings.invite);
  add.title = strings.invite;

  async function refresh() {
    const accounts = await request('accounts');
    users.replaceChildren(...accounts.map((account) => {
      const item = document.createElement('li');
      const name = document.createElement('strong');
      const state = document.createElement('span');
      name.textContent = account.name;
      state.textContent = account.expiresAt
        ? `${strings.pending} ${date.format(new Date(account.expiresAt))}`
        : strings[account.status];
      item.append(name, state);
      return item;
    }));
  }
  add.addEventListener('click', () => {
    form.hidden = !form.hidden;
    add.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) name.focus();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = form.querySelector('button');
    submit.disabled = true;
    status.textContent = '';
    try {
      const invitation = await request('invites', { name: name.value });
      link.value = invitation.url;
      result.hidden = false;
      form.reset();
      await refresh();
    } catch {
      status.textContent = strings.failed;
    } finally {
      submit.disabled = false;
    }
  });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link.value);
      status.textContent = strings.copied;
    } catch {
      link.select();
    }
  });
  void refresh().catch(() => { status.textContent = strings.failed; });
  window.setInterval(() => { void refresh().catch(() => {}); }, 15000);
}

if (mode === 'users') enableUsers();
else enableSignIn();
