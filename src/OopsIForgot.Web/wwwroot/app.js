const $ = id => document.getElementById(id);
let events = [], people = [];
const fa = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { day: 'numeric', month: 'long', year: 'numeric' });
const months = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
months.forEach((name, i) => $('persianMonth').add(new Option(name, i + 1)));
for (let day = 1; day <= 31; day++) $('persianDay').add(new Option(new Intl.NumberFormat('fa-IR').format(day), day));
const dateParts = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric' });
function notice(text, error = false) { const n = $('notice'); n.textContent = text; n.classList.toggle('error', error); n.hidden = false; clearTimeout(notice.timer); notice.timer = setTimeout(() => n.hidden = true, 4000); }
async function api(url, options = {}) { const r = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } }); if (r.status === 401) throw Error('auth'); if (!r.ok) { let x = {}; try { x = await r.json(); } catch {} throw Error(x.error || 'ارتباط با برنامه انجام نشد.'); } return r.status === 204 ? null : r.json(); }
async function start() { try { await api('/api/session'); } catch (e) { $('loginView').hidden = false; $('appView').hidden = true; if (e.message !== 'auth') $('loginError').textContent = 'ارتباط با برنامه برقرار نشد. دوباره تلاش کن.'; return; } $('loginView').hidden = true; $('appView').hidden = false; try { await refresh(); await status(); } catch (e) { notice('دریافت اطلاعات انجام نشد. صفحه را دوباره بارگذاری کن.', true); } }
async function refresh() { $('loadingState').hidden = false; $('eventList').setAttribute('aria-busy', 'true'); try { [events, people] = await Promise.all([api('/api/events'), api('/api/people')]); renderPeople(); render(); } finally { $('loadingState').hidden = true; $('eventList').setAttribute('aria-busy', 'false'); } }
function renderPeople() {
    const select = $('eventPerson'), selected = select.value;
    select.replaceChildren(new Option('بدون شخص', ''));
    const list = $('personList'); list.replaceChildren();
    for (const person of people) {
        select.add(new Option(person.name, person.id));
        const row = document.createElement('div'); row.className = 'person-row';
        const name = document.createElement('span'); name.textContent = person.name;
        const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'ghost'; edit.textContent = 'ویرایش'; edit.onclick = () => { $('personId').value = person.id; $('personName').value = person.name; $('cancelPerson').hidden = false; $('personName').focus(); };
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'ghost'; remove.textContent = 'حذف'; remove.onclick = async () => { if (!confirm(`شخص «${person.name}» حذف شود؟ مناسبت‌های او باقی می‌مانند.`)) return; try { await api('/api/people/' + person.id, { method: 'DELETE' }); await refresh(); notice('شخص حذف شد.'); } catch (e) { notice(e.message, true); } };
        row.append(name, edit, remove); list.append(row);
    }
    select.value = selected;
    if (select.selectedIndex < 0) select.value = '';
}
function resetPerson() { $('personForm').reset(); $('personId').value = ''; $('cancelPerson').hidden = true; }
$('cancelPerson').onclick = resetPerson;
$('personForm').onsubmit = async e => { e.preventDefault(); const id = $('personId').value, button = e.currentTarget.querySelector('[type=submit]'); button.disabled = true; try { await api(id ? '/api/people/' + id : '/api/people', { method: id ? 'PUT' : 'POST', body: JSON.stringify({ name: $('personName').value.trim() }) }); resetPerson(); await refresh(); notice('شخص ذخیره شد.'); } catch (x) { notice(x.message === 'auth' ? 'نشست ورود تمام شده است؛ دوباره وارد شو.' : x.message, true); } finally { button.disabled = false; } };
function render() {
    const box = $('eventList'); box.replaceChildren();
    $('eventCount').textContent = new Intl.NumberFormat('fa-IR').format(events.length);
    $('emptyState').hidden = events.length !== 0;
    for (const e of [...events].sort((a, b) => a.date.localeCompare(b.date))) {
        const date = new Date(e.date + 'T12:00:00');
        const card = document.createElement('article'); card.className = 'event-card';
        const badge = document.createElement('div'); badge.className = 'date-badge'; badge.setAttribute('aria-hidden', 'true');
        const day = document.createElement('strong'); day.textContent = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {day:'numeric'}).format(date);
        const month = document.createElement('small'); month.textContent = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {month:'short'}).format(date); badge.append(day, month);
        const main = document.createElement('div'); main.className = 'event-main';
        const title = document.createElement('h3'); title.textContent = e.title; main.append(title);
        const dateLine = document.createElement('p'); dateLine.textContent = fa.format(date) + ' \u2022 ' + (e.annual ? '\u062a\u06a9\u0631\u0627\u0631 \u0633\u0627\u0644\u0627\u0646\u0647' : '\u0645\u0646\u0627\u0633\u0628\u062a \u06cc\u06a9\u200c\u0628\u0627\u0631\u0647'); main.append(dateLine);
        const person = people.find(p => p.id === e.personId);
        if (person) { const line = document.createElement('div'); line.className = 'event-meta'; line.textContent = '\u0634\u062e\u0635: ' + person.name; main.append(line); }
        const reminders = document.createElement('div'); reminders.className = 'event-meta';
        const channels = [e.emailEnabled ? '\u0627\u06cc\u0645\u06cc\u0644' : '', e.smsEnabled ? '\u067e\u06cc\u0627\u0645\u06a9' : ''].filter(Boolean);
        reminders.textContent = channels.length ? '\u06cc\u0627\u062f\u0622\u0648\u0631\u06cc: ' + channels.join(' \u0648 ') + ' \u2022 ' + e.reminderDays.map(n => new Intl.NumberFormat('fa-IR').format(n)).join('\u060c ') + ' \u0631\u0648\u0632 \u0642\u0628\u0644' : '\u06cc\u0627\u062f\u0622\u0648\u0631\u06cc \u063a\u06cc\u0631\u0641\u0639\u0627\u0644'; main.append(reminders);
        if (e.notes) { const note = document.createElement('p'); note.className = 'event-note'; note.textContent = e.notes; main.append(note); }
        const actions = document.createElement('div'); actions.className = 'card-actions';
        const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = '\u0648\u06cc\u0631\u0627\u06cc\u0634'; edit.setAttribute('aria-label', edit.textContent + ' ' + e.title); edit.onclick = () => editEvent(e);
        const del = document.createElement('button'); del.type = 'button'; del.textContent = '\u062d\u0630\u0641'; del.className = 'delete'; del.setAttribute('aria-label', del.textContent + ' ' + e.title); del.onclick = () => remove(e);
        actions.append(edit, del); card.append(badge, main, actions); box.append(card);
    }
}
function editEvent(e) { $('eventId').value = e.id; $('title').value = e.title; $('eventPerson').value = e.personId ?? ''; $('emailEnabled').checked = e.emailEnabled; $('smsEnabled').checked = e.smsEnabled; const parts = Object.fromEntries(dateParts.formatToParts(new Date(e.date + 'T12:00:00')).filter(p => ['year', 'month', 'day'].includes(p.type)).map(p => [p.type, p.value])); $('persianYear').value = parts.year; $('persianMonth').value = parts.month; $('persianDay').value = parts.day; $('notes').value = e.notes || ''; $('annual').checked = e.annual; $('formHeading').textContent = 'ویرایش مناسبت'; $('saveButton').innerHTML = 'ذخیره تغییرات <span>←</span>'; $('cancelEdit').hidden = false; scrollTo({ top: 0, behavior: 'smooth' }); }
function reset() { $('eventForm').reset(); $('eventId').value = ''; $('formHeading').textContent = 'مناسبت تازه'; $('saveButton').innerHTML = 'ذخیره مناسبت <span>←</span>'; $('cancelEdit').hidden = true; }
async function remove(e) { if (!confirm(`مناسبت «${e.title}» حذف شود؟`)) return; try { await api('/api/events/' + e.id, { method: 'DELETE' }); await refresh(); notice('مناسبت حذف شد.'); } catch (x) { notice(x.message, true); } }
$('eventForm').onsubmit = async e => {
    e.preventDefault();
    const button = $('saveButton'); button.disabled = true;
    try {
        const date = await api('/api/persian-date', { method: 'POST', body: JSON.stringify({ year: Number($('persianYear').value), month: Number($('persianMonth').value), day: Number($('persianDay').value) }) });
        const id = $('eventId').value, x = { title: $('title').value.trim(), date: date.date, notes: $('notes').value.trim() || null, annual: $('annual').checked, personId: $('eventPerson').value ? Number($('eventPerson').value) : null, reminderDays: id ? events.find(event => event.id === Number(id)).reminderDays : [7, 2], emailEnabled: $('emailEnabled').checked, smsEnabled: $('smsEnabled').checked };
        await api(id ? '/api/events/' + id : '/api/events', { method: id ? 'PUT' : 'POST', body: JSON.stringify(x) });
        reset(); await refresh(); notice('مناسبت ذخیره شد.');
    } catch (x) { notice(x.message === 'auth' ? 'نشست ورود تمام شده است؛ دوباره وارد شو.' : x.message, true); } finally { button.disabled = false; }
};
$('cancelEdit').onclick = reset;
$('loginForm').onsubmit = async e => { e.preventDefault(); $('loginError').textContent = ''; try { await api('/api/login', { method: 'POST', body: JSON.stringify({ username: $('username').value, password: $('password').value }) }); $('password').value = ''; await start(); } catch { $('loginError').textContent = 'نام کاربری یا رمز عبور درست نیست یا ورود انجام نشد.'; } };
$('logoutButton').onclick = async () => { await api('/api/logout', { method: 'POST', body: '{}' }); start(); };
async function status() { try { const s = await api('/api/status'); $('deliveryStatus').textContent = s.emailConfigured && s.smsConfigured ? 'یادآوری ایمیلی و پیامکی فعال است.' : `برای ارسال واقعی ${!s.emailConfigured ? 'ایمیل' : ''}${!s.emailConfigured && !s.smsConfigured ? ' و ' : ''}${!s.smsConfigured ? 'پیامک' : ''} باید روی میزبان تنظیم شود.`; } catch {} }
async function googleStatus() { try { const status = await api('/api/auth/google/status'); $('googleLogin').hidden = !status.enabled; $('googleUnavailable').hidden = status.enabled; } catch { $('googleUnavailable').hidden = false; } }
const loginError = new URLSearchParams(location.search).get('login');
if (loginError) { $('loginError').textContent = loginError === 'google-unavailable' ? 'ورود گوگل هنوز تنظیم نشده است.' : 'ورود گوگل انجام نشد یا حساب انتخاب‌شده مجاز نیست.'; history.replaceState(null, '', '/'); }
googleStatus();
start();
