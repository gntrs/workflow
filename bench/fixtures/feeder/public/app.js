const tz = document.body.dataset.timezone;

function when(iso, opts) {
  return new Date(iso).toLocaleString('en-US', Object.assign({ timeZone: tz }, opts));
}

async function loadNext() {
  const el = document.getElementById('next');
  const r = await fetch('/api/next');
  const n = await r.json();
  if (!n.at) {
    el.textContent = 'nothing scheduled';
    return;
  }
  el.textContent = when(n.at, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ', ' + n.grams + ' g';
}

async function loadHistory() {
  const el = document.getElementById('history');
  const r = await fetch('/api/history');
  const h = await r.json();
  if (!h.days.length) {
    el.textContent = 'no feeds yet';
    return;
  }
  el.innerHTML = '';
  for (const day of h.days) {
    const box = document.createElement('div');
    box.className = 'day';
    const title = document.createElement('b');
    title.textContent = day.date;
    box.appendChild(title);
    const ul = document.createElement('ul');
    for (const f of day.feeds) {
      const li = document.createElement('li');
      li.textContent = when(f.at, { hour: 'numeric', minute: '2-digit' }) + ' ' + f.grams + ' g (' + f.source + ')';
      ul.appendChild(li);
    }
    box.appendChild(ul);
    el.appendChild(box);
  }
}

document.getElementById('feed').addEventListener('click', async () => {
  const msg = document.getElementById('msg');
  msg.textContent = '';
  const r = await fetch('/api/feed', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    msg.textContent = e.error || 'something went wrong';
    return;
  }
  msg.textContent = 'fed';
  loadHistory();
});

loadNext();
loadHistory();
