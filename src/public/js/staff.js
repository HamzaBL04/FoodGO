// Partner sign-in for restaurant staff, delivery people and administrators.
// One form: the server finds the account and its role (no role picker).
import { api, ApiError } from './api.js';

const HOME = { CUSTOMER: '/customer', STAFF: '/restaurant', DELIVERY: '/delivery', ADMIN: '/admin' };
const form = document.querySelector('#password-signin');
const errorEl = document.querySelector('#signin-error');
const password = document.querySelector('#password');

api('/auth/session').then(({ session }) => { window.location.href = HOME[session.role]; }).catch(() => {});
api('/meta').then((meta) => {
  document.querySelectorAll('[data-demo]').forEach((el) => { el.hidden = !meta.demoMode; });
}).catch(() => {});

function showError(message) {
  errorEl.textContent = message;
  errorEl.hidden = false;
  form.querySelectorAll('.field').forEach((f) => f.classList.add('bad'));
}
form.addEventListener('input', () => {
  errorEl.hidden = true;
  form.querySelectorAll('.field').forEach((f) => f.classList.remove('bad'));
});

const toggle = document.querySelector('#show-password');
toggle.addEventListener('click', () => {
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  toggle.setAttribute('aria-pressed', String(show));
  toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
});

document.querySelectorAll('[data-identity]').forEach((button) => {
  button.addEventListener('click', () => {
    form.elements.identity.value = button.dataset.identity;
    password.value = button.dataset.password;
    form.querySelector('.cta').focus();
  });
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const identity = form.elements.identity.value.trim();
  if (!identity || !password.value) {
    showError('Enter your email or username and your password.');
    return;
  }
  const button = form.querySelector('.cta');
  button.disabled = true; // only while the request is in flight
  button.setAttribute('aria-busy', 'true');
  try {
    const { session } = await api('/auth/signin', { method: 'POST', body: { identity, password: password.value } });
    window.location.href = HOME[session.role];
  } catch (err) {
    showError(err instanceof ApiError ? err.message : 'Network problem. Check your connection and try again.');
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
});
