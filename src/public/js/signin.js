// Customer sign-in (FR-03, BR-05): phone number, then the code sent by SMS.
// Staff, delivery people and administrators sign in on /staff (staff.js).
import { api, ApiError } from './api.js';

const HOME = { CUSTOMER: '/customer', STAFF: '/restaurant', DELIVERY: '/delivery', ADMIN: '/admin' };
const DEMO_PHONE = '20111222';

const requestForm = document.querySelector('#otp-request');
const verifyForm = document.querySelector('#otp-verify');
const phoneInput = document.querySelector('#phone');
const codeInput = document.querySelector('#code');
const boxes = [...document.querySelectorAll('.boxes span')];
let challengeId = null;

// Already signed in? Go straight to the right screen.
api('/auth/session').then(({ session }) => { window.location.href = HOME[session.role]; }).catch(() => {});
api('/meta').then((meta) => {
  document.querySelectorAll('[data-demo]').forEach((el) => { el.hidden = !meta.demoMode; });
}).catch(() => {});

/** Shows an error under its field (text and icon, never colour alone). */
function showFieldError(id, err, field) {
  const el = document.querySelector(id);
  const message = err instanceof ApiError ? err.message : 'Network problem. Check your connection and try again.';
  el.innerHTML = '<svg width="20" height="20" viewBox="0 0 256 256" aria-hidden="true"><path fill="currentColor" d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm-8-80V80a8,8,0,0,1,16,0v56a8,8,0,0,1-16,0Zm20,36a12,12,0,1,1-12-12A12,12,0,0,1,140,172Z"/></svg><span></span>';
  el.querySelector('span').textContent = message;
  el.hidden = false;
  field?.classList.add('bad');
}
function clearFieldError(id, field) {
  document.querySelector(id).hidden = true;
  field?.classList.remove('bad');
}

/** Keeps only the 8 local digits and groups them as "20 111 222". */
const digitsOf = (v) => v.replace(/\D/g, '').replace(/^216(?=\d{8}$)/, '').slice(0, 8);
const group = (d) => [d.slice(0, 2), d.slice(2, 5), d.slice(5, 8)].filter(Boolean).join(' ');

phoneInput.addEventListener('input', () => {
  phoneInput.value = group(digitsOf(phoneInput.value));
  clearFieldError('#phone-error', document.querySelector('#phone-field'));
});
document.querySelector('#demo-phone').addEventListener('click', () => {
  phoneInput.value = group(DEMO_PHONE);
  phoneInput.focus();
});

function drawBoxes() {
  const value = codeInput.value;
  boxes.forEach((box, i) => {
    box.textContent = value[i] || '';
    box.classList.toggle('full', Boolean(value[i]));
    box.classList.toggle('now', i === Math.min(value.length, 5) && value.length < 6);
  });
}
codeInput.addEventListener('input', () => {
  codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
  drawBoxes();
  clearFieldError('#code-error');
});

async function busy(form, work) {
  const button = form.querySelector('.cta');
  button.setAttribute('aria-busy', 'true');
  button.disabled = true; // only while the request is in flight
  try { await work(); } finally { button.disabled = false; button.removeAttribute('aria-busy'); }
}

requestForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const digits = digitsOf(phoneInput.value);
  const field = document.querySelector('#phone-field');
  if (digits.length !== 8) {
    showFieldError('#phone-error', new ApiError(400, 'VAL-001', 'Enter the 8 digits of your phone number.'), field);
    phoneInput.focus();
    return;
  }
  busy(requestForm, async () => {
    try {
      const res = await api('/auth/otp/request', { method: 'POST', body: { phoneNumber: `+216${digits}` } });
      challengeId = res.challengeId;
      document.querySelector('#sent-to').textContent = `Sent by SMS to +216 ${group(digits)}.`;
      const demo = document.querySelector('#democode');
      demo.hidden = !res.demoCode;
      if (res.demoCode) {
        demo.textContent = `Demo mode, no SMS is sent. Your code ${res.demoCode} is filled in.`;
        codeInput.value = res.demoCode;
      } else {
        codeInput.value = '';
      }
      drawBoxes();
      requestForm.hidden = true;
      verifyForm.hidden = false;
      codeInput.focus();
    } catch (err) {
      showFieldError('#phone-error', err, field);
    }
  });
});

verifyForm.addEventListener('submit', (e) => {
  e.preventDefault();
  busy(verifyForm, async () => {
    try {
      await api('/auth/otp/verify', { method: 'POST', body: { challengeId, code: codeInput.value.trim() } });
      window.location.href = HOME.CUSTOMER;
    } catch (err) {
      showFieldError('#code-error', err);
    }
  });
});

document.querySelector('#otp-back').addEventListener('click', () => {
  verifyForm.hidden = true;
  requestForm.hidden = false;
  clearFieldError('#code-error');
  phoneInput.focus();
});
