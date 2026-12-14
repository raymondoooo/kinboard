    const token = location.pathname.split('/').filter(Boolean).pop();

    function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : s; return d.innerHTML; }

    (async function () {
      // The server pre-expands recurrences into a flat, date-sorted list within
      // the family's next N days — this page is a pure renderer.
      let data;
      try {
        const res = await fetch(`/api/share/${token}/events`);
        if (!res.ok) throw new Error();
        data = await res.json();
      } catch {
        document.getElementById('agenda').innerHTML = '<p class="empty">This share link is no longer active.</p>';
        return;
      }

      const name = data.calendarName || 'Shared calendar';
      document.getElementById('tb-name').textContent = name;
      document.title = `${name} · Kinboard`;
      document.getElementById('cal-sub').textContent = `Next ${data.windowDays || 180} days`;

      const occ = data.occurrences || [];
      const agenda = document.getElementById('agenda');
      if (!occ.length) { agenda.innerHTML = '<p class="empty">No upcoming events.</p>'; return; }

      const todayStr = data.today;
      let curDay = null, dayEl = null;
      for (const ev of occ) {
        if (ev.date !== curDay) {
          curDay = ev.date;
          dayEl = document.createElement('div');
          dayEl.className = 'day';
          dayEl.dataset.date = ev.date;
          const label = new Date(ev.date + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
          const isToday = ev.date === todayStr;
          const head = document.createElement('p');
          head.className = 'day-head' + (isToday ? ' today' : '');
          if (isToday) head.id = 'today-anchor';
          head.textContent = (isToday ? 'Today · ' : '') + label;
          dayEl.appendChild(head);
          agenda.appendChild(dayEl);
        }
        const row = document.createElement('div');
        row.className = 'ev' + (ev.status ? ' cancelled' : '');
        // Color-code by the event's person (member color); fall back to the
        // neutral border when there's no assigned person/color.
        row.style.borderLeftColor = ev.color || 'var(--border)';
        const time = ev.timeLabel || 'All day';
        row.innerHTML = `
          <!-- Escaped like every other field here. timeLabel is server-built
               from a validated time today, so this isn't currently reachable —
               but this is the one public, unauthenticated page in the product,
               and it renders titles that can originate from a third-party iCal
               feed. It shouldn't be one new write path away from an injection. -->
          <span class="time">${esc(time)}</span>
          <span>
            <span class="title">${esc(ev.title)}</span>${ev.status ? `<span class="who"> · ${ev.status === 'postponed' ? 'Postponed' : 'Cancelled'}</span>` : ''}
            ${(ev.people && ev.people.length) ? `<span class="who"> · ${esc(ev.people.join(', '))}</span>` : ''}
            ${ev.location ? `<span class="loc">📍 ${esc(ev.location)}</span>` : ''}
          </span>`;
        dayEl.appendChild(row);
      }

      setUpPrint(name, todayStr || occ[0].date, occ[occ.length - 1].date);

      // "Today" button jumps back to today's section after browsing ahead.
      const anchor = document.getElementById('today-anchor');
      const todayBtn = document.getElementById('today-btn');
      if (anchor) {
        todayBtn.style.display = '';
        todayBtn.addEventListener('click', () => anchor.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      }
    })();

    // Print the next 1–6 months. Days past the cutoff are hidden only while
    // printing; Ctrl+P without the button prints everything shown.
    function setUpPrint(name, from, lastDate) {
      const ctl = document.getElementById('print-ctl');
      const pick = document.getElementById('print-months');
      ctl.style.display = '';
      try { const saved = localStorage.getItem('kb-print-months'); if (saved) pick.value = saved; } catch {}
      document.getElementById('print-title').textContent = name;

      const fmt = (d) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
      const setRange = (to) => { document.getElementById('print-range').textContent = `${fmt(from)} – ${fmt(to)}`; };
      setRange(lastDate);

      document.getElementById('print-btn').addEventListener('click', () => {
        const months = Number(pick.value) || 1;
        try { localStorage.setItem('kb-print-months', String(months)); } catch {}
        // Up to, not including, the same day N months on: Dec 4 → Jan 3.
        const end = new Date(from + 'T12:00:00');
        end.setMonth(end.getMonth() + months);
        end.setDate(end.getDate() - 1);
        const endStr = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
        document.querySelectorAll('.day').forEach((el) => {
          el.classList.toggle('not-printed', el.dataset.date > endStr);
        });
        setRange(endStr < lastDate ? endStr : lastDate);
        window.print();
      });
      window.addEventListener('afterprint', () => {
        document.querySelectorAll('.day.not-printed').forEach((el) => el.classList.remove('not-printed'));
        setRange(lastDate);
      });
    }
