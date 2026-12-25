'use strict';
// LoanServe web page. Plain JavaScript, no build step. Paths are relative so it also works
// behind a path proxy.
const API = '../api/v1';
const PAGE_SIZE = 100;
const SECURED = ['home', 'vehicle', 'gold'];
const $ = (id) => document.getElementById(id);
const rupees = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const compactRupees = (n) =>
  n >= 1e7 ? `₹${+(n / 1e7).toFixed(2)} crore` : n >= 1e5 ? `₹${+(n / 1e5).toFixed(2)} lakh` : rupees(Math.round(n));
const title = (s) => s[0].toUpperCase() + s.slice(1);

// Builds elements with textContent only, so stored names can never run as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
function svg(tag, attrs, text) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
}
let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').textContent = ''), 4000);
}

// ---------------------------------------------------------------- session and API
let session = null;
function readSession() {
  try {
    const token = sessionStorage.getItem('token');
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(part), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes));
    return claims.exp * 1000 > Date.now() ? { token, name: claims.sub, role: claims.role } : null;
  } catch { return null; }
}
function endSession(message = '') {
  sessionStorage.removeItem('token');
  session = null;
  $('chat').replaceChildren();
  $('approvals').replaceChildren();
  waitingReplies = [];
  $('loan-form').reset();
  if ($('detail').open) $('detail').close();
  render();
  $('auth-error').textContent = message;
}

class ApiError extends Error {
  constructor(message, fields = {}) { super(message); this.fields = fields; }
}
async function api(method, path, body) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (session) headers.Authorization = `Bearer ${session.token}`;
  let response;
  try {
    response = await fetch(API + path, { method, headers, body: body && JSON.stringify(body) });
  } catch { throw new ApiError('Cannot reach the server. Check that LoanServe is running.'); }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  if (response.status === 401 && session) {
    endSession('Your session has ended. Log in again.');
    throw new ApiError('Your session has ended. Log in again.');
  }
  if (response.status === 429) throw new ApiError('Too many requests. Wait a minute, then try again.');
  if (Array.isArray(data.detail)) {
    const fields = {}, general = [];
    for (const { loc, msg } of data.detail) {
      const text = msg.replace(/^Value error, /, '');
      if (loc.length > 1) fields[loc[loc.length - 1]] = text; else general.push(text);
    }
    throw new ApiError(general.join(' ') || 'Check the marked fields.', fields);
  }
  throw new ApiError(data.detail || `The server returned an error (${response.status}).`);
}
async function busy(button, work) {
  button.disabled = true;
  try { return await work(); } finally { button.disabled = false; }
}

// ---------------------------------------------------------------- log in / sign up
let signingUp = false;
function showAuthMode() {
  $('auth-title').textContent = $('auth-submit').textContent = signingUp ? 'Create account' : 'Log in';
  $('role-field').hidden = !signingUp;
  $('auth-hint').textContent = signingUp ? 'Already have an account?' : 'No account yet?';
  $('auth-switch').textContent = signingUp ? 'Log in' : 'Create one';
  $('auth-form').password.autocomplete = signingUp ? 'new-password' : 'current-password';
  $('auth-error').textContent = '';
}
$('auth-switch').onclick = () => { signingUp = !signingUp; showAuthMode(); };
$('auth-form').onsubmit = (event) => {
  event.preventDefault();
  const form = event.target;
  busy($('auth-submit'), async () => {
    $('auth-error').textContent = '';
    const account = Object.fromEntries(new FormData(form));
    try {
      if (signingUp) await api('POST', '/auth/signup', account);
      const { access_token } = await api('POST', '/auth/login', account);
      sessionStorage.setItem('token', access_token);
      session = readSession();
      if (!session) throw new ApiError("The login has already expired. Check this computer's clock.");
      signingUp = false; showAuthMode(); form.reset();
      location.hash = '#applications';
      render();
    } catch (error) {
      const wrong = error.message === 'Invalid username or password';
      $('auth-error').textContent = wrong
        ? 'Wrong user name or password. Accounts are cleared when the server restarts, so you may need to create yours again.'
        : Object.values(error.fields || {})[0] || error.message;
    }
  });
};
$('logout').onclick = () => endSession();

// ---------------------------------------------------------------- list
let page = { applications: [], total: 0 }, offset = 0, listRequest = 0;
async function loadList() {
  const mine = ++listRequest;
  const type = $('filter-type').value;
  try {
    const result = await api('GET', `/applications?limit=${PAGE_SIZE}&offset=${offset}${type ? `&loan_type=${type}` : ''}`);
    if (mine !== listRequest) return;
    page = result;
    if (!page.applications.length && offset > 0) { offset = Math.max(0, offset - PAGE_SIZE); return loadList(); }
    drawList();
  } catch (error) { if (session) toast(error.message); }
}
const resultText = (a) => el('span', { className: a.is_eligible ? 'good' : 'bad', textContent: a.is_eligible ? '✓ Eligible' : '✕ Not eligible' });
function drawList() {
  const all = page.applications, paged = page.total > PAGE_SIZE;
  const eligible = all.filter((a) => a.is_eligible);
  const scope = paged ? ' (this page)' : '';
  $('stats').replaceChildren(...[
    ['Applications', page.total],
    [`Eligible${scope}`, `${eligible.length} of ${all.length}`],
    [`Eligible amount${scope}`, compactRupees(eligible.reduce((sum, a) => sum + a.loan_amount_inr, 0))],
  ].map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }))));

  const text = $('filter-text').value.trim().toLowerCase(), wanted = $('filter-result').value;
  const shown = all.filter((a) =>
    (!wanted || a.is_eligible === (wanted === 'yes')) &&
    (!text || `${a.application_id} ${a.applicant_name}`.toLowerCase().includes(text)));
  $('rows').replaceChildren(...shown.map((a) => el('tr', { onclick: () => openDetail(a) },
    el('td', {}, el('button', { className: 'link', textContent: a.application_id })),
    el('td', { textContent: a.applicant_name }),
    el('td', { textContent: `${title(a.loan_type)}, ${a.tenure_months} months` }),
    el('td', { className: 'num', textContent: rupees(a.loan_amount_inr) }),
    el('td', { className: 'num', textContent: rupees(a.monthly_installment_inr) }),
    el('td', {}, resultText(a)))));
  $('empty').hidden = shown.length > 0;
  const filtered = all.length || $('filter-type').value;
  $('empty').textContent = filtered ? 'No applications match these filters.' : 'No applications yet. Choose “New application” to add the first one.';
  $('pager').hidden = !paged;
  $('page-label').textContent = `${offset + 1} to ${offset + all.length} of ${page.total}`;
  $('prev').disabled = offset === 0;
  $('next').disabled = offset + PAGE_SIZE >= page.total;
}
$('filter-type').onchange = () => { offset = 0; loadList(); };
$('filter-result').onchange = $('filter-text').oninput = drawList;
$('prev').onclick = () => { offset -= PAGE_SIZE; loadList(); };
$('next').onclick = () => { offset += PAGE_SIZE; loadList(); };

// ---------------------------------------------------------------- detail
let openId = null;
$('detail').onclose = () => (openId = null);
async function openDetail(a) {
  openId = a.application_id;
  const facts = [
    ['Amount', rupees(a.loan_amount_inr)], ['Monthly instalment', rupees(a.monthly_installment_inr)],
    ['Interest rate', `${a.interest_rate_percent}% a year`], ['Tenure', `${a.tenure_months} months`],
    ['Monthly income', rupees(a.monthly_income_inr)], ['Credit score', a.credit_score], ['Age', a.age_years],
  ];
  if (SECURED.includes(a.loan_type)) facts.push(['Collateral', rupees(a.collateral_value_inr)]);
  const chart = el('div', { className: 'muted', textContent: 'Loading the schedule…' });
  const remove = el('button', { className: 'danger', textContent: 'Delete' });
  remove.onclick = () => {
    if (!confirm(`Delete ${a.application_id} for ${a.applicant_name}? This cannot be undone.`)) return;
    busy(remove, async () => {
      try {
        await api('DELETE', `/applications/${a.application_id}`);
        $('detail').close(); toast(`${a.application_id} deleted`); loadList();
      } catch (error) { toast(error.message); }
    });
  };
  $('detail-body').replaceChildren(el('div', {},
    el('h1', { id: 'detail-title', textContent: a.applicant_name }),
    el('p', { className: 'muted', textContent: `${a.application_id}, ${a.loan_type} loan` }),
    el('h2', {}, resultText(a)),
    a.rejection_reasons.length ? el('ul', { className: 'reasons' }, ...a.rejection_reasons.map((r) => el('li', { textContent: r }))) : null,
    el('dl', { className: 'facts' }, ...facts.map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v })))),
    el('h2', { textContent: 'Balance left after each month' }), chart,
    el('div', { className: 'detail-actions' },
      el('button', { textContent: 'Close', onclick: () => $('detail').close() }),
      el('button', { textContent: 'Edit', onclick: () => { $('detail').close(); startEdit(a); } }),
      session.role === 'administrator' ? remove : null)));
  if (!$('detail').open) $('detail').showModal();
  $('detail').scrollTop = 0;
  try {
    const s = await api('GET', `/applications/${a.application_id}/schedule`);
    if (openId === a.application_id) chart.replaceWith(balanceChart(a.loan_amount_inr, s.outstanding_after_each_month));
  } catch (error) { chart.textContent = error.message; }
}

function balanceChart(principal, balances) {
  const values = [principal, ...balances], last = values.length - 1;
  const W = window.innerWidth < 640 ? 340 : 640, H = 230, L = 84, R = 12, T = 34, B = 28;
  const x = (i) => L + (i / last) * (W - L - R), y = (v) => H - B - (v / principal) * (H - T - B);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': `Balance falls from ${rupees(principal)} to zero over ${last} months. Use the arrow keys to read each month.` });
  for (const share of [0, 0.5, 1]) {
    root.append(svg('line', { class: 'grid', x1: L, x2: W - R, y1: y(principal * share), y2: y(principal * share) }),
      svg('text', { x: L - 8, y: y(principal * share) + 4, 'text-anchor': 'end' }, share ? compactRupees(principal * share) : '₹0'));
  }
  const ticks = [...new Set([0, Math.round(last / 2), last])];
  ticks.forEach((i) => root.append(svg('text', { x: x(i), y: H - 8, 'text-anchor': i === 0 ? 'start' : i === last ? 'end' : 'middle' }, i ? `Month ${i}` : 'Start')));
  const path = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  const cross = svg('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' });
  const dot = svg('circle', { class: 'dot', r: 5, visibility: 'hidden' });
  root.append(svg('path', { class: 'area', d: `${path}L${x(last)} ${y(0)}L${x(0)} ${y(0)}Z` }), svg('path', { class: 'line', d: path }), cross, dot);
  const tip = el('div', { className: 'tip', hidden: true });
  let at = 0;
  const show = (i) => {
    at = Math.max(0, Math.min(last, i));
    cross.setAttribute('x1', x(at)); cross.setAttribute('x2', x(at));
    dot.setAttribute('cx', x(at)); dot.setAttribute('cy', y(values[at]));
    cross.setAttribute('visibility', 'visible'); dot.setAttribute('visibility', 'visible');
    tip.hidden = false; tip.textContent = `${at ? `Month ${at}` : 'Start'}: ${rupees(values[at])}`;
    tip.style.left = `${Math.max(16, Math.min(84, (x(at) / W) * 100))}%`;
  };
  const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); };
  root.onpointermove = root.onpointerdown = (e) => {
    const box = root.getBoundingClientRect();
    show(Math.round((((e.clientX - box.left) / box.width) * W - L) / (W - L - R) * last));
  };
  root.onpointerleave = root.onblur = hide;
  root.onfocus = () => show(at);
  root.onkeydown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) { e.preventDefault(); show(at + step); }
  };
  const table = el('table', {}, el('thead', {}, el('tr', {}, el('th', { textContent: 'Month' }), el('th', { className: 'num', textContent: 'Balance' }))),
    el('tbody', {}, ...balances.map((v, i) => el('tr', {}, el('td', { textContent: i + 1 }), el('td', { className: 'num', textContent: rupees(v) })))));
  return el('div', {}, el('div', { className: 'chart' }, root, tip),
    el('details', {}, el('summary', { textContent: 'Show as a table' }), el('div', { className: 'schedule' }, table)));
}

// ---------------------------------------------------------------- create / edit
const loanForm = $('loan-form');
let editing = null, sampleIndex = 0;
const SAMPLES = [
  { applicant_name: 'Aarav Nair', age_years: 32, pan_number: 'ABCDE1234F', mobile_number: '9876543210', email_address: 'aarav.nair@example.com', monthly_income_inr: 60000, credit_score: 760, loan_type: 'personal', loan_amount_inr: 500000, tenure_months: 36 },
  { applicant_name: 'Meera Iyer', age_years: 38, pan_number: 'PQRSX6789K', mobile_number: '9123456780', email_address: 'meera.iyer@example.com', monthly_income_inr: 150000, credit_score: 790, loan_type: 'home', loan_amount_inr: 4000000, tenure_months: 240, collateral_value_inr: 6000000 },
  { applicant_name: 'Rohan Das', age_years: 19, pan_number: 'LMNOP4321Z', mobile_number: '9988776655', email_address: 'rohan.das@example.com', monthly_income_inr: 40000, credit_score: 640, loan_type: 'personal', loan_amount_inr: 1200000, tenure_months: 12 },
];
function fillForm(values) {
  loanForm.reset(); clearErrors();
  for (const [k, v] of Object.entries(values)) if (loanForm.elements[k]) loanForm.elements[k].value = v;
  showCollateral();
}
function showCollateral() {
  const needed = SECURED.includes(loanForm.elements.loan_type.value);
  $('collateral-field').hidden = !needed;
  loanForm.elements.collateral_value_inr.required = needed;
  loanForm.elements.collateral_value_inr.disabled = !needed; // a hidden field must not block saving
}
function clearErrors() {
  $('loan-error').textContent = '';
  loanForm.querySelectorAll('.field-error').forEach((n) => n.remove());
  loanForm.querySelectorAll('[aria-invalid]').forEach((n) => n.removeAttribute('aria-invalid'));
}
function markField(name, message) {
  const input = loanForm.elements[name];
  if (!input) { $('loan-error').textContent = message; return; }
  input.setAttribute('aria-invalid', 'true');
  input.after(el('span', { className: 'field-error', textContent: message }));
}
function setEditing(a) {
  editing = a;
  $('form-title').textContent = a ? `Edit ${a.application_id}` : 'New application';
  $('loan-submit').textContent = a ? 'Check and update' : 'Check and save';
  $('edit-note').hidden = !a; $('sample').hidden = !!a;
}
function startEdit(a) { setEditing(a); fillForm(a); location.hash = '#edit'; }
loanForm.elements.loan_type.onchange = showCollateral;
$('sample').onclick = () => fillForm(SAMPLES[sampleIndex++ % SAMPLES.length]);
loanForm.onsubmit = (event) => {
  event.preventDefault();
  clearErrors();
  const inputs = [...loanForm.elements].filter((i) => i.name);
  const invalid = inputs.filter((i) => !i.checkValidity());
  if (invalid.length) {
    invalid.forEach((i) => markField(i.name, i.validationMessage));
    invalid[0].focus();
    return;
  }
  const body = {};
  for (const i of inputs) body[i.name] = i.type === 'number' ? Number(i.value) : i.value.trim();
  if (!SECURED.includes(body.loan_type)) body.collateral_value_inr = 0;
  body.pan_number = body.pan_number.toUpperCase();
  busy($('loan-submit'), async () => {
    try {
      const saved = editing
        ? await api('PUT', `/applications/${editing.application_id}`, body)
        : await api('POST', '/applications', body);
      toast(`${saved.application_id} saved`);
      setEditing(null); fillForm({});
      $('filter-type').value = '';
      location.hash = '#applications';
      openDetail(saved);
    } catch (error) {
      if (!session) return;
      Object.entries(error.fields || {}).forEach(([name, message]) => markField(name, message));
      if (!$('loan-error').textContent) $('loan-error').textContent = error.message;
    }
  });
};

// ---------------------------------------------------------------- assistant
const QUESTIONS = [
  'What is the monthly instalment on a 15 lakh loan at 9.5 percent over 120 months?',
  'What is the status of application LA000001?',
  'What documents are needed for KYC verification?',
  'Can you waive the prepayment penalty on my home loan?',
];
$('suggestions').append(...QUESTIONS.map((q) => el('button', { type: 'button', textContent: q, onclick: () => ask(q) })));
function showReply(reply, r) {
  if (r.waiting_for_approval) {
    reply.replaceChildren(el('span', { className: 'warn', textContent: 'Needs manager approval. ' }), 'An administrator has to review this request. The decision will appear here.');
  } else if (r.refused) {
    const declined = r.steps.includes('approval');
    reply.replaceChildren(el('span', { className: 'bad', textContent: declined ? 'Declined. ' : 'Refused. ' }), r.answer);
  } else {
    reply.replaceChildren(r.steps.includes('approval') && reply.dataset.waited ? el('span', { className: 'good', textContent: 'Approved. ' }) : '', r.answer);
  }
  if (r.waiting_for_approval) reply.dataset.waited = 'yes';
  reply.append(el('small', { textContent: `Steps: ${r.steps.join(' → ')}` }));
}
// Checks one waiting question per tick, to stay well inside the server's request limit.
let waitingReplies = [];
async function checkWaiting() {
  if (!session || !waitingReplies.length || $('view-assistant').hidden) return;
  const item = waitingReplies.shift();
  try {
    const r = await api('GET', `/assistant/requests/${encodeURIComponent(item.id)}`);
    if (r.waiting_for_approval) waitingReplies.push(item); else showReply(item.reply, r);
  } catch { if (session) waitingReplies.push(item); }
}
setInterval(checkWaiting, 10000);
function ask(question) {
  if ($('ask-submit').disabled) return;
  const reply = el('div', { className: 'msg', textContent: 'Working on it…' });
  $('chat').append(el('div', { className: 'msg me', textContent: question }), reply);
  reply.scrollIntoView({ block: 'nearest' });
  busy($('ask-submit'), async () => {
    try {
      const r = await api('POST', '/assistant/ask', { question });
      showReply(reply, r);
      if (r.waiting_for_approval) waitingReplies.push({ id: r.thread_id, reply });
    } catch (error) { reply.replaceChildren(el('span', { className: 'bad', textContent: error.message })); }
    reply.scrollIntoView({ block: 'nearest' });
  });
}
$('ask-form').onsubmit = (event) => {
  event.preventDefault();
  const input = event.target.question, question = input.value.trim();
  if (question.length < 5 || $('ask-submit').disabled) return;
  input.value = '';
  ask(question);
};

// ---------------------------------------------------------------- approvals (administrators)
async function loadApprovals() {
  let waiting;
  try { waiting = await api('GET', '/assistant/approvals'); } catch (error) { if (session) toast(error.message); return; }
  $('nav-approvals').textContent = waiting.length ? `Approvals (${waiting.length})` : 'Approvals';
  $('approvals').replaceChildren(...waiting.map((item) => {
    const approve = el('button', { className: 'primary', textContent: 'Approve' });
    const decline = el('button', { className: 'danger', textContent: 'Decline' });
    const decide = async (approved) => {
      approve.disabled = decline.disabled = true;
      try {
        await api('POST', `/assistant/approvals/${encodeURIComponent(item.thread_id)}`, { approved });
        toast(approved ? 'Request approved' : 'Request declined');
      } catch (error) { if (session) toast(error.message); }
      if (session) loadApprovals();
    };
    approve.onclick = () => decide(true);
    decline.onclick = () => decide(false);
    return el('article', { className: 'approval' },
      el('h2', { textContent: item.question }),
      el('p', { className: 'muted', textContent: item.asked_at ? `Asked ${new Date(item.asked_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : '' }),
      el('blockquote', { textContent: item.draft }),
      el('div', { className: 'actions' }, approve, decline));
  }));
  if (!waiting.length) $('approvals').append(el('div', { className: 'empty', textContent: 'Nothing is waiting for approval.' }));
}
$('refresh-approvals').onclick = () => busy($('refresh-approvals'), loadApprovals);

// ---------------------------------------------------------------- routing
function render() {
  $('signin').hidden = !!session;
  $('app').hidden = !session;
  if (!session) return;
  $('who').textContent = `${session.name} (${session.role === 'administrator' ? 'administrator' : 'loan officer'})`;
  const manager = session.role === 'administrator';
  $('nav-approvals').hidden = !manager;
  let view = location.hash.slice(1);
  if (view === 'edit' && !editing) view = 'new';
  if (view === 'new' && editing) { setEditing(null); fillForm({}); }
  const section = view === 'edit' ? 'new' : ['new', 'assistant', ...(manager ? ['approvals'] : [])].includes(view) ? view : 'applications';
  for (const name of ['applications', 'new', 'assistant', 'approvals']) $(`view-${name}`).hidden = name !== section;
  document.querySelectorAll('nav a').forEach((a) => {
    if (a.hash === `#${section}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (section === 'applications') loadList();
  if (section === 'assistant') checkWaiting();
  if (manager) loadApprovals();
}
window.onhashchange = render;
session = readSession();
showAuthMode();
showCollateral();
render();
