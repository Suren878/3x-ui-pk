// Theme first, while the document is still parsing, so the page never flashes the wrong
// scheme. It shares the panel's storage keys (frontend/src/hooks/useTheme.tsx).
const root = document.documentElement;
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function readTheme() {
  try {
    const stored = localStorage.getItem('theme-mode');
    const mode = ['light', 'dark', 'system'].includes(stored)
      ? stored
      : localStorage.getItem('dark-mode') === 'false' ? 'light' : 'dark';
    return { mode, ultra: localStorage.getItem('isUltraDarkThemeEnabled') === 'true' };
  } catch {
    return { mode: 'dark', ultra: false };
  }
}

let theme = readTheme();

function applyTheme() {
  const dark = theme.mode === 'system' ? darkQuery.matches : theme.mode === 'dark';
  root.classList.toggle('dark', dark);
  root.classList.toggle('ultra', dark && theme.ultra);
}

applyTheme();
darkQuery.addEventListener('change', applyTheme);

function cookie(name) {
  const entry = document.cookie.split('; ').find((part) => part.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : '';
}

const ru = (cookie('lang') || navigator.language || '').toLowerCase().startsWith('ru');
const strings = ru ? {
  login: 'Вход', loginHint: 'Используйте ключ доступа, сохранённый на этом устройстве или телефоне.',
  signIn: 'Войти с ключом доступа', enroll: 'Создайте ключ доступа',
  enrollHint: 'Вас пригласили в панель. Сохраните ключ доступа, чтобы входить без пароля.',
  create: 'Создать ключ доступа', theme: 'Тема',
  light: 'светлая', dark: 'тёмная', ultra: 'очень тёмная', system: 'как в системе',
  unavailable: 'Действие истекло или ссылка уже использована.',
  failed: 'Действие не выполнено. Попробуйте ещё раз.',
  missing: 'Откройте полную ссылку-приглашение.',
  unsupported: 'Для ключей доступа нужен современный браузер и соединение по HTTPS.',
} : {
  login: 'Sign in', loginHint: 'Use the passkey saved on this device or on your phone.',
  signIn: 'Sign in with a passkey', enroll: 'Create a passkey',
  enrollHint: 'You were invited to this panel. Save a passkey to sign in without a password.',
  create: 'Create passkey', theme: 'Theme',
  light: 'light', dark: 'dark', ultra: 'ultra dark', system: 'system',
  unavailable: 'This request expired or the link has already been used.',
  failed: 'The request could not be completed. Try again.',
  missing: 'Open the full invitation link.',
  unsupported: 'Passkeys require a modern browser and an HTTPS connection.',
};
root.lang = ru ? 'ru' : 'en';

document.addEventListener('DOMContentLoaded', () => {
  const base = document.querySelector('meta[name="base-path"]').content;
  const csrf = document.querySelector('meta[name="csrf-token"]').content;
  const enroll = document.body.dataset.mode === 'enroll';
  const button = document.getElementById('continue');
  const status = document.getElementById('status');

  for (const element of document.querySelectorAll('[data-text]')) {
    element.textContent = strings[element.dataset.text];
  }
  const host = window.location.hostname;
  const heading = enroll ? strings.enroll : strings.login;
  document.title = host ? `${host} - ${heading}` : heading;

  const themeButton = document.getElementById('theme');
  function showTheme() {
    const key = theme.mode === 'system' ? 'system' : theme.mode === 'light' ? 'light'
      : theme.ultra ? 'ultra' : 'dark';
    themeButton.querySelector('use').setAttribute('href', `#i-${key}`);
    const label = `${strings.theme}: ${strings[key]}`;
    themeButton.setAttribute('aria-label', label);
    themeButton.title = label;
  }
  // Light, dark, ultra dark, system: the same cycle as the panel's theme button.
  themeButton.addEventListener('click', () => {
    if (theme.mode === 'light') theme = { mode: 'dark', ultra: false };
    else if (theme.mode === 'dark') theme = theme.ultra ? { mode: 'system', ultra: false } : { mode: 'dark', ultra: true };
    else theme = { mode: 'light', ultra: false };
    applyTheme();
    try {
      localStorage.setItem('theme-mode', theme.mode);
      localStorage.setItem('dark-mode', String(root.classList.contains('dark')));
      localStorage.setItem('isUltraDarkThemeEnabled', String(theme.ultra));
    } catch {}
    showTheme();
  });
  showTheme();

  function report(message, kind = 'error') {
    status.hidden = !message;
    status.classList.toggle('warning', kind === 'warning');
    status.querySelector('use').setAttribute('href', `#i-${kind}`);
    status.querySelector('span').textContent = message;
  }

  async function request(path, body, ceremony) {
    const headers = { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' };
    if (ceremony) headers['X-Passkey-Ceremony'] = ceremony;
    const response = await fetch(`${base}passkeys/${path}`, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(response.status === 410 ? strings.unavailable : strings.failed);
    return response.status === 204 ? undefined : response.json();
  }

  const token = enroll ? window.location.hash.slice(1) : '';
  if (token) history.replaceState(null, '', window.location.pathname);
  if (!window.isSecureContext || !window.PublicKeyCredential?.parseCreationOptionsFromJSON ||
      !window.PublicKeyCredential?.parseRequestOptionsFromJSON || !PublicKeyCredential.prototype.toJSON) {
    button.disabled = true;
    report(strings.unsupported, 'warning');
    return;
  }
  if (enroll && !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    button.disabled = true;
    report(strings.missing, 'warning');
    return;
  }

  const icon = button.querySelector('use');
  function busy(on) {
    button.disabled = on;
    button.classList.toggle('loading', on);
    icon.setAttribute('href', on ? '#i-loading' : '#i-key');
  }

  button.addEventListener('click', async () => {
    busy(true);
    report('');
    try {
      const ceremony = enroll ? 'register' : 'login';
      const { id, options } = await request(`${ceremony}/begin`, enroll ? { token } : {});
      const credential = enroll
        ? await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options.publicKey) })
        : await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey) });
      if (!credential) {
        busy(false);
        return;
      }
      await request(`${ceremony}/finish`, credential.toJSON(), id);
      // The button stays busy until the panel replaces this page.
      window.location.replace(`${base}panel/`);
    } catch (error) {
      busy(false);
      report(error.message === strings.unavailable ? strings.unavailable : strings.failed);
    }
  });
});
