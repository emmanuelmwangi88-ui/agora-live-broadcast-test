(() => {
  const $ = (s) => document.querySelector(s);

  // icons
  $('#logo').innerHTML = icon('logo');
  $('#f1').innerHTML = icon('video') + ' HD video calls';
  $('#f2').innerHTML = icon('board') + ' Live whiteboard';
  $('#f3').innerHTML = icon('zap') + ' 3G Lite mode';
  $('#f4').innerHTML = icon('note') + ' Notes and summary';
  $('#m1').innerHTML = icon('video') + ' 1-on-1';
  $('#m2').innerHTML = icon('users') + ' Group';

  // remember the name between visits
  const saved = localStorage.getItem('tc_name');
  if (saved) $('#cName').value = saved;

  $('#createForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#createBtn');
    const err = $('#createErr');
    err.textContent = '';
    btn.disabled = true;
    try {
      const name = $('#cName').value.trim();
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: $('#cTitle').value,
          topic: $('#cTopic').value,
          mode: document.querySelector('input[name=mode]:checked').value
        })
      });
      if (!res.ok) throw new Error('Could not create the session. Please try again.');
      const data = await res.json();
      localStorage.setItem('tc_name', name);
      // The host key marks this browser as the tutor for this room.
      localStorage.setItem('tc_host_' + data.room.id, data.hostKey);
      location.href = '/room.html?r=' + encodeURIComponent(data.room.id);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });

  $('#joinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = $('#jCode').value.trim();
    let id = raw;
    try { id = new URL(raw).searchParams.get('r') || raw; } catch { /* not a URL */ }
    id = id.replace(/[^a-z0-9]/gi, '');
    if (!id) { $('#joinErr').textContent = 'That does not look like a valid link or code.'; return; }
    location.href = '/room.html?r=' + encodeURIComponent(id);
  });
})();
