// Pure logic: raw JSON in, { company, years, issues, ... } out. No DOM here.
const UNIT = { rupees: 1, lakhs: 1e5, crores: 1e7 };
const KNOWN = ['Incorporation','Accounts','Annual return','Share allotment','Loan registered','Loan repaid','Director joined','Director left'];
const MAX = 5000;

const fyStart = d => d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
const fyName = y => `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
const day = d => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const money = n => {
  const a = Math.abs(n), s = n < 0 ? '−' : '';
  const f = (v, d) => v.toLocaleString('en-IN', { maximumFractionDigits: d });
  return a >= 1e7 ? `${s}₹${f(a / 1e7, 2)} crore` : a >= 1e5 ? `${s}₹${f(a / 1e5, 2)} lakh` : `${s}₹${f(a, 0)}`;
};

function parseDate(v) {
  let m, y, mo, d;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v))) [, y, mo, d] = m;
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v))) [, d, mo, y] = m;
  else return null;
  const date = new Date(Date.UTC(+y, mo - 1, +d));
  return date.getUTCMonth() === mo - 1 && +y >= 1900 && +y <= 2100 ? date : null;
}

function buildStory(data, today = new Date()) {
  if (!data || !Array.isArray(data.filings)) throw new Error('This file has no "filings" list. Expected { "company": "…", "filings": [ … ] }.');
  if (!data.filings.length) throw new Error('The filings list is empty, so there is no story to tell yet.');
  if (data.filings.length > MAX) throw new Error(`This file has more than ${MAX} filings. Split it and load one company at a time.`);

  const issues = [];
  const issue = (title, did, fy = null, minor = false) => issues.push({ title, did, fy, minor });
  const seen = new Map(), list = [];

  data.filings.forEach((raw, i) => {
    const label = raw && raw.id ? `Filing ${raw.id}` : `Entry ${i + 1}`;
    if (!raw || typeof raw !== 'object' || !raw.form) return issue(`${label} has no form type`, 'Left it out.');
    const date = parseDate(raw.filed);
    if (!date) return issue(`${label} has no readable filing date`, `Left it out. The date was “${raw.filed}”.`);
    const f = { ...raw, date, fy: fyStart(date) };
    if (f.form === 'Accounts' || f.form === 'Annual return') {
      const m = /^(\d{4})-\d{2}$/.exec(raw.financial_year);
      if (!m || +m[1] < 1900 || +m[1] > 2100) return issue(`${label} has no readable financial year`, 'Left it out.');
      f.fy = +m[1];
    }
    const key = raw.id || `entry-${i}`;
    const print = JSON.stringify(Object.entries({ ...raw, filed: date.getTime() }).sort());
    if (seen.has(key)) {
      const same = seen.get(key) === print;
      return issue(`${label} appears more than once`, same ? 'The copies match, so it is counted once.' : 'The copies disagree. We used the first one; check the original.', f.fy, same);
    }
    seen.set(key, print);
    if (raw.filed.includes('/')) issue(`${label} writes its date differently (${raw.filed})`, 'Read it as day/month/year.', f.fy, true);
    if (date > today) issue(`${label} is dated in the future`, 'Shown as filed. Check the date.', f.fy);
    if (!KNOWN.includes(f.form)) issue(`${label} is a form we don’t recognise (“${f.form}”)`, 'Listed in its year, without interpretation.', f.fy);
    if (f.form === 'Accounts') {
      const k = UNIT[f.unit];
      if (!k || !Number.isFinite(f.revenue) || !Number.isFinite(f.profit)) return issue(`${label} has unusable accounts`, 'Revenue, profit or unit is missing or not a number, so it is left out.', f.fy);
      f.rev = f.revenue * k; f.pro = f.profit * k;
    }
    list.push(f);
  });
  if (!list.length) throw new Error('None of the filings could be read. Each needs a "form" and a "filed" date (YYYY-MM-DD).');
  list.sort((a, b) => a.date - b.date);

  // One set of accounts per year: the latest filing wins.
  const accounts = new Map();
  for (const f of list.filter(f => f.form === 'Accounts')) {
    const old = accounts.get(f.fy);
    if (old) {
      f.replaced = old;
      issue(`${fyName(f.fy)} accounts were filed twice with different figures`, `Used the later filing (${f.id}): revenue ${money(f.rev)}, profit ${money(f.pro)}. Earlier (${old.id}): ${money(old.rev)} and ${money(old.pro)}.`, f.fy);
    }
    accounts.set(f.fy, f);
  }

  const units = new Set([...accounts.values()].map(a => a.unit));
  if (units.size > 1) issue(`Accounts use different units (${[...units].join(', ')})`, 'Converted everything to rupees before comparing.');

  // A figure about 100× away from both neighbouring years is almost surely a wrong unit label.
  const acc = [...accounts.values()].sort((a, b) => a.fy - b.fy);
  const original = acc.map(a => a.rev);
  acc.forEach((a, i) => {
    const p = original[i - 1], n = original[i + 1];
    if (!(p > 0 && n > 0 && original[i] > 0)) return;
    const ratio = original[i] / Math.sqrt(p * n);
    const fix = ratio < 1 / 30 ? 100 : ratio > 30 ? 0.01 : 0;
    if (!fix || ratio * fix < 1 / 3 || ratio * fix > 3) return;
    const filed = `${a.revenue} ${a.unit}`;
    a.rev *= fix; a.pro *= fix; a.assumed = true;
    issue(`${fyName(a.fy)} revenue looks like it has the wrong unit`, `Filed as ${filed}, about 100 times out of line with the years around it. We show ${money(a.rev)} and mark it as our assumption. Confirm against the signed accounts.`, a.fy);
  });

  // Loans: every repayment should follow a matching registration.
  const open = [];
  for (const f of list) {
    if (f.form === 'Loan registered') open.push(f);
    if (f.form !== 'Loan repaid') continue;
    const i = open.findIndex(l => l.lender === f.lender && l.amount_inr === f.amount_inr);
    if (i >= 0) { open.splice(i, 1); continue; }
    f.doubt = true;
    const later = list.find(l => l.form === 'Loan registered' && l.date > f.date && l.lender === f.lender && l.amount_inr === f.amount_inr);
    issue(later ? 'A loan is marked repaid before it was registered' : 'A repayment has no matching loan',
      `${f.id} is dated ${day(f.date)}${later ? `, but the loan was registered on ${day(later.date)}` : ''}. We left the date as filed and treat the loan’s status as unconfirmed.`, f.fy);
  }

  const first = Math.min(...list.map(f => f.fy)), last = Math.max(...list.map(f => f.fy));
  // Accounts for a year ending 31 March are normally on file by the end of that November.
  const due = today.getUTCMonth() >= 11 ? today.getUTCFullYear() - 1 : today.getUTCFullYear() - 2;
  const until = Math.max(last, Math.min(due, last + 3));
  const years = [];
  for (let y = first; y <= until; y++) years.push({ fy: y, name: fyName(y), accounts: accounts.get(y), filings: list.filter(f => f.fy === y) });

  const gaps = form => years.filter(y => y.fy <= due && !y.filings.some(f => f.form === form)).map(y => y.name);
  for (const [form, what] of [['Accounts', 'accounts'], ['Annual return', 'annual return']]) {
    const g = gaps(form);
    if (g.length) issue(`No ${what} for ${g.join(', ')}`, 'Nothing is estimated. This file may be incomplete, or the filing may be missing: check the official register.');
  }

  const directors = new Set();
  for (const f of list) {
    if (Array.isArray(f.directors)) f.directors.forEach(d => directors.add(d));
    if (f.form === 'Director joined') directors.add(f.name);
    if (f.form === 'Director left' && !directors.delete(f.name)) issue(`${f.name} left, but was never listed as a director`, 'Shown as filed.', f.fy);
  }

  return { company: String(data.company || 'Unnamed company'), note: data.note, years, accounts: acc, directors: [...directors], issues, count: list.length };
}

// Turning points in time order. States what happened, never why.
function turningPoints({ years, accounts }) {
  if (accounts.length < 2) return [];
  const all = years.flatMap(y => y.filings);
  const first = accounts[0], last = accounts[accounts.length - 1];
  const result = a => `${a.pro < 0 ? 'loss' : 'profit'} of ${money(Math.abs(a.pro))}`;
  const start = all.find(f => f.form === 'Incorporation');
  const points = [{ fy: first.fy, text: `${start ? `Set up in ${start.date.getUTCFullYear()}. ` : ''}The first accounts here, for ${fyName(first.fy)}, show revenue of ${money(first.rev)} and a ${result(first)}.` }];
  for (const f of all.filter(f => f.form === 'Share allotment' && +f.raised_inr > 0).slice(-2))
    points.push({ fy: f.fy, text: `In ${fyName(f.fy)} it raised ${money(+f.raised_inr)} by issuing new shares.` });
  const losses = accounts.slice(1, -1).filter(a => a.pro < 0);
  for (const a of losses.slice(-2)) points.push({ fy: a.fy, text: `${fyName(a.fy)} ended in a loss of ${money(-a.pro)}.` });
  const from = losses.length ? losses[losses.length - 1] : first;
  points.push({ fy: last.fy, text: `Revenue was ${money(from.rev)} in ${fyName(from.fy)} and ${money(last.rev)} in ${fyName(last.fy)}, when it reported a ${result(last)}.` });
  return points.sort((a, b) => a.fy - b.fy).map(p => p.text);
}

function describe(f) {
  switch (f.form) {
    case 'Incorporation': return `Company set up${f.directors ? ` with directors ${[].concat(f.directors).join(' and ')}` : ''}${Number.isFinite(f.capital_inr) ? ` and capital of ${money(f.capital_inr)}` : ''}.`;
    case 'Share allotment': return `Issued ${Number(f.shares).toLocaleString('en-IN')} new shares and raised ${money(+f.raised_inr)}.`;
    case 'Loan registered': return `Borrowed ${money(+f.amount_inr)} from ${f.lender}.`;
    case 'Loan repaid': return `Loan of ${money(+f.amount_inr)} from ${f.lender} marked repaid.`;
    case 'Director joined': return `${f.name} joined as a director.`;
    case 'Director left': return `${f.name} stopped being a director.`;
    case 'Annual return': return `Annual return: ${f.shareholders ?? 'unknown number of'} shareholders.`;
    case 'Accounts': return `${f.replaced ? 'Revised accounts' : 'Accounts'} filed.`;
    default: return `${f.form} filed.`;
  }
}

if (typeof module !== 'undefined') module.exports = { turningPoints, buildStory, parseDate, money, describe };
