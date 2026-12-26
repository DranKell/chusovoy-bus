/**
 * BusSchedule Interactive Application
 * Search, Nearest Trip Calculation, Favorites, Direction Switcher
 */

(function () {
  'use strict';

  // Сезонные маршруты видны на сайте только за 2 недели до начала сезона
  // и 1 день после его окончания:
  //   3К/9К (кладбище, 30-31 мая)  -> видны 16.05 – 01.06
  //   №13 (сад Березка, 01.05–30.09) -> виден 17.04 – 01.10
  function isSeasonalRouteVisible(route) {
    const s = route.season;
    if (!s) return true; // нет сезонных дат — показываем всегда
    const now = new Date();
    const year = now.getFullYear();
    const today = new Date(year, now.getMonth(), now.getDate());
    const start = new Date(year, (s.startMonth || s.month) - 1, s.startDay);
    start.setDate(start.getDate() - 14);
    if (s.endDay) {
      const end = new Date(year, (s.endMonth || s.month) - 1, s.endDay);
      end.setDate(end.getDate() + 1);
      return today >= start && today <= end;
    }
    return today >= start; // дата запуска без конца сезона
  }

  // Global State
  let allRoutes = (window.SCHEDULE_DATA || []).filter(isSeasonalRouteVisible);
  let favorites = JSON.parse(localStorage.getItem('fav_bus_routes') || '[]');
  let currentFilter = 'all'; // all, today, urban, suburban, fav
  let searchQuery = '';
  let activeModalRoute = null;
  let activeModalSectionIdx = 0;
  let selectedSchemeRoute = 'none'; // 'none' (clean map), 'all', or specific route number like '3', '6'

  // DOM Elements
  const routesGrid = document.getElementById('routesGrid');
  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const filterPills = document.querySelectorAll('.pill-btn');
  const themeToggleBtn = document.getElementById('themeToggleBtn');
  const liveClockEl = document.getElementById('liveClock');
  const busMascot = document.getElementById('busMascot');
  const honkTooltip = document.getElementById('honkTooltip');

  // Scheme Modal Elements
  const schemeRouteTilesContainer = document.getElementById('schemeRouteTiles');
  const schemeActiveRouteInfo = document.getElementById('schemeActiveRouteInfo');
  const schemeFilterAllBtn = document.getElementById('schemeFilterAll');
  const schemeFilterNoneBtn = document.getElementById('schemeFilterNone');
  const schemeFilterNorthBtn = document.getElementById('schemeFilterNorth');
  const schemeFilterWestBtn = document.getElementById('schemeFilterWest');
  const schemeMapViewport = document.querySelector('.scheme-map-viewport');
  const schemeCabinHud = document.getElementById('schemeCabinHud');
  const schemeCabinRoute = document.getElementById('schemeCabinRoute');
  const schemeCabinSub = document.getElementById('schemeCabinSub');
  const schemeCabinExitBtn = document.getElementById('schemeCabinExitBtn');

  // Modal Elements
  const modalBackdrop = document.getElementById('modalBackdrop');
  const modalCloseBtn = document.getElementById('modalCloseBtn');
  const modalRouteNum = document.getElementById('modalRouteNum');
  const modalRouteName = document.getElementById('modalRouteName');
  const modalRouteStreets = document.getElementById('modalRouteStreets');
  const modalTabs = document.getElementById('modalTabs');
  const modalTableContainer = document.getElementById('modalTableContainer');
  const modalNextBanner = document.getElementById('modalNextBanner');

  // Time & Day Helper functions
  function getNow() {
    return new Date();
  }

  function isWeekend(date = new Date()) {
    const day = date.getDay();
    return day === 0 || day === 6; // Sun = 0, Sat = 6
  }

  function formatTime(date) {
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }

  function updateClock() {
    if (liveClockEl) {
      liveClockEl.innerHTML = `<span class="pulse-dot"></span> ${formatTime(getNow())}`;
    }
  }

  // Parses 'HH:MM' string to Date object for today
  function parseTimeToToday(timeStr) {
    if (!timeStr) return null;
    const parts = timeStr.split(':');
    if (parts.length !== 2) return null;
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (isNaN(h) || isNaN(m)) return null;

    const now = getNow();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0);
    return d;
  }

  // Collect trip status for a route:
  //   onRoute - trips already started today and still en route (по расписанию)
  //   next    - ближайшие будущие отправления (до 2)
  function getTripStatus(route) {
    const now = getNow();
    const weekendToday = isWeekend(now);
    const onRoute = [];
    const upcoming = [];

    route.sections.forEach(sec => {
      // Check if section matches today
      if (sec.type === 'weekday' && weekendToday) return;
      if (sec.type === 'weekend' && !weekendToday) return;

      sec.schedule.forEach((trip, tripIdx) => {
        // Trip starts at first scheduled stop, ends at last stop with a time
        let startObj = null;
        let endObj = null;
        sec.stops.forEach(stop => {
          const tObj = trip[stop];
          if (!tObj || !tObj.time) return;
          if (!startObj) startObj = tObj;
          endObj = tObj;
        });
        if (!startObj || !startObj.time) return;

        // If note restricts day (e.g., 'Сб.', 'Пн.-Пт.')
        if (startObj.note) {
          const note = startObj.note.toLowerCase();
          if (note.includes('сб') && now.getDay() !== 6) return;
          if (note.includes('вс') && now.getDay() !== 0) return;
          if (note.includes('пн.-пт.') && weekendToday) return;
        }

        const startDate = parseTimeToToday(startObj.time);
        if (!startDate) return;

        const diffMs = startDate.getTime() - now.getTime();
        const info = {
          time: startObj.time,
          stop: sec.stops[0],
          diffMinutes: Math.round(diffMs / 60000),
          note: startObj.note,
          sectionTitle: sec.title,
          tripIdx: tripIdx
        };

        if (diffMs > 0) {
          // Future departure
          upcoming.push(info);
        } else if (endObj && endObj.time) {
          // Started earlier: is it still on the route (по расписанию)?
          const endDate = parseTimeToToday(endObj.time);
          if (endDate && endDate.getTime() > now.getTime()) {
            info.inTransit = true;
            info.endTime = endObj.time;
            info.remainingMinutes = Math.round((endDate.getTime() - now.getTime()) / 60000);
            onRoute.push(info);
          }
        }
      });
    });

    upcoming.sort((a, b) => a.diffMinutes - b.diffMinutes);
    return {
      onRoute: onRoute,
      next: upcoming.slice(0, 2)
    };
  }

  // Calculate nearest departure for a route (compat wrapper)
  function getNextDeparture(route) {
    return getTripStatus(route).next[0] || null;
  }

  // Estimate total buses assigned to a route:
  // максимальное число ОДНОВРЕМЕННО идущих рейсов за день по расписанию
  function estimateFleet(route) {
    const events = [];
    let tripsCounted = 0;

    route.sections.forEach(sec => {
      sec.schedule.forEach(trip => {
        let startObj = null;
        let endObj = null;
        sec.stops.forEach(stop => {
          const tObj = trip[stop];
          if (!tObj || !tObj.time) return;
          if (!startObj) startObj = tObj;
          endObj = tObj;
        });
        if (!startObj || !startObj.time || !endObj || !endObj.time) return;

        const startDate = parseTimeToToday(startObj.time);
        const endDate = parseTimeToToday(endObj.time);
        if (!startDate || !endDate || endDate <= startDate) return;

        events.push({ t: startDate.getTime(), d: 1 });
        events.push({ t: endDate.getTime(), d: -1 });
        tripsCounted++;
      });
    });

    if (!tripsCounted) return 0;

    // Sweep line: старты в моменте t должны учитываться раньше финишей
    events.sort((a, b) => a.t - b.t || b.d - a.d);

    let current = 0;
    let maxOverlap = 0;
    events.forEach(ev => {
      current += ev.d;
      if (current > maxOverlap) maxOverlap = current;
    });

    return maxOverlap;
  }

  // Update Realistic Electronic LED Board (Общее информационное табло Чусового)
  function updateLedScoreboard() {
    const ledTrackEl = document.getElementById('ledTickerText');
    if (!ledTrackEl) return;

    // Pleasant informational ticker with enterprise info, address, phones, and passenger wish
    ledTrackEl.textContent = 'МУП «ЧУСОВСКОЕ АТП» • ПАССАЖИРСКИЕ ПЕРЕВОЗКИ ЧУСОВСКОГО ГОРОДСКОГО ОКРУГА • АДРЕС: Г. ЧУСОВОЙ, УЛ. ЮЖНАЯ, 10-А • ДИСПЕТЧЕР: +7 (34256) 5-15-40, 5-18-80 • СПРАВОЧНАЯ: +7 (34256) 4-22-25 • АКТУАЛЬНОЕ ОНЛАЙН-РАСПИСАНИЕ И ИНТЕРАКТИВНАЯ КАРТА МАРШРУТОВ • УДАЧНОЙ ДОРОГИ, СЧАСТЛИВОГО ПУТИ И ПРИЯТНЫХ ПОЕЗДОК!';
  }

  // Update Route Specific LED Board in Modal Dialog (Табло конкретного автобуса)
  function updateModalLedBoard(route, activeSection) {
    const modalLedNum = document.getElementById('modalLedRouteNum');
    const modalLedTrack = document.getElementById('modalLedTickerText');
    if (!modalLedNum || !modalLedTrack || !route) return;

    modalLedNum.textContent = `№ ${route.number}`;

    const stops = (activeSection && activeSection.stops && activeSection.stops.length > 0)
      ? activeSection.stops
      : (route.sections[0]?.stops || []);

    const startStop = stops[0] || '';
    const endStop = stops[stops.length - 1] || '';
    const viaText = route.streets ? ` • ЧЕРЕЗ: ${route.streets.toUpperCase()}` : '';

    let text = '';
    if (startStop && endStop) {
      text = `[ ${startStop.toUpperCase()} ➔ ${endStop.toUpperCase()} ]${viaText} • ПОЛНЫЙ МАРШРУТ: ${stops.join(' ➔ ').toUpperCase()} • `;
    } else {
      text = `${route.name.toUpperCase()}${viaText} • `;
    }

    modalLedTrack.textContent = text;
  }

  // Theme Management
  function getPreferredTheme() {
    const stored = localStorage.getItem('bus_theme');
    if (stored) return stored;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(theme, animateHeadlights = false) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('bus_theme', theme);
    if (themeToggleBtn) {
      themeToggleBtn.innerHTML = theme === 'dark' ? '☀️' : '🌙';
      themeToggleBtn.setAttribute('title', theme === 'dark' ? 'Включить дневную тему' : 'Включить ночную тему');
    }

    // Keep the 3D vector map in sync if it has already been created
    syncSchemeMapTheme(theme);

    // Manage recurring headlights blink in dark theme
    if (theme === 'dark') {
      if (animateHeadlights) {
        triggerHeadlightsBlink();
      }
      scheduleNextHeadlightsBlink();
    } else {
      clearTimeout(headlightsTimer);
      if (busMascot) busMascot.classList.remove('headlights-blinking');
    }
  }

  let headlightsTimer = null;

  function triggerHeadlightsBlink() {
    if (!busMascot) return;
    busMascot.classList.remove('headlights-blinking');
    void busMascot.offsetWidth; // force DOM reflow
    busMascot.classList.add('headlights-blinking');
    setTimeout(() => {
      if (busMascot) busMascot.classList.remove('headlights-blinking');
    }, 1900);
  }

  function scheduleNextHeadlightsBlink() {
    clearTimeout(headlightsTimer);
    const currentTheme = document.documentElement.getAttribute('data-theme');
    if (currentTheme !== 'dark') return;

    // Random delay: rnd * 60 seconds (min 8s, max 60s so it's lively and clearly visible)
    const randomSec = Math.max(8, Math.round(Math.random() * 60));
    headlightsTimer = setTimeout(() => {
      const nowTheme = document.documentElement.getAttribute('data-theme');
      if (nowTheme === 'dark') {
        triggerHeadlightsBlink();
        scheduleNextHeadlightsBlink(); // loop forever while in dark theme
      }
    }, randomSec * 1000);
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
  }

  // Sound / Mascot Easter Egg
  function honkHorn() {
    if (honkTooltip) {
      honkTooltip.classList.add('show');
      setTimeout(() => honkTooltip.classList.remove('show'), 900);
    }

    // Gentle web audio beep
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(420, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(360, ctx.currentTime + 0.15);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.18);
      }
    } catch (e) {
      // Audio not supported or allowed
    }
  }

  // Favorites Management
  function toggleFavorite(num, e) {
    if (e) e.stopPropagation();
    const idx = favorites.indexOf(num);
    if (idx > -1) {
      favorites.splice(idx, 1);
    } else {
      favorites.push(num);
    }
    localStorage.setItem('fav_bus_routes', JSON.stringify(favorites));
    renderRoutes();
  }

  // Rendering Route Cards
  function renderRoutes() {
    if (!routesGrid) return;

    let filtered = allRoutes.filter(route => {
      // Search filter
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        const numMatch = route.number.toLowerCase().includes(q);
        const nameMatch = route.name.toLowerCase().includes(q);
        const streetsMatch = (route.streets || '').toLowerCase().includes(q);
        const stopMatch = route.sections.some(s => s.stops.some(st => st.toLowerCase().includes(q)));
        if (!numMatch && !nameMatch && !streetsMatch && !stopMatch) return false;
      }

      // Category / Pill filter
      if (currentFilter === 'fav') {
        return favorites.includes(route.number);
      }
      if (currentFilter === 'urban') {
        return route.category === 'urban';
      }
      if (currentFilter === 'suburban') {
        return route.category === 'suburban';
      }
      if (currentFilter === 'today') {
        const weekend = isWeekend();
        return route.sections.some(sec => {
          if (sec.type === 'weekday' && weekend) return false;
          if (sec.type === 'weekend' && !weekend) return false;
          return true;
        });
      }

      return true;
    });

    if (filtered.length === 0) {
      routesGrid.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🚏</div>
          <div class="empty-title">Маршруты не найдены</div>
          <div class="empty-desc">Попробуйте изменить поисковый запрос или выбрать другой фильтр</div>
        </div>
      `;
      return;
    }

    let html = '';
    filtered.forEach(route => {
      const isFav = favorites.includes(route.number);
      const isSuburban = route.category === 'suburban';
      const tripStatus = getTripStatus(route);
      const nextBus = tripStatus.next[0] || null;

      let nextBusHtml = '';
      if (tripStatus.onRoute.length > 0) {
        // Автобус(ы), который уже выехал с конечной и ещё на линии (по расписанию)
        tripStatus.onRoute.forEach(onTrip => {
          nextBusHtml += `
          <div class="next-bus-indicator has-bus on-route">
            <span>🚌</span>
            <span class="next-time-value">${onTrip.time}</span>
            <span style="font-size:0.75rem;opacity:0.85;">в пути${onTrip.endTime ? `, до конечной ~${onTrip.endTime}` : ''}</span>
          </div>
        `;
        });
      }
      if (nextBus) {
        let diffStr = '';
        if (nextBus.diffMinutes < 60) {
          diffStr = `через ${nextBus.diffMinutes} мин`;
        } else {
          const h = Math.floor(nextBus.diffMinutes / 60);
          const m = nextBus.diffMinutes % 60;
          diffStr = `через ${h} ч ${m} мин`;
        }
        nextBusHtml += `
          <div class="next-bus-indicator has-bus" title="Отправление: ${nextBus.stop}">
            <span>⏰ Рейс в</span>
            <span class="next-time-value">${nextBus.time}</span>
            <span style="font-size:0.75rem;opacity:0.85;">(${diffStr})</span>
          </div>
        `;
      }
      if (!nextBus && tripStatus.onRoute.length === 0) {
        nextBusHtml = `
          <div class="next-bus-indicator">
            <span>🌙 Рейсов нет</span>
          </div>
        `;
      }

      // Оценка парка маршрута по расписанию
      const fleetEstimate = estimateFleet(route);
      const onRouteCount = tripStatus.onRoute.length;
      let busCountTagHtml = '';
      if (onRouteCount > 0) {
        busCountTagHtml = `
          <span class="tag tag-onroute" title="Сейчас на линии по расписанию: ${onRouteCount}. За день на маршруте задействовано до ${fleetEstimate} автобусов (максимальное число одновременных рейсов).">
            🚌 ${onRouteCount} на линии
          </span>
        `;
      }

      html += `
        <div class="route-card" data-route-num="${route.number}">
          <div>
            <div class="card-top">
              <div class="badge-route-number">№ ${route.number}</div>
              <div class="card-tags">
                <span class="tag ${isSuburban ? 'tag-suburban' : 'tag-urban'}">
                  ${isSuburban ? 'Пригород' : 'Городской'}
                </span>
                ${busCountTagHtml}
                <button class="fav-btn ${isFav ? 'is-fav' : ''}" data-fav-num="${route.number}" title="${isFav ? 'Удалить из избранного' : 'Добавить в избранное'}">
                  ${isFav ? '★' : '☆'}
                </button>
              </div>
            </div>

            <div class="card-body">
              <div class="route-destination">${route.name}</div>
              ${route.streets ? `<div class="route-via"><strong>Через:</strong> ${route.streets}</div>` : ''}
            </div>
          </div>

          <div class="card-footer">
            <div class="next-bus-stack">${nextBusHtml}</div>
            <span class="view-schedule-link">Расписание →</span>
          </div>
        </div>
      `;
    });

    routesGrid.innerHTML = html;

    // Attach click listeners to cards
    routesGrid.querySelectorAll('.route-card').forEach(card => {
      card.addEventListener('click', () => {
        const num = card.getAttribute('data-route-num');
        const route = allRoutes.find(r => r.number === num);
        if (route) openModal(route);
      });
    });

    // Attach click listeners to favorite buttons
    routesGrid.querySelectorAll('.fav-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const num = btn.getAttribute('data-fav-num');
        toggleFavorite(num, e);
      });
    });
  }

  // Modal Handling
  function openModal(route) {
    activeModalRoute = route;
    activeModalSectionIdx = 0;

    modalRouteNum.textContent = `№ ${route.number}`;
    modalRouteName.textContent = route.name;
    modalRouteStreets.textContent = route.streets ? `Через: ${route.streets}` : '';

    renderModalSections();

    modalBackdrop.classList.add('open');
    document.body.style.overflow = 'hidden';
  }

  function closeModal() {
    modalBackdrop.classList.remove('open');
    document.body.style.overflow = '';
    activeModalRoute = null;
  }

  function renderModalSections() {
    if (!activeModalRoute) return;

    const sections = activeModalRoute.sections;

    // Highlight next bus banner
    const tripStatus = getTripStatus(activeModalRoute);
    const nextBus = tripStatus.next[0] || null;
    let bannerHtml = '';
    if (tripStatus.onRoute.length > 0) {
      tripStatus.onRoute.forEach(onTrip => {
        bannerHtml += `
        <span>🚌 <strong>${onTrip.time}</strong> уже в пути${onTrip.endTime ? `, завершение ~${onTrip.endTime}` : ''}</span>
      `;
      });
    }
    if (nextBus) {
      bannerHtml += `
        <span>⏰ <strong>Ближайший рейс:</strong> ${nextBus.time} (${nextBus.stop})</span>
        <span>отправление через ${nextBus.diffMinutes} мин</span>
      `;
    }
    if (bannerHtml) {
      modalNextBanner.innerHTML = bannerHtml;
      modalNextBanner.style.display = 'flex';
    } else {
      modalNextBanner.style.display = 'none';
    }

    // Render Tabs if more than 1 section
    if (sections.length > 1) {
      modalTabs.style.display = 'flex';
      modalTabs.innerHTML = sections.map((sec, idx) => `
        <button class="modal-tab-btn ${idx === activeModalSectionIdx ? 'active' : ''}" data-idx="${idx}">
          ${sec.title}
        </button>
      `).join('');

      modalTabs.querySelectorAll('.modal-tab-btn').forEach(tab => {
        tab.addEventListener('click', () => {
          activeModalSectionIdx = parseInt(tab.getAttribute('data-idx'), 10);
          renderModalSections();
        });
      });
    } else {
      modalTabs.style.display = 'none';
    }

    // Render Active Section Table
    const activeSec = sections[activeModalSectionIdx] || sections[0];

    // Update Route LED Marquee Display
    updateModalLedBoard(activeModalRoute, activeSec);

    if (!activeSec || !activeSec.schedule || activeSec.schedule.length === 0) {
      modalTableContainer.innerHTML = '<p style="text-align:center;color:var(--text-muted);padding:2rem;">Нет данных расписания</p>';
      return;
    }

    const stops = activeSec.stops;
    let tableHtml = `
      <div class="table-responsive">
        <table class="schedule-table">
          <thead>
            <tr>
              <th style="width: 48px; text-align:center;">#</th>
              ${stops.map((s, idx) => {
                const isTerminal = idx === 0 || idx === stops.length - 1;
                const dotClass = isTerminal ? 'stop-marker-dot terminal' : 'stop-marker-dot station';
                const dotTitle = isTerminal ? 'Конечная остановка' : 'Промежуточная остановка';
                return `<th><span class="${dotClass}" title="${dotTitle}"></span>${s}</th>`;
              }).join('')}
            </tr>
          </thead>
          <tbody>
    `;

    const now = getNow();
    let nearestTripRowIdx = -1;
    let minDiff = Infinity;

    // Check if this section contains the next trip
    activeSec.schedule.forEach((trip, rIdx) => {
      const firstStop = stops[0];
      const tObj = trip[firstStop];
      if (tObj && tObj.time) {
        const d = parseTimeToToday(tObj.time);
        if (d) {
          const diff = d.getTime() - now.getTime();
          if (diff > 0 && diff < minDiff) {
            minDiff = diff;
            nearestTripRowIdx = rIdx;
          }
        }
      }
    });

    activeSec.schedule.forEach((trip, rIdx) => {
      const isNextRow = rIdx === nearestTripRowIdx;
      tableHtml += `<tr class="${isNextRow ? 'next-trip-row' : ''}">`;
      tableHtml += `<td style="text-align:center;color:var(--text-muted);font-size:0.8rem;">${rIdx + 1}</td>`;

      stops.forEach(s => {
        const tObj = trip[s];
        if (tObj && tObj.time) {
          tableHtml += `
            <td>
              <div class="cell-time">
                <span>${tObj.time}</span>
                ${tObj.note ? `<span class="trip-note">${tObj.note}</span>` : ''}
              </div>
            </td>
          `;
        } else {
          tableHtml += `<td><span style="color:var(--text-faint);">—</span></td>`;
        }
      });

      tableHtml += `</tr>`;
    });

    tableHtml += `
          </tbody>
        </table>
      </div>
    `;

    modalTableContainer.innerHTML = tableHtml;

    // Auto-scroll to next row if exists
    setTimeout(() => {
      const nextRowEl = modalTableContainer.querySelector('.next-trip-row');
      if (nextRowEl) {
        nextRowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 100);
  }

  // Event Listeners
  function setupEventListeners() {
    // Theme
    if (themeToggleBtn) {
      themeToggleBtn.addEventListener('click', toggleTheme);
    }

    // Bus Mascot Honk
    if (busMascot) {
      busMascot.addEventListener('click', honkHorn);
    }

    // Search Input
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value.trim();
        if (clearSearchBtn) {
          clearSearchBtn.classList.toggle('active', searchQuery.length > 0);
        }
        renderRoutes();
      });
    }

    if (clearSearchBtn) {
      clearSearchBtn.addEventListener('click', () => {
        searchInput.value = '';
        searchQuery = '';
        clearSearchBtn.classList.remove('active');
        renderRoutes();
        searchInput.focus();
      });
    }

    // Filter Pills
    filterPills.forEach(pill => {
      pill.addEventListener('click', () => {
        filterPills.forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        currentFilter = pill.getAttribute('data-filter');
        renderRoutes();
      });
    });

    // Scheme Modal Handlers
    const openSchemeBtn = document.getElementById('openSchemeBtn');
    const floatingSchemeBtn = document.getElementById('floatingSchemeBtn');
    const schemeModalBackdrop = document.getElementById('schemeModalBackdrop');
    const schemeCloseBtn = document.getElementById('schemeCloseBtn');
    const schemeImage = document.getElementById('schemeImage');

    function openSchemeModal() {
      if (schemeModalBackdrop) {
        schemeModalBackdrop.classList.add('open');
        document.body.style.overflow = 'hidden';
        schemeMapNeedsFitOnStyleLoad = true;
        setTimeout(() => {
          initSchemeMap();
          syncSchemeMapTheme(getCurrentTheme());
          if (schemeMap) {
            schemeMap.resize();
          }
          renderSchemeRouteTiles();
          // By default, activate Route 6 if nothing selected
          if (selectedSchemeRoute === 'none' || selectedSchemeRoute === 'all') {
            setSchemeActiveRoute('6');
          } else {
            setSchemeActiveRoute(selectedSchemeRoute);
          }
        }, 100);
        // The sheet animates in, so re-measure the MapLibre viewport once it has settled
        setTimeout(() => {
          if (schemeMap) schemeMap.resize();
        }, 360);
      }
    }

    function closeSchemeModal() {
      if (busFollow) {
        exitCabinView('modal-close');
      }
      if (schemeModalBackdrop) {
        schemeModalBackdrop.classList.remove('open');
        document.body.style.overflow = '';
      }
      if (schemeImage) {
        schemeImage.classList.remove('zoomed');
      }
    }

    if (openSchemeBtn) {
      openSchemeBtn.addEventListener('click', openSchemeModal);
    }
    if (floatingSchemeBtn) {
      floatingSchemeBtn.addEventListener('click', openSchemeModal);
    }
    if (schemeCloseBtn) {
      schemeCloseBtn.addEventListener('click', closeSchemeModal);
    }
    if (schemeModalBackdrop) {
      schemeModalBackdrop.addEventListener('click', (e) => {
        if (e.target === schemeModalBackdrop) closeSchemeModal();
      });
    }

    // Exit the 3D "from the bus cabin" follow mode
    if (schemeCabinExitBtn) {
      schemeCabinExitBtn.addEventListener('click', () => {
        exitCabinView('button');
      });
    }

    // Filter all / none / branches toolbar buttons
    if (schemeFilterAllBtn) {
      schemeFilterAllBtn.addEventListener('click', () => {
        setSchemeActiveRoute('all');
      });
    }
    if (schemeFilterNoneBtn) {
      schemeFilterNoneBtn.addEventListener('click', () => {
        setSchemeActiveRoute('none');
      });
    }
    if (schemeFilterNorthBtn) {
      schemeFilterNorthBtn.addEventListener('click', () => {
        setSchemeActiveRoute('branch_northern');
      });
    }
    if (schemeFilterWestBtn) {
      schemeFilterWestBtn.addEventListener('click', () => {
        setSchemeActiveRoute('branch_western');
      });
    }

    const schemeMapContainer = document.getElementById('schemeMapContainer');

    function toggleSchemeZoom() {
      if (schemeMapContainer) {
        schemeMapContainer.classList.toggle('zoomed');
      }
    }

    if (schemeImage) {
      schemeImage.addEventListener('click', toggleSchemeZoom);
    }



    // Modal Close
    if (modalCloseBtn) {
      modalCloseBtn.addEventListener('click', closeModal);
    }
    if (modalBackdrop) {
      modalBackdrop.addEventListener('click', (e) => {
        if (e.target === modalBackdrop) closeModal();
      });
    }

    // Keyboard ESC: first leaves the 3D cabin-view, otherwise closes open dialogs
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (busFollow) {
          e.preventDefault();
          exitCabinView('escape');
          return;
        }
        if (modalBackdrop && modalBackdrop.classList.contains('open')) closeModal();
        if (schemeModalBackdrop && schemeModalBackdrop.classList.contains('open')) closeSchemeModal();
      }
    });

    // Clock ticker and live radar update
    setInterval(() => {
      updateClock();
      updateLedScoreboard();
    }, 5000);

    // High-resolution live radar update (1000ms for smooth GPS-like animation)
    setInterval(() => {
      updateLiveMapRadar();
    }, 1000);
  }

  // ==========================================================================
  // MEGA-ULTRA DYNAMIC RADAR: Theoretical Bus Positions on Chusovoy Scheme Map
  // Real-time GPS-simulated movement along exact street polylines & bridge!
  // ==========================================================================

  // Map nodes normalized percentages (X%, Y%) calibrated precisely on vector city map (1600x1000)
  const MAP_STOPS_COORDS = {
    // Old Town / Left Bank (West)
    "ул.Революционная": { x: 6.88, y: 33.0 },
    "магазин «БРАВО»": { x: 10.62, y: 32.0 },
    "Церковь": { x: 12.5, y: 38.0 },
    "Поликлиника": { x: 19.38, y: 35.0 },
    "Горбольница": { x: 18.12, y: 45.0 },
    "ул.Переездная": { x: 15.0, y: 42.0 },
    "КДЦ": { x: 20.62, y: 40.0 },
    "Администрация": { x: 25.62, y: 35.0 },
    "Дом спорта": { x: 33.75, y: 35.0 },
    "Автостанция": { x: 31.87, y: 41.0 },
    "АС Чусовой": { x: 31.87, y: 41.0 },
    "пл.ЧМЗ": { x: 33.12, y: 44.0 },
    "ПлощадьЧМЗ": { x: 33.12, y: 44.0 },
    "Французская": { x: 39.38, y: 48.0 },
    "ул.Южная": { x: 25.62, y: 44.0 },
    "ул.Коммунальная": { x: 27.5, y: 51.0 },
    "РМЗ": { x: 21.88, y: 54.0 },
    "ул.Сплавщиков": { x: 6.88, y: 61.0 },
    "Сплавщиков": { x: 6.88, y: 61.0 },
    "ул.Черноморская": { x: 11.88, y: 61.5 },
    "ул.Каспийская": { x: 11.88, y: 65.0 },
    "ул.Вильвенская": { x: 11.88, y: 69.0 },
    "Молокозавод": { x: 14.38, y: 69.5 },
    "Кладбище": { x: 18.12, y: 26.0 },

    // Bridge
    "Мост_Левый": { x: 44.38, y: 52.5 },
    "Мост_Правый": { x: 51.88, y: 55.5 },

    // North Road (Вокзал, Архиповка, Такман)
    "ДКЖ": { x: 42.5, y: 31.0 },
    "ул.Матросова": { x: 48.12, y: 27.5 },
    "ж/д вокзал": { x: 53.12, y: 24.0 },
    "Ж.Д. Вокзал": { x: 53.12, y: 24.0 },
    "ПЧ-16": { x: 59.38, y: 22.5 },
    "п.Архиповка": { x: 64.38, y: 22.5 },
    "Архиповка": { x: 64.38, y: 22.5 },
    "ГЛК Такман": { x: 73.75, y: 16.0 },

    // New Town / Right Bank (East)
    "пл.Металлургов": { x: 71.25, y: 43.5 },
    "ул.Луначарского": { x: 76.25, y: 42.5 },
    "ул.Парковая": { x: 79.38, y: 42.5 },
    "ул.Севастопольская": { x: 83.12, y: 45.5 },
    "ул.Победы": { x: 76.25, y: 48.5 },
    "ул.Пермская": { x: 79.38, y: 51.5 },
    "Юбилейная": { x: 76.88, y: 54.0 },
    "Школа №13": { x: 84.38, y: 56.0 },
    "школа 13": { x: 84.38, y: 56.0 },
    "ул.Чайковского": { x: 76.25, y: 58.0 },
    "ул.Сивкова": { x: 84.38, y: 64.5 },
    "Преображенска": { x: 82.5, y: 73.0 },
    "Ротонда": { x: 73.12, y: 71.0 },
    "ул.Мира": { x: 68.12, y: 68.0 },
    "Техникум": { x: 63.44, y: 60.0 },
    "ул.Юности": { x: 68.12, y: 60.0 },
    "ул.Чкалова": { x: 58.44, y: 53.5 },
    "пер.Чунжинский": { x: 59.38, y: 48.5 },
    "пер.Краснофлотский": { x: 59.38, y: 44.5 },
    "пер.Кольцова": { x: 61.88, y: 36.5 },
    "к/с Горняк": { x: 70.0, y: 37.5 },
    "ул.Кирова": { x: 65.0, y: 34.5 },

    // South East (Коммунистическая, Кошково)
    "50лет ВЛКСМ": { x: 61.88, y: 72.5 },
    "Спорткомплекс": { x: 68.12, y: 83.0 },
    "ул.Коммунистическая": { x: 63.44, y: 83.0 },
    "Закурье": { x: 54.37, y: 77.0 },
    "п.Совхозный": { x: 54.37, y: 77.0 },
    "п.Кошково": { x: 55.62, y: 85.0 },
    "Кошково": { x: 55.62, y: 85.0 },
    "Мелькомбинат": { x: 55.62, y: 85.0 }
  };

  // Route paths definition: strictly follow road lines and Cross the Bridge!
  // Defined from canonical Start Stop to End Stop
  const ROUTE_PATHS = {
    // 1: пл.ЧМЗ ➔ Мост ➔ Закурье (п.Совхозный)
    "1": ["пл.ЧМЗ", "Французская", "Мост_Левый", "Мост_Правый", "ул.Чкалова", "50лет ВЛКСМ", "Закурье"],

    // 3: Школа 13 ➔ ул.Мира ➔ пл.Металлургов ➔ Мост ➔ пл.ЧМЗ ➔ Поликлиника ➔ Горбольница
    "3": ["Школа №13", "ул.Сивкова", "Преображенска", "Ротонда", "ул.Мира", "Юбилейная", "пл.Металлургов", "ул.Чкалова", "Мост_Правый", "Мост_Левый", "Французская", "пл.ЧМЗ", "КДЦ", "Поликлиника", "Горбольница"],

    // 4: ул.Кирова ➔ Чкалова ➔ пл.ЧМЗ ➔ ДКЖ ➔ Вокзал ➔ Архиповка
    "4": ["ул.Кирова", "к/с Горняк", "ул.Луначарского", "пл.Металлургов", "ул.Чкалова", "Мост_Правый", "Мост_Левый", "Французская", "пл.ЧМЗ", "Дом спорта", "ДКЖ", "ул.Матросова", "ж/д вокзал", "ПЧ-16", "п.Архиповка"],

    // 5: Школа 13 ➔ пл.Металлургов ➔ Мост ➔ пл.ЧМЗ ➔ РМЗ ➔ Сплавщиков
    "5": ["Школа №13", "ул.Чайковского", "Юбилейная", "пл.Металлургов", "ул.Чкалова", "Мост_Правый", "Мост_Левый", "Французская", "пл.ЧМЗ", "ул.Южная", "ул.Коммунальная", "РМЗ", "ул.Черноморская", "ул.Сплавщиков"],

    // 6: Школа 13 ➔ Мост ➔ пл.ЧМЗ ➔ Вокзал ➔ Архиповка
    "6": ["Школа №13", "ул.Сивкова", "Преображенска", "ул.Мира", "пл.Металлургов", "ул.Чкалова", "Мост_Правый", "Мост_Левый", "Французская", "пл.ЧМЗ", "ДКЖ", "ж/д вокзал", "п.Архиповка"],

    // 7: пл.Металлургов ➔ Мост ➔ пл.ЧМЗ ➔ Поликлиника ➔ Революционная
    "7": ["пл.Металлургов", "ул.Чкалова", "Мост_Правый", "Мост_Левый", "Французская", "пл.ЧМЗ", "КДЦ", "Поликлиника", "Церковь", "магазин «БРАВО»", "ул.Революционная"],

    // 9: ул.Коммунистическая ➔ ул.Мира ➔ Мост ➔ пл.ЧМЗ ➔ Поликлиника ➔ Горбольница
    "9": ["ул.Коммунистическая", "Спорткомплекс", "ул.Мира", "Юбилейная", "пл.Металлургов", "ул.Чкалова", "Мост_Правый", "Мост_Левый", "Французская", "пл.ЧМЗ", "КДЦ", "Поликлиника", "Горбольница"],

    // 10: ул.Коммунистическая ➔ Мост ➔ пл.ЧМЗ ➔ Вокзал ➔ Архиповка
    "10": ["ул.Коммунистическая", "Спорткомплекс", "ул.Мира", "пл.Металлургов", "ул.Чкалова", "Мост_Правый", "Мост_Левый", "Французская", "пл.ЧМЗ", "ДКЖ", "ж/д вокзал", "п.Архиповка"],

    // 11: Школа 13 ➔ Сивкова ➔ Мира ➔ 50лет ВЛКСМ ➔ Коммунистическая (Внутри Нового города, без заезда в реку!)
    "11": ["Школа №13", "ул.Сивкова", "Преображенска", "Ротонда", "ул.Мира", "50лет ВЛКСМ", "Спорткомплекс", "ул.Коммунистическая"],

    // 12: пл.ЧМЗ ➔ Мост ➔ Закурье ➔ Кошково
    "12": ["пл.ЧМЗ", "Французская", "Мост_Левый", "Мост_Правый", "ул.Чкалова", "50лет ВЛКСМ", "Закурье", "п.Кошково"],

    // 15: Севастопольская ➔ Металлургов ➔ Школа 13 ➔ Сивкова ➔ Мира ➔ Коммунистическая (Новый город!)
    "15": ["ул.Севастопольская", "ул.Парковая", "пл.Металлургов", "Юбилейная", "Школа №13", "ул.Сивкова", "Преображенска", "ул.Мира", "Спорткомплекс", "ул.Коммунистическая"],

    // 16: Школа 13 ➔ Сивкова ➔ Мира ➔ Чкалова ➔ пер.Кольцова ➔ ул.Кирова (Новый город!)
    "16": ["Школа №13", "ул.Сивкова", "Преображенска", "ул.Мира", "Техникум", "ул.Чкалова", "пер.Чунжинский", "пер.Краснофлотский", "пер.Кольцова", "ул.Кирова"],

    // 17: Школа 13 ➔ Мост ➔ Закурье ➔ Кошково
    "17": ["Школа №13", "ул.Чайковского", "Юбилейная", "пл.Металлургов", "ул.Чкалова", "Мост_Правый", "Мост_Левый", "Французская", "пл.ЧМЗ", "Мост_Левый", "Мост_Правый", "50лет ВЛКСМ", "Закурье", "п.Кошково"],

    // 22: Школа 13 ➔ Мост ➔ Вокзал ➔ Архиповка ➔ ГЛК Такман
    "22": ["Школа №13", "пл.Металлургов", "ул.Чкалова", "Мост_Правый", "Мост_Левый", "пл.ЧМЗ", "ДКЖ", "ж/д вокзал", "п.Архиповка", "ГЛК Такман"]
  };

  function getStopCoord(name) {
    if (!name) return null;
    const clean = name.trim();
    if (MAP_STOPS_COORDS[clean]) return MAP_STOPS_COORDS[clean];
    // fuzzy match
    for (let key in MAP_STOPS_COORDS) {
      if (clean.includes(key) || key.includes(clean)) return MAP_STOPS_COORDS[key];
    }
    return null;
  }

  // Calculate distance-weighted position along a polyline
  function interpolateAlongPolyline(points, progress) {
    if (!points || points.length < 2) return null;
    const clampedProgress = Math.max(0, Math.min(1, progress));

    // Calculate segment lengths
    const segLengths = [];
    let totalDist = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const dx = points[i + 1].x - points[i].x;
      const dy = points[i + 1].y - points[i].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      segLengths.push(dist);
      totalDist += dist;
    }

    if (totalDist === 0) {
      return { x: points[0].x, y: points[0].y, angle: 0 };
    }

    const targetDist = clampedProgress * totalDist;
    let accumulatedDist = 0;

    for (let i = 0; i < segLengths.length; i++) {
      const segLen = segLengths[i];
      if (accumulatedDist + segLen >= targetDist || i === segLengths.length - 1) {
        const segFrac = segLen > 0 ? (targetDist - accumulatedDist) / segLen : 0;
        const p1 = points[i];
        const p2 = points[i + 1];
        const curX = p1.x + (p2.x - p1.x) * segFrac;
        const curY = p1.y + (p2.y - p1.y) * segFrac;

        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const angleDeg = Math.round(Math.atan2(dy, dx) * 180 / Math.PI);

        return {
          x: curX,
          y: curY,
          angle: angleDeg
        };
      }
      accumulatedDist += segLen;
    }

    const last = points[points.length - 1];
    return { x: last.x, y: last.y, angle: 0 };
  }

  // ==========================================================================
  // MAPLIBRE GL 3D VECTOR MAP, EXTRUDED BUILDINGS & ROAD-SNAPPED TRACKS
  // ==========================================================================
  let schemeMap = null;
  let schemeMapReady = false;
  let schemeMapStyleTheme = null;
  let schemeMapNeedsFitOnStyleLoad = true;
  let schemeStopMarkers = [];
  let schemeBusMarkers = new Map();  // busKey -> { marker, el, badgeEl, svgWrapEl, routeNum }
  let activeBusIndex = new Map();    // busKey -> latest computed bus state
  let busFollow = null;              // { busKey, routeNum } while in 3D cabin-view
  let busFollowHasFlown = false;
  let cabinCameraBearing = null;     // unwrapped camera bearing for smooth shortest-turn following
  let schemeTooltipPopup = null;
  let schemeTooltipOwner = null;

  const SCHEME_MAP_STYLES = {
    light: 'https://tiles.openfreemap.org/styles/liberty',
    dark: 'https://tiles.openfreemap.org/styles/dark'
  };
  const SCHEME_ROUTE_SOURCE = 'scheme-routes';
  const SCHEME_ROUTE_GLOW_LAYER = 'scheme-routes-glow';
  const SCHEME_ROUTE_MAIN_LAYER = 'scheme-routes-main';
  const SCHEME_MAP_CENTER = [57.8148, 58.2869];
  const SCHEME_MAP_DEFAULT_ZOOM = 14.6;
  const SCHEME_MAP_PITCH = 58;
  const SCHEME_MAP_BEARING = -22;
  const SCHEME_MAP_SKY = {
    light: {
      'sky-color': '#6fb3f2',
      'horizon-color': '#dcecff',
      'fog-color': '#e6f1fb',
      'sky-horizon-blend': 0.45,
      'horizon-fog-blend': 0.55,
      'fog-ground-blend': 0.15
    },
    dark: {
      'sky-color': '#0a1a2e',
      'horizon-color': '#2a5783',
      'fog-color': '#16314a',
      'sky-horizon-blend': 0.5,
      'horizon-fog-blend': 0.62,
      'fog-ground-blend': 0.22
    }
  };
  // "3D view from the bus cabin": high pitch, camera looks down the road ahead
  const CABIN_VIEW_ZOOM = 19;
  const CABIN_VIEW_PITCH = 84;
  const CABIN_VIEW_AHEAD_METERS = 70;
  const CABIN_VIEW_ENTER_DURATION = 800;
  const CABIN_VIEW_FOLLOW_DURATION = 900;

  // Real road-snapped tracks passed from generator
  const REAL_TRACKS = window.REAL_ROUTES_TRACKS || {};

  // Route brand color mapping
  const ROUTE_BRAND_COLORS = {
    "1": "#2563eb",
    "3": "#dc2626",
    "4": "#059669",
    "5": "#7c3aed",
    "6": "#f59e0b",
    "7": "#0891b2",
    "9": "#db2777",
    "10": "#ea580c",
    "11": "#0d9488",
    "12": "#4f46e5",
    "15": "#65a30d",
    "16": "#9333ea",
    "17": "#e11d48",
    "22": "#0284c7"
  };

  // Known stops coordinates for plotting on map ([lat, lon])
  const KNOWN_STOPS_GEO = {
    "Школа №13": [58.265413, 57.824473],
    "Юбилейный": [58.268588, 57.824517],
    "ул.Юности": [58.272237, 57.816597],
    "Юность": [58.272237, 57.816597],
    "Ветеран": [58.2769898, 57.8143397],
    "ул.Мира": [58.2715, 57.8220],
    "ул.Чкалова": [58.284481, 57.815785],
    "пл.ЧМЗ": [58.295737, 57.814447],
    "ДКЖ": [58.295558, 57.82934],
    "ж/д вокзал": [58.290612, 57.841212],
    "п.Архиповка": [58.286644, 57.858119],
    "Архиповка": [58.286644, 57.858119],
    "Поликлиника": [58.306167, 57.807508],
    "Горбольница": [58.304376, 57.798129],
    "ул.Сплавщиков": [58.313946, 57.770323],
    "Сплавщиков": [58.313946, 57.770323],
    "ул.Коммунистическая": [58.276787, 57.797403],
    "Коммунистическая": [58.276787, 57.797403],
    "пл.Металлургов": [58.2754717, 57.8315679],
    "Металлургов": [58.2754717, 57.8315679],
    "ул.Революционная": [58.317615, 57.8016969],
    "Революционная": [58.317615, 57.8016969],
    "ул.Севастопольская": [58.2715321, 57.8341574],
    "Севастопольская": [58.2715321, 57.8341574]
  };

  // Terminal stops for each route (initial and turnaround/destination)
  const ROUTE_TERMINAL_STOPS = {
    "3": ["Школа №13", "Горбольница"],
    "5": ["Школа №13", "ул.Сплавщиков"],
    "6": ["Школа №13", "п.Архиповка"],
    "7": ["пл.Металлургов", "ул.Революционная"],
    "9": ["ул.Коммунистическая", "Горбольница"],
    "10": ["ул.Коммунистическая", "п.Архиповка"],
    "11": ["Школа №13", "ул.Коммунистическая"],
    "15": ["ул.Севастопольская", "ул.Коммунистическая"]
  };

  function getCurrentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function isSingleTrackRoute(routeNum) {
    return Boolean(
      routeNum &&
      routeNum !== 'all' &&
      routeNum !== 'none' &&
      !routeNum.startsWith('branch_') &&
      REAL_TRACKS[routeNum]
    );
  }

  function getSchemeMapPadding() {
    return window.innerWidth <= 640 ? 26 : 44;
  }

  function showSchemeMapFallback(message) {
    const container = document.getElementById('schemeMap3d');
    if (!container) return;
    container.innerHTML = `<div class="scheme-map-fallback">${message}</div>`;
  }

  // Initialize MapLibre GL map with 3D vector buildings
  function initSchemeMap() {
    const container = document.getElementById('schemeMap3d');
    if (!container || schemeMap) return;
    if (typeof maplibregl === 'undefined') {
      showSchemeMapFallback('Не удалось загрузить 3D-карту. Проверьте подключение к интернету и обновите страницу.');
      return;
    }

    const theme = getCurrentTheme();
    schemeMapStyleTheme = theme;
    schemeMapReady = false;

    try {
      schemeMap = new maplibregl.Map({
        container,
        style: SCHEME_MAP_STYLES[theme],
        center: SCHEME_MAP_CENTER,
        zoom: SCHEME_MAP_DEFAULT_ZOOM,
        pitch: SCHEME_MAP_PITCH,
        bearing: SCHEME_MAP_BEARING,
        minZoom: 11,
        maxZoom: 20,
        maxPitch: 85,
        attributionControl: false,
        validateStyle: false,
        antialias: true,
        renderWorldCopies: false
      });
    } catch (err) {
      console.warn('Не удалось инициализировать 3D-карту:', err);
      schemeMap = null;
      showSchemeMapFallback('3D-карта недоступна в этом браузере (нужна поддержка WebGL).');
      return;
    }

    schemeMap.addControl(new maplibregl.NavigationControl({
      showZoom: true,
      showCompass: true,
      visualizePitch: true
    }), 'top-right');

    schemeMap.on('style.load', handleSchemeMapStyleLoad);
    schemeMap.on('styleimagemissing', (e) => {
      if (!schemeMap || !e || !e.id || schemeMap.hasImage(e.id)) return;
      try {
        // Blank 1x1 placeholder for optional sprite icons missing from the style
        schemeMap.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
      } catch (err) {}
    });
    schemeMap.on('error', (e) => {
      const message = e && e.error ? e.error.message : '';
      if (message) console.warn('3D-карта:', message);
    });
  }

  // Gradient sky above the horizon (visible in high-pitch 3D cabin view)
  function applySchemeMapSky(theme) {
    if (!schemeMap || typeof schemeMap.setSky !== 'function') return;
    try {
      schemeMap.setSky(SCHEME_MAP_SKY[theme] || SCHEME_MAP_SKY.light);
    } catch (err) {
      console.warn('Не удалось настроить небо 3D-карты:', err);
    }
  }

  // Single shared hover tooltip (MapLibre Popup with pointer-events disabled)
  function showSchemeTooltip(owner, lngLat, html, offset = [0, -16]) {
    if (!schemeMap || typeof maplibregl === 'undefined') return;
    if (!schemeTooltipPopup) {
      schemeTooltipPopup = new maplibregl.Popup({
        className: 'scheme-map-tooltip',
        closeButton: false,
        closeOnClick: false,
        focusAfterOpen: false,
        maxWidth: '300px',
        offset
      });
    }
    if (typeof schemeTooltipPopup.isOpen === 'function' && schemeTooltipPopup.isOpen()) {
      schemeTooltipPopup.setOffset(offset);
      schemeTooltipPopup.setLngLat(lngLat);
      schemeTooltipPopup.setHTML(html);
    } else {
      schemeTooltipPopup
        .setOffset(offset)
        .setLngLat(lngLat)
        .setHTML(html)
        .addTo(schemeMap);
    }
    schemeTooltipOwner = owner;
  }

  function hideSchemeTooltip(owner) {
    if (owner && schemeTooltipOwner !== owner) return;
    if (schemeTooltipPopup && typeof schemeTooltipPopup.isOpen === 'function' && schemeTooltipPopup.isOpen()) {
      try { schemeTooltipPopup.remove(); } catch (err) {}
    }
    schemeTooltipOwner = null;
  }

  function setSchemeLayerPaint(layerId, prop, value) {
    if (!schemeMap || !schemeMap.getLayer(layerId)) return;
    try {
      schemeMap.setPaintProperty(layerId, prop, value);
    } catch (err) {
      // Ignore if an OpenFreeMap style revision renames or removes the property
    }
  }

  // Night theme: lift the near-black OpenFreeMap dark style to readable navy tints
  function applySchemeMapStyleTweaks(theme) {
    if (!schemeMap) return;
    if (theme !== 'dark') return;

    const darkPaint = {
      'background': { 'background-color': '#0d1621' },
      'water': { 'fill-color': '#17334d' },
      'waterway': { 'line-color': '#1a3a57' },
      'landuse_park': { 'fill-color': '#12251f' },
      'landcover_wood': { 'fill-color': '#13261f' },
      'landuse_residential': { 'fill-color': '#111c28', 'fill-opacity': 0.5 },
      'building': { 'fill-color': '#101b28', 'fill-outline-color': '#22344a' },
      'highway_path': { 'line-color': '#33465b', 'line-opacity': 0.85 },
      'highway_minor': { 'line-color': '#36495e', 'line-opacity': 0.95 },
      'highway_major_casing': { 'line-color': '#4a607a' },
      'highway_major_inner': { 'line-color': '#223247' },
      'highway_major_subtle': { 'line-color': '#31445a' },
      'highway_motorway_casing': { 'line-color': '#506a87' },
      'highway_motorway_inner': { 'line-color': '#283b52' },
      'highway_motorway_subtle': { 'line-color': '#34485f' },
      'railway': { 'line-color': '#34465a' },
      'railway_minor': { 'line-color': '#34465a' },
      'railway_transit': { 'line-color': '#40566e' }
    };

    Object.keys(darkPaint).forEach(layerId => {
      const props = darkPaint[layerId];
      Object.keys(props).forEach(prop => setSchemeLayerPaint(layerId, prop, props[prop]));
    });

    const layers = (schemeMap.getStyle() && schemeMap.getStyle().layers) || [];
    layers.forEach(layer => {
      if (layer.type !== 'symbol') return;
      const sourceLayer = layer['source-layer'];
      if (sourceLayer === 'place') {
        setSchemeLayerPaint(layer.id, 'text-color', '#cbd5e1');
        setSchemeLayerPaint(layer.id, 'text-halo-color', '#0d1621');
        setSchemeLayerPaint(layer.id, 'text-halo-width', 1.4);
      } else if (sourceLayer === 'transportation_name') {
        setSchemeLayerPaint(layer.id, 'text-color', '#aebfd2');
        setSchemeLayerPaint(layer.id, 'text-halo-color', '#0d1621');
        setSchemeLayerPaint(layer.id, 'text-halo-width', 1.2);
      } else if (sourceLayer === 'water_name') {
        setSchemeLayerPaint(layer.id, 'text-color', '#7cc4e8');
        setSchemeLayerPaint(layer.id, 'text-halo-color', '#0d1621');
      } else if (sourceLayer === 'poi') {
        setSchemeLayerPaint(layer.id, 'text-color', '#a9bccf');
        setSchemeLayerPaint(layer.id, 'text-halo-color', '#0d1621');
      }
    });
  }

  function setSchemeLayerLayout(layerId, prop, value) {
    if (!schemeMap || !schemeMap.getLayer(layerId)) return;
    try {
      schemeMap.setLayoutProperty(layerId, prop, value);
    } catch (err) {
      // Ignore if an OpenFreeMap style revision renames or removes the property
    }
  }

  // Space street-name labels further apart so they do not stack in the pitched 3D view
  function tuneSchemeRoadLabels(theme) {
    const spacing = 680;
    const labelLayers = theme === 'dark'
      ? ['highway_name_other', 'highway_name_motorway']
      : ['highway-name-path', 'highway-name-minor', 'highway-name-major'];
    labelLayers.forEach(layerId => setSchemeLayerLayout(layerId, 'symbol-spacing', spacing));
  }

  // Replace the default building layer with a height-coloured 3D extrusion layer
  function prepareSchemeBuildings3D(theme) {
    if (!schemeMap || !schemeMap.getSource('openmaptiles')) return;

    const layers = (schemeMap.getStyle() && schemeMap.getStyle().layers) || [];
    if (schemeMap.getLayer('scheme-buildings-3d')) {
      try { schemeMap.removeLayer('scheme-buildings-3d'); } catch (err) {}
    }

    const existingIndex = layers.findIndex(layer => layer.id === 'building-3d');
    let beforeId;
    if (existingIndex !== -1) {
      beforeId = layers[existingIndex + 1] ? layers[existingIndex + 1].id : undefined;
      try { schemeMap.removeLayer('building-3d'); } catch (err) {}
    } else {
      // OpenFreeMap "dark" style: place extruded buildings above roads, below labels
      const labelLayer = layers.find(layer => layer.id === 'highway_name_other')
        || layers.find(layer => layer.type === 'symbol' && layer.id !== 'water_name');
      beforeId = labelLayer ? labelLayer.id : undefined;
    }

    const isDark = theme === 'dark';
    const heightExpr = ['coalesce', ['get', 'render_height'], 5];
    const heightColor = isDark
      ? ['interpolate', ['linear'], heightExpr, 0, '#1d3247', 10, '#284866', 24, '#3f6d92', 45, '#69a8d2', 80, '#a3dcfb']
      : ['interpolate', ['linear'], heightExpr, 0, '#e5d6c3', 10, '#e9c99f', 22, '#e9b16c', 45, '#df8c3d', 80, '#c9681f'];

    try {
      schemeMap.addLayer({
        id: 'scheme-buildings-3d',
        type: 'fill-extrusion',
        source: 'openmaptiles',
        'source-layer': 'building',
        minzoom: 13,
        filter: ['!', ['has', 'hide_3d']],
        paint: {
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-height': heightExpr,
          'fill-extrusion-color': heightColor,
          'fill-extrusion-opacity': isDark ? 0.94 : 0.92,
          'fill-extrusion-vertical-gradient': true
        }
      }, beforeId);
    } catch (err) {
      console.warn('Не удалось добавить слой 3D-зданий:', err);
    }
  }

  function handleSchemeMapStyleLoad() {
    if (!schemeMap) return;
    const theme = getCurrentTheme();
    schemeMapStyleTheme = theme;
    hideSchemeTooltip();
    applySchemeMapSky(theme);
    applySchemeMapStyleTweaks(theme);
    tuneSchemeRoadLabels(theme);
    prepareSchemeBuildings3D(theme);
    schemeMapReady = true;

    const shouldFit = schemeMapNeedsFitOnStyleLoad && !busFollow;
    schemeMapNeedsFitOnStyleLoad = false;
    drawRouteOnMap(selectedSchemeRoute, { fit: shouldFit });
    updateLiveMapRadar();
    applyCabinInteractionLock();
  }

  function syncSchemeMapTheme(theme) {
    if (!schemeMap) return;
    const normalized = theme === 'dark' ? 'dark' : 'light';
    if (schemeMapStyleTheme === normalized) return;
    schemeMapStyleTheme = normalized;
    schemeMapReady = false;
    try {
      schemeMap.setStyle(SCHEME_MAP_STYLES[normalized], { diff: false });
    } catch (err) {
      console.warn('Не удалось переключить стиль 3D-карты:', err);
    }
  }

  // Render right sidebar route selection tiles
  function renderSchemeRouteTiles() {
    if (!schemeRouteTilesContainer) return;

    // Filter urban routes only
    const urbanRoutes = allRoutes.filter(r => r.category !== 'suburban');

    let html = '';
    urbanRoutes.forEach(r => {
      const isSelected = (selectedSchemeRoute === r.number);
      const activeClass = isSelected ? 'active' : '';
      const hasTrack = Boolean(REAL_TRACKS[r.number]);
      const color = ROUTE_BRAND_COLORS[r.number] || '#d97706';

      html += `
        <button class="route-tile-btn ${activeClass} ${!hasTrack ? 'is-dev' : ''}" data-route="${r.number}" style="--tile-brand-color: ${color};">
          <div class="tile-top-row">
            <span class="tile-number" style="border-left: 3px solid ${color};">№${r.number}</span>
            ${!hasTrack ? '<span class="tile-badge-dev">Собираем данные</span>' : ''}
          </div>
          <div class="tile-name">${r.name}</div>
        </button>
      `;
    });

    schemeRouteTilesContainer.innerHTML = html;

    // Attach click events to tiles
    const tileBtns = schemeRouteTilesContainer.querySelectorAll('.route-tile-btn');
    tileBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const routeNum = btn.dataset.route;
        if (selectedSchemeRoute === routeNum) {
          setSchemeActiveRoute('none');
        } else {
          setSchemeActiveRoute(routeNum);
        }
      });
    });

    updateActiveRouteSummary();
  }

  // Change selected scheme route
  function setSchemeActiveRoute(routeNum) {
    selectedSchemeRoute = routeNum;

    // Leaving the current route always leaves 3D cabin follow mode
    if (busFollow) {
      exitCabinView('route-change', { restoreView: false });
    }

    // Update tile button active states
    if (schemeRouteTilesContainer) {
      const tileBtns = schemeRouteTilesContainer.querySelectorAll('.route-tile-btn');
      tileBtns.forEach(btn => {
        if (routeNum === 'branch_northern') {
          const isNorth = (REAL_TRACKS[btn.dataset.route] && REAL_TRACKS[btn.dataset.route].branch === 'northern');
          btn.classList.toggle('active', Boolean(isNorth));
        } else if (routeNum === 'branch_western') {
          const isWest = (REAL_TRACKS[btn.dataset.route] && REAL_TRACKS[btn.dataset.route].branch === 'western');
          btn.classList.toggle('active', Boolean(isWest));
        } else {
          btn.classList.toggle('active', btn.dataset.route === routeNum);
        }
      });
    }

    // Update toolbar controls active states
    if (schemeFilterAllBtn) schemeFilterAllBtn.classList.toggle('active', routeNum === 'all');
    if (schemeFilterNoneBtn) schemeFilterNoneBtn.classList.toggle('active', routeNum === 'none');
    if (schemeFilterNorthBtn) schemeFilterNorthBtn.classList.toggle('active', routeNum === 'branch_northern');
    if (schemeFilterWestBtn) schemeFilterWestBtn.classList.toggle('active', routeNum === 'branch_western');

    updateActiveRouteSummary();
    drawRouteOnMap(routeNum);
    updateLiveMapRadar();
  }

  // Which REAL_TRACKS routes belong to the current selection
  function getTrackRouteKeys(routeNum) {
    if (routeNum === 'all') return Object.keys(REAL_TRACKS);
    if (routeNum === 'branch_northern') {
      return Object.keys(REAL_TRACKS).filter(k => REAL_TRACKS[k].branch === 'northern');
    }
    if (routeNum === 'branch_western') {
      return Object.keys(REAL_TRACKS).filter(k => REAL_TRACKS[k].branch === 'western');
    }
    if (REAL_TRACKS[routeNum]) return [routeNum];
    return [];
  }

  // Fit the 3D map to the routes of the current selection (overview, not cabin mode)
  function fitSchemeMapToSelection(routeNum = selectedSchemeRoute, options = {}) {
    if (!schemeMap || !schemeMapReady || typeof maplibregl === 'undefined') return false;

    const bounds = new maplibregl.LngLatBounds();
    let hasPoints = false;
    getTrackRouteKeys(routeNum).forEach(rKey => {
      const trackData = REAL_TRACKS[rKey];
      if (!trackData || !trackData.points) return;
      trackData.points.forEach(pt => {
        bounds.extend([pt[1], pt[0]]);
        hasPoints = true;
      });
    });
    if (!hasPoints) return false;

    const pad = options.padding !== undefined ? options.padding : getSchemeMapPadding();
    const duration = options.duration !== undefined
      ? options.duration
      : (prefersReducedMotion() ? 0 : 850);

    schemeMap.fitBounds(bounds, {
      padding: { top: pad, bottom: pad, left: pad, right: pad },
      maxZoom: options.maxZoom || 15,
      pitch: SCHEME_MAP_PITCH,
      bearing: SCHEME_MAP_BEARING,
      duration,
      essential: true
    });
    return true;
  }

  // Return from cabin view to the ordinary route overview
  function restoreSchemeOverview(duration) {
    if (!schemeMap || !schemeMapReady) return;
    const animDuration = duration !== undefined ? duration : (prefersReducedMotion() ? 0 : 900);
    if (fitSchemeMapToSelection(selectedSchemeRoute, { duration: animDuration })) return;

    schemeMap.easeTo({
      center: SCHEME_MAP_CENTER,
      zoom: SCHEME_MAP_DEFAULT_ZOOM,
      pitch: SCHEME_MAP_PITCH,
      bearing: SCHEME_MAP_BEARING,
      duration: animDuration,
      essential: true
    });
  }

  // Insert route layers above 3D buildings/extrusions but below map labels
  function getSchemeOverlayBeforeId() {
    if (!schemeMap) return undefined;
    const layers = (schemeMap.getStyle() && schemeMap.getStyle().layers) || [];
    let lastExtrusionIdx = -1;
    layers.forEach((layer, idx) => {
      if (layer.type === 'fill-extrusion') lastExtrusionIdx = idx;
    });
    const labelAfterBuildings = layers.slice(lastExtrusionIdx + 1).find(layer => layer.type === 'symbol');
    return labelAfterBuildings ? labelAfterBuildings.id : undefined;
  }

  function ensureSchemeRouteLayers() {
    if (!schemeMap) return;
    if (!schemeMap.getSource(SCHEME_ROUTE_SOURCE)) {
      schemeMap.addSource(SCHEME_ROUTE_SOURCE, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });
    }

    const beforeId = getSchemeOverlayBeforeId();

    if (!schemeMap.getLayer(SCHEME_ROUTE_GLOW_LAYER)) {
      schemeMap.addLayer({
        id: SCHEME_ROUTE_GLOW_LAYER,
        type: 'line',
        source: SCHEME_ROUTE_SOURCE,
        layout: {
          'line-cap': 'round',
          'line-join': 'round'
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 9,
          'line-opacity': 0.35,
          'line-blur': 1.2
        }
      }, beforeId);
    }

    if (!schemeMap.getLayer(SCHEME_ROUTE_MAIN_LAYER)) {
      schemeMap.addLayer({
        id: SCHEME_ROUTE_MAIN_LAYER,
        type: 'line',
        source: SCHEME_ROUTE_SOURCE,
        layout: {
          'line-cap': 'round',
          'line-join': 'round'
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 5,
          'line-opacity': 0.95
        }
      }, beforeId);
    }
  }

  function updateSchemeRouteSource(features) {
    if (!schemeMap) return;
    try {
      ensureSchemeRouteLayers();
      const source = schemeMap.getSource(SCHEME_ROUTE_SOURCE);
      if (source && typeof source.setData === 'function') {
        source.setData({ type: 'FeatureCollection', features });
      }
    } catch (err) {
      console.warn('Не удалось обновить линии маршрутов на 3D-карте:', err);
    }
  }

  function clearSchemeStopMarkers() {
    schemeStopMarkers.forEach(marker => {
      try { marker.remove(); } catch (err) {}
    });
    schemeStopMarkers = [];
    if (schemeTooltipOwner && schemeTooltipOwner.startsWith('stop:')) {
      hideSchemeTooltip();
    }
  }

  function drawSchemeTerminalStops(routeNum) {
    if (!schemeMap) return;
    const trackData = REAL_TRACKS[routeNum];
    if (!trackData) return;

    const fallbackStops = String(trackData.name || '')
      .split(/[—–-]/)
      .map(part => part.trim())
      .filter(Boolean);
    const terminalStops = ROUTE_TERMINAL_STOPS[routeNum] || fallbackStops;

    terminalStops.forEach((sName, sIdx) => {
      const coord = KNOWN_STOPS_GEO[sName];
      if (!coord) return;

      const isFirst = sIdx === 0;
      const pinColor = isFirst ? '#10b981' : '#ef4444';
      const kindLabel = isFirst ? 'Начальная' : 'Конечная';
      const lngLat = [coord[1], coord[0]];
      const owner = `stop:${routeNum}:${sIdx}`;
      const popupHtml = `<strong>Остановка: ${sName}</strong> <small style="color:${pinColor};">(${kindLabel})</small>`;

      const el = document.createElement('div');
      el.className = `scheme-stop-pin ${isFirst ? 'is-start' : 'is-end'}`;
      el.title = `Остановка: ${sName} (${kindLabel})`;
      const dot = document.createElement('span');
      dot.className = 'scheme-stop-dot';
      el.appendChild(dot);

      el.addEventListener('mouseenter', () => showSchemeTooltip(owner, lngLat, popupHtml, [0, -16]));
      el.addEventListener('mouseleave', () => hideSchemeTooltip(owner));

      const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat(lngLat)
        .addTo(schemeMap);
      schemeStopMarkers.push(marker);
    });
  }

  // Draw road-aligned routes (GeoJSON lines) and terminal stop pins on MapLibre map
  function drawRouteOnMap(routeNum, options = {}) {
    if (!schemeMap || !schemeMapReady) return;
    const fit = options.fit !== false;

    clearSchemeStopMarkers();

    const routesToDraw = getTrackRouteKeys(routeNum);
    const features = [];
    routesToDraw.forEach(rKey => {
      const trackData = REAL_TRACKS[rKey];
      if (!trackData || !trackData.points || trackData.points.length < 2) return;
      const color = trackData.color || ROUTE_BRAND_COLORS[rKey] || '#f59e0b';
      features.push({
        type: 'Feature',
        properties: { route: rKey, color },
        geometry: {
          type: 'LineString',
          coordinates: trackData.points.map(pt => [pt[1], pt[0]])
        }
      });
    });

    updateSchemeRouteSource(features);

    if (fit) {
      schemeMapNeedsFitOnStyleLoad = false;
    }

    if (routeNum === 'none' || routesToDraw.length === 0) {
      return;
    }

    if (fit) {
      fitSchemeMapToSelection(routeNum);
    }

    // Terminal stops are shown only for a concrete single route
    if (isSingleTrackRoute(routeNum)) {
      drawSchemeTerminalStops(routeNum);
    }
  }

  // Update active route description in sidebar footer
  function updateActiveRouteSummary() {
    if (!schemeActiveRouteInfo) return;

    if (selectedSchemeRoute === 'none') {
      schemeActiveRouteInfo.innerHTML = '<div class="active-route-info-empty">Маршрут не выбран. Карта чистая.</div>';
      return;
    }

    if (selectedSchemeRoute === 'all') {
      schemeActiveRouteInfo.innerHTML = '<div class="active-route-info-card"><strong>Все городские маршруты</strong><span>Отображаются все активные маршруты Чусового</span></div>';
      return;
    }

    if (selectedSchemeRoute === 'branch_northern') {
      schemeActiveRouteInfo.innerHTML = `
        <div class="active-route-info-card" style="border-left: 3px solid #f59e0b; padding-left: 0.5rem;">
          <strong style="color: #f59e0b;">🧭 Северная ветка (Архиповка / Вокзал / Такман)</strong>
          <span>Маршруты, идущие на север вдоль железнодорожного коридора через ДКЖ и Вокзал (№6, №4, №10, №22).</span>
        </div>
      `;
      return;
    }

    if (selectedSchemeRoute === 'branch_western') {
      schemeActiveRouteInfo.innerHTML = `
        <div class="active-route-info-card" style="border-left: 3px solid #0284c7; padding-left: 0.5rem;">
          <strong style="color: #0284c7;">🧭 Западная ветка (Горбольница / Сплавщиков / Старый город)</strong>
          <span>Маршруты, идущие на запад вдоль русла Чусовой в Старый город к Горбольнице, РМЗ и Сплавщиков (№3, №5, №7, №9).</span>
        </div>
      `;
      return;
    }

    const hasTrack = Boolean(REAL_TRACKS[selectedSchemeRoute]);
    const route = allRoutes.find(r => r.number === selectedSchemeRoute);

    if (!hasTrack) {
      schemeActiveRouteInfo.innerHTML = `
        <div class="active-route-info-card" style="border-left: 3px solid #64748b; padding-left: 0.5rem;">
          <strong style="color: #94a3b8;">Маршрут №${selectedSchemeRoute} — Собираем данные</strong>
          <span>Траектория движения в процессе выравнивания. Доступны маршруты: №3, №5, №6, №7, №9, №10, №11, №15.</span>
        </div>
      `;
      return;
    }

    if (route) {
      schemeActiveRouteInfo.innerHTML = `
        <div class="active-route-info-card" style="border-left: 3px solid ${ROUTE_BRAND_COLORS[route.number]}; padding-left: 0.5rem;">
          <strong>№${route.number} ${route.name}</strong>
          ${route.streets ? `<span>Через: ${route.streets}</span>` : ''}
        </div>
      `;
    }
  }

  // Calculate distance between two lat/lon points in km
  function distanceLatLon(lat1, lon1, lat2, lon2) {
    const p = 0.017453292519943295;
    const a = 0.5 - Math.cos((lat2 - lat1) * p)/2 + Math.cos(lat1 * p) * Math.cos(lat2 * p) * (1 - Math.cos((lon2 - lon1) * p))/2;
    return 12742 * Math.asin(Math.sqrt(a));
  }

  // ==========================================================================
  // ROAD TRACK GEOMETRY: DISTANCE, POSITION, TRAVEL BEARING & LOOKAHEAD
  // ==========================================================================
  function normalizeAngle360(deg) {
    return ((deg % 360) + 360) % 360;
  }

  // Travel bearing of a track segment in degrees clockwise from north (0=N, 90=E)
  function getSegmentBearing(p1, p2) {
    const latRad = ((p1[0] + p2[0]) / 2) * Math.PI / 180;
    const dx = (p2[1] - p1[1]) * Math.cos(latRad);
    const dy = (p2[0] - p1[0]);
    return normalizeAngle360(Math.atan2(dx, dy) * 180 / Math.PI);
  }

  // Cumulative segment lengths (km) for a [lat, lon] polyline
  function getTrackMetrics(points) {
    const segLens = [];
    let total = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const d = distanceLatLon(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]);
      segLens.push(d);
      total += d;
    }
    return { segLens, total };
  }

  // Position + travel bearing at distKm along the polyline
  function locateOnTrack(points, metrics, distKm) {
    const { segLens, total } = metrics;
    const clamped = Math.max(0, Math.min(total, distKm));
    let accum = 0;

    for (let i = 0; i < segLens.length; i++) {
      const sl = segLens[i];
      if (sl > 0 && accum + sl >= clamped) {
        const frac = (clamped - accum) / sl;
        const p1 = points[i];
        const p2 = points[i + 1];
        return {
          lat: p1[0] + (p2[0] - p1[0]) * frac,
          lon: p1[1] + (p2[1] - p1[1]) * frac,
          bearing: getSegmentBearing(p1, p2)
        };
      }
      accum += sl;
    }

    // Zero-length track or degenerate tail: fall back to the last usable segment
    for (let i = points.length - 2; i >= 0; i--) {
      const p1 = points[i];
      const p2 = points[i + 1];
      if (p1[0] !== p2[0] || p1[1] !== p2[1]) {
        const last = points[points.length - 1];
        return { lat: last[0], lon: last[1], bearing: getSegmentBearing(p1, p2) };
      }
    }
    return { lat: points[0][0], lon: points[0][1], bearing: 0 };
  }

  // Shift a point by meters along a compass bearing
  function offsetLatLon(lat, lon, bearingDeg, meters) {
    const rad = bearingDeg * Math.PI / 180;
    const cosLat = Math.max(0.2, Math.cos(lat * Math.PI / 180));
    return {
      lat: lat + (meters * Math.cos(rad)) / 111320,
      lon: lon + (meters * Math.sin(rad)) / (111320 * cosLat)
    };
  }

  // Pose of a bus on a track at progress 0..1, plus a lookahead point for the 3D camera
  function sampleTrackPose(points, progress, aheadMeters = 0) {
    if (!points || points.length < 2) return null;
    const metrics = getTrackMetrics(points);
    const clampedProgress = Math.max(0, Math.min(1, progress));

    if (metrics.total <= 0) {
      const lat = points[0][0];
      const lon = points[0][1];
      return { lat, lon, bearing: 0, aheadLat: lat, aheadLon: lon };
    }

    const distKm = clampedProgress * metrics.total;
    const pos = locateOnTrack(points, metrics, distKm);

    const aheadKm = distKm + aheadMeters / 1000;
    let ahead = locateOnTrack(points, metrics, aheadKm);
    if (aheadKm > metrics.total) {
      // Continue straight past the terminal so the camera glides to the end smoothly
      const extra = offsetLatLon(ahead.lat, ahead.lon, ahead.bearing, (aheadKm - metrics.total) * 1000);
      ahead = { lat: extra.lat, lon: extra.lon };
    }

    return {
      lat: pos.lat,
      lon: pos.lon,
      bearing: pos.bearing,
      aheadLat: ahead.lat,
      aheadLon: ahead.lon
    };
  }

  // ==========================================================================
  // 3D "FROM THE BUS CABIN" FOLLOW MODE
  // ==========================================================================
  function isBusFollowable(state) {
    return Boolean(
      state &&
      state.isLive &&
      isSingleTrackRoute(selectedSchemeRoute) &&
      String(state.routeNum) === String(selectedSchemeRoute)
    );
  }

  function applyCabinInteractionLock() {
    if (!schemeMap) return;
    const active = Boolean(busFollow);
    if (schemeMapViewport) {
      schemeMapViewport.classList.toggle('is-cabin-mode', active);
    }
    if (schemeCabinHud) {
      schemeCabinHud.setAttribute('aria-hidden', active ? 'false' : 'true');
    }

    const handlers = ['dragPan', 'dragRotate', 'scrollZoom', 'boxZoom', 'keyboard', 'doubleClickZoom'];
    handlers.forEach(name => {
      const handler = schemeMap[name];
      if (!handler) return;
      try {
        if (active) handler.disable();
        else handler.enable();
      } catch (err) {}
    });
    if (schemeMap.touchZoomRotate) {
      try {
        if (active) schemeMap.touchZoomRotate.disable();
        else schemeMap.touchZoomRotate.enable();
      } catch (err) {}
    }
    if (schemeMap.touchPitch) {
      try {
        if (active) schemeMap.touchPitch.disable();
        else schemeMap.touchPitch.enable();
      } catch (err) {}
    }

    syncFollowedBusVisibility();
  }

  function syncFollowedBusVisibility() {
    schemeBusMarkers.forEach((entry, key) => {
      entry.el.classList.toggle('is-followed', Boolean(busFollow && busFollow.busKey === key));
    });
  }

  function updateCabinHud(state) {
    if (!state) {
      if (schemeCabinRoute) schemeCabinRoute.textContent = '';
      if (schemeCabinSub) schemeCabinSub.textContent = '';
      return;
    }
    const directionLabel = state.direction === 'outbound' ? 'прямой рейс' : 'обратный рейс';
    const percent = Math.round(Math.max(0, Math.min(1, state.progress)) * 100);
    if (schemeCabinRoute) {
      schemeCabinRoute.textContent = `Маршрут №${state.routeNum} · ${directionLabel}`;
    }
    if (schemeCabinSub) {
      schemeCabinSub.textContent = `Следуем к «${state.dest}» · ${percent}% пути · отпр. ${state.tStart}`;
    }
  }

  function updateCabinCamera(state, isEntering = false) {
    if (!schemeMap || !schemeMapReady || !busFollow || !state) return;
    const center = [state.aheadLon, state.aheadLat];
    const reducedMotion = prefersReducedMotion();

    if (isEntering || !busFollowHasFlown || cabinCameraBearing === null) {
      cabinCameraBearing = normalizeAngle360(state.bearing);
      busFollowHasFlown = true;
      schemeMap.flyTo({
        center,
        zoom: CABIN_VIEW_ZOOM,
        pitch: CABIN_VIEW_PITCH,
        bearing: cabinCameraBearing,
        duration: reducedMotion ? 0 : CABIN_VIEW_ENTER_DURATION,
        curve: 1.25,
        essential: true
      });
      return;
    }

    // Keep the camera bearing continuous so it always turns the shortest way
    let delta = normalizeAngle360(state.bearing) - normalizeAngle360(cabinCameraBearing);
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    cabinCameraBearing += delta;

    schemeMap.easeTo({
      center,
      zoom: CABIN_VIEW_ZOOM,
      pitch: CABIN_VIEW_PITCH,
      bearing: cabinCameraBearing,
      duration: reducedMotion ? 0 : CABIN_VIEW_FOLLOW_DURATION,
      easing: (t) => t,
      essential: true
    });
  }

  // Fly into the bus and keep the camera in its cabin until the user exits
  function enterCabinView(busKey) {
    const state = activeBusIndex.get(busKey);
    if (!state || !schemeMap || !schemeMapReady || !isBusFollowable(state)) return;

    hideSchemeTooltip();
    busFollow = { busKey, routeNum: state.routeNum };
    busFollowHasFlown = false;
    cabinCameraBearing = null;
    applyCabinInteractionLock();
    updateCabinHud(state);
    updateCabinCamera(state, true);
  }

  // Leave cabin view; return to route overview unless the caller re-fits/closes
  function exitCabinView(reason = 'exit', options = {}) {
    if (!busFollow) return;
    busFollow = null;
    busFollowHasFlown = false;
    cabinCameraBearing = null;
    applyCabinInteractionLock();
    updateCabinHud(null);

    const shouldRestore = options.restoreView !== false && reason !== 'route-change' && reason !== 'modal-close';
    if (shouldRestore) {
      restoreSchemeOverview();
    }
  }

  // ==========================================================================
  // LIVE BUS RADAR: GPS-LIKE MOVEMENT ALONG EXACT ROAD TRACKS (1s TICK)
  // ==========================================================================
  // Split indices for each route: where outbound ends (terminal) and inbound starts
  const ROUTE_TERMINAL_SPLIT = {
    "3": 63,
    "5": 69,
    "6": 56,
    "7": 33,
    "9": 87,
    "10": 81,
    "11": 17,
    "15": 45
  };

  function computeLiveBusStates() {
    const states = new Map();
    if (selectedSchemeRoute === 'none') return states;

    const now = getNow();
    const nowMinutes = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const weekendToday = isWeekend(now);

    getTrackRouteKeys(selectedSchemeRoute).forEach(rNum => {
      const trackData = REAL_TRACKS[rNum];
      const route = allRoutes.find(r => r.number === rNum);
      if (!trackData || !trackData.points || trackData.points.length < 2 || !route) return;

      const splitIdx = ROUTE_TERMINAL_SPLIT[rNum] || Math.floor(trackData.points.length / 2);
      const outboundPts = trackData.points.slice(0, splitIdx + 1);
      const inboundPts = trackData.points.slice(splitIdx);
      const busColor = trackData.color || ROUTE_BRAND_COLORS[rNum] || '#f59e0b';

      const addBus = (info) => {
        const targetPts = (info.direction === 'inbound' && inboundPts.length >= 2) ? inboundPts : outboundPts;
        const pose = sampleTrackPose(targetPts, info.progress, CABIN_VIEW_AHEAD_METERS);
        if (!pose) return;
        const busKey = `${rNum}|${info.secIdx}|${info.tripIdx}|${info.direction}|${info.tStart}`;
        states.set(busKey, {
          busKey,
          routeNum: rNum,
          direction: info.direction,
          origin: info.origin,
          dest: info.dest,
          tStart: info.tStart,
          progress: info.progress,
          isLive: true,
          color: busColor,
          lat: pose.lat,
          lon: pose.lon,
          bearing: pose.bearing,
          aheadLat: pose.aheadLat,
          aheadLon: pose.aheadLon
        });
      };

      route.sections.forEach((sec, secIdx) => {
        if (sec.type === 'weekday' && weekendToday) return;
        if (sec.type === 'weekend' && !weekendToday) return;

        const stops = sec.stops;
        if (!stops || stops.length < 2 || !Array.isArray(sec.schedule)) return;

        const firstStop = stops[0];
        const lastStop = stops[stops.length - 1];

        sec.schedule.forEach((trip, tripIdx) => {
          // Outbound: starts from firstStop, ends at lastStop
          const tOutObj = trip[firstStop];
          if (tOutObj && tOutObj.time) {
            const [h, m] = tOutObj.time.split(':').map(Number);
            const startOutMin = h * 60 + m;
            let endOutMin = startOutMin + 26; // default 26 min trip
            const tEndObj = trip[lastStop];
            if (tEndObj && tEndObj.time) {
              const [eh, em] = tEndObj.time.split(':').map(Number);
              const exactEnd = eh * 60 + em;
              if (exactEnd > startOutMin) endOutMin = exactEnd;
            }
            if (nowMinutes >= startOutMin && nowMinutes <= endOutMin) {
              const rawProgress = (nowMinutes - startOutMin) / (endOutMin - startOutMin);
              addBus({
                secIdx, tripIdx, direction: 'outbound',
                origin: firstStop, dest: lastStop, tStart: tOutObj.time,
                progress: Math.max(0.02, Math.min(0.98, rawProgress))
              });
            }
          }

          // Inbound: starts from lastStop, ends at firstStop
          const tInObj = trip[lastStop];
          if (tInObj && tInObj.time) {
            const [h, m] = tInObj.time.split(':').map(Number);
            const startInMin = h * 60 + m;
            const endInMin = startInMin + 26;
            if (nowMinutes >= startInMin && nowMinutes <= endInMin) {
              const rawProgress = (nowMinutes - startInMin) / (endInMin - startInMin);
              addBus({
                secIdx, tripIdx, direction: 'inbound',
                origin: lastStop, dest: firstStop, tStart: tInObj.time,
                progress: Math.max(0.02, Math.min(0.98, rawProgress))
              });
            }
          }
        });
      });
    });

    return states;
  }

  function getBusTooltipHtml(state) {
    const dirLabel = state.direction === 'outbound' ? 'Прямой' : 'Обратный';
    const liveLabel = state.isLive
      ? `🟢 В рейсе • Отпр. в ${state.tStart}`
      : `⏰ Плановый рейс: ${state.tStart}`;
    const percent = Math.round(Math.max(0, Math.min(1, state.progress)) * 100);
    const hint = isBusFollowable(state)
      ? '<div class="scheme-tooltip-hint">🚌 Нажмите — 3D-вид из кабины</div>'
      : '';
    return `
      <strong>Маршрут №${state.routeNum} (${dirLabel})</strong><br>
      <span>Направление: ➔ <b>${state.dest}</b></span><br>
      <small>${liveLabel} • ${percent}% пути</small>${hint}
    `;
  }

  function createSchemeBusMarker(busKey, state) {
    if (!schemeMap) return null;
    const el = document.createElement('div');
    el.className = 'scheme-bus-icon';

    const wrap = document.createElement('div');
    wrap.className = 'scheme-bus-marker-wrap';

    const badge = document.createElement('div');
    badge.className = 'scheme-bus-badge';

    const svgWrap = document.createElement('div');
    svgWrap.className = 'scheme-bus-svg-wrap';
    svgWrap.style.color = state.color;
    svgWrap.innerHTML = `
      <svg width="34" height="22" viewBox="0 0 50 30" fill="none" aria-hidden="true">
        <rect x="4" y="5" width="40" height="20" rx="4" fill="currentColor" stroke="#fff" stroke-width="2" />
        <rect x="10" y="3" width="28" height="4" rx="1.5" fill="#ffffff" />
        <rect x="8" y="9" width="30" height="7" rx="1.5" fill="#1e252d" />
        <circle cx="43" cy="15" r="3.5" fill="#fef08a" />
      </svg>
    `;

    wrap.appendChild(badge);
    wrap.appendChild(svgWrap);
    el.appendChild(wrap);

    const owner = `bus:${busKey}`;
    el.addEventListener('mouseenter', () => {
      const latest = activeBusIndex.get(busKey);
      if (!latest) return;
      showSchemeTooltip(owner, [latest.lon, latest.lat], getBusTooltipHtml(latest), [0, -26]);
    });
    el.addEventListener('mouseleave', () => hideSchemeTooltip(owner));
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const latest = activeBusIndex.get(busKey);
      if (!latest || !isBusFollowable(latest)) return;
      if (busFollow && busFollow.busKey === busKey) return;
      enterCabinView(busKey);
    });

    const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
      .setLngLat([state.lon, state.lat])
      .addTo(schemeMap);

    return { marker, el, badgeEl: badge, svgWrapEl: svgWrap, iconAngle: null };
  }

  function updateLiveMapRadar() {
    const nextStates = computeLiveBusStates();
    activeBusIndex = nextStates;

    if (!schemeMap || !schemeMapReady) return;

    // Drop markers of trips that are no longer on the line
    schemeBusMarkers.forEach((entry, key) => {
      if (nextStates.has(key)) return;
      if (schemeTooltipOwner === `bus:${key}`) hideSchemeTooltip();
      try { entry.marker.remove(); } catch (err) {}
      schemeBusMarkers.delete(key);
    });

    // Create or smoothly move bus markers
    nextStates.forEach((state, key) => {
      let entry = schemeBusMarkers.get(key);
      if (!entry) {
        entry = createSchemeBusMarker(key, state);
        if (!entry) return;
        schemeBusMarkers.set(key, entry);
      }

      const followable = isBusFollowable(state);
      const owner = `bus:${key}`;

      entry.marker.setLngLat([state.lon, state.lat]);
      entry.badgeEl.textContent = `№ ${state.routeNum} ${state.direction === 'inbound' ? '◀' : '▶'}`;
      entry.badgeEl.style.background = state.color;

      // Unwrap icon rotation so CSS transitions never spin the long way round
      const targetIconAngle = state.bearing - 90;
      if (entry.iconAngle === null) {
        entry.iconAngle = targetIconAngle;
      } else {
        const diff = ((targetIconAngle - entry.iconAngle) % 360 + 540) % 360 - 180;
        entry.iconAngle += diff;
      }
      entry.svgWrapEl.style.transform = `rotate(${entry.iconAngle}deg)`;

      entry.el.classList.toggle('is-followable', followable);
      entry.el.classList.toggle('is-followed', Boolean(busFollow && busFollow.busKey === key));
      entry.el.title = followable ? `3D-вид из кабины автобуса №${state.routeNum}` : '';

      if (schemeTooltipOwner === owner) {
        showSchemeTooltip(owner, [state.lon, state.lat], getBusTooltipHtml(state), [0, -26]);
      }
    });

    // Follow the chosen bus from its cabin, or leave if its trip has finished
    if (busFollow) {
      const followedState = nextStates.get(busFollow.busKey);
      if (!followedState || !isBusFollowable(followedState)) {
        exitCabinView('trip-end');
      } else {
        updateCabinHud(followedState);
        updateCabinCamera(followedState, false);
      }
    }
  }

  // Check and display fallback banner if offline snapshot is in use
  function checkFallbackStatus() {
    const meta = window.SCHEDULE_META;
    if (meta && meta.isFallback) {
      const banner = document.getElementById('fallbackBanner');
      const dateEl = document.getElementById('fallbackBannerDate');
      if (banner) {
        if (dateEl && meta.fallbackDate) {
          dateEl.textContent = meta.fallbackDate;
        }
        banner.style.display = 'flex';
      }
    }
  }

  // Initialization
  function init() {
    applyTheme(getPreferredTheme());
    updateClock();
    setupEventListeners();
    renderRoutes();
    updateLedScoreboard();
    updateLiveMapRadar();
    checkFallbackStatus();
  }

  // Run on DOM Ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

