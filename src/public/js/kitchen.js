// Kitchen Day (US-35): today's dish totals, read only. "Plan" compares the
// orders so far with the forecast, "Cook" shows one large number per dish.
import { api, esc, showError } from './api.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : (word === 'dish' ? 'es' : 's')}`;

function planRow(d, max) {
  const f = d.forecast;
  const range = f ? `<div class="range" style="left:${(f.low / max) * 100}%;width:${((f.high - f.low) / max) * 100}%"></div>` : '';
  return `<tr>
    <td><strong>${esc(d.name)}</strong>${d.available ? '' : ' <span class="chip bad">Unavailable</span>'}</td>
    <td class="num"><strong>${d.ordered}</strong></td>
    <td class="plan-band"><div class="band" aria-hidden="true"><div class="bar" style="width:${(d.ordered / max) * 100}%"></div>${range}</div></td>
    <td class="num">${f ? `${f.expected}<br><span class="muted">${f.low}–${f.high}</span>` : '<span class="muted">none</span>'}</td>
  </tr>`;
}

function planView(k) {
  const max = Math.max(1, ...k.dishes.flatMap((d) => [d.ordered, d.forecast ? d.forecast.high : 0]));
  const byForecast = [...k.dishes].sort((a, b) => (b.forecast?.expected ?? 0) - (a.forecast?.expected ?? 0) || b.ordered - a.ordered);
  return `<div class="panel">
    ${k.forecastNote ? `<p class="muted">${esc(k.forecastNote)}</p>` : ''}
    <table class="data">
      <tr><th>Dish</th><th class="num">Ordered</th><th class="plan-band"></th><th class="num">Forecast</th></tr>
      ${byForecast.map((d) => planRow(d, max)).join('')}
      <tr><td><strong>Total</strong></td><td class="num"><strong>${k.totals.ordered}</strong></td><td class="plan-band"></td><td class="num">${k.totals.expected ?? '<span class="muted">none</span>'}</td></tr>
    </table>
    <p class="muted" style="margin:1rem 0 0"><span class="plan-band">Orange is what has been ordered so far, the grey mark is the forecast range.</span> The forecast is advice: you decide what to prepare.</p>
  </div>`;
}

function cookView(k, changed) {
  const cooking = k.dishes.filter((d) => d.ordered > 0);
  if (!cooking.length) {
    return `<div class="empty"><h2>Nothing to cook ${k.orderingOpen ? 'yet' : 'today'}</h2><p>${k.orderingOpen ? 'Dishes appear here as orders come in.' : 'There are no orders for today.'}</p></div>`;
  }
  return `<ul class="cook">${cooking.map((d) => `<li class="${changed.has(d.menuItemId) ? 'flash' : ''}">
    <span class="cook-count">${d.ordered}</span><span class="cook-name">${esc(d.name)}</span></li>`).join('')}</ul>`;
}

function statusLine(k) {
  const count = `${plural(k.totals.ordered, 'dish')} in ${plural(k.totals.orders, 'order')}.`;
  return k.orderingOpen
    ? `${count} Ordering is open until ${k.orderingDeadline}, so these numbers can still change.`
    : `${count} Ordering is closed for today.`;
}

/** Wires the Kitchen Day tab. Returns the function that (re)loads it. */
export function kitchenDay(root, path) {
  const $ = (s) => root.querySelector(s);
  const buttons = [...root.querySelectorAll('[data-kitchen-view]')];
  let day = null;
  let chosen = null; // null = follow the clock: Plan before the deadline, Cook after
  let before = new Map();
  let latest = 0;
  let deadlineTimer;

  function render(changed = new Set()) {
    const view = chosen || day.suggestedView;
    for (const b of buttons) b.setAttribute('aria-selected', String(b.dataset.kitchenView === view));
    $('#kitchen-title').textContent = `Kitchen, ${day.weekday}`;
    $('#kitchen-status').textContent = statusLine(day);
    $('#kitchen-body').innerHTML = view === 'cook' ? cookView(day, changed) : planView(day);
  }

  async function load() {
    latest += 1;
    const mine = latest;
    try {
      const { kitchen } = await api(path);
      // Two orders close together start two loads. A slow older answer must not
      // replace a newer one, or the kitchen would cook from an old number.
      if (mine !== latest) return;
      const changed = new Set(day ? kitchen.dishes.filter((d) => before.get(d.menuItemId) !== d.ordered).map((d) => d.menuItemId) : []);
      day = kitchen;
      before = new Map(day.dishes.map((d) => [d.menuItemId, d.ordered]));
      render(changed);
      clearTimeout(deadlineTimer);
      // No order arrives to refresh the page when the deadline passes, so ask again then.
      if (day.orderingOpen) deadlineTimer = setTimeout(load, (day.minutesLeft + 1) * 60000);
    } catch (err) {
      showError(err);
    }
  }

  for (const b of buttons) {
    b.addEventListener('click', () => {
      chosen = b.dataset.kitchenView;
      if (day) render();
    });
  }
  return load;
}
