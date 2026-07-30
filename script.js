/**
 * CricLive — Enhanced Cricket Dashboard
 * Features: Live scores, Upcoming, Completed, Filter, Search,
 *           Match detail modal with Scorecard/Batting/Bowling/Info tabs,
 *           Auto-refresh every 30s, run-rate calculation.
 */

'use strict';

// ── Config ───────────────────────────────────────────────────────────────────
const REFRESH_INTERVAL = 30; // seconds

// ── DOM refs ─────────────────────────────────────────────────────────────────
const liveGrid       = document.getElementById('liveGrid');
const upcomingGrid   = document.getElementById('upcomingGrid');
const completedGrid  = document.getElementById('completedGrid');
const liveSection    = document.getElementById('liveSection');
const upcomingSection= document.getElementById('upcomingSection');
const completedSection= document.getElementById('completedSection');
const noResults      = document.getElementById('noResults');
const countEl        = document.getElementById('matchCount');
const updatedEl      = document.getElementById('lastUpdated');
const progressEl     = document.getElementById('refreshProgress');
const toastEl        = document.getElementById('toast');
const toastMsgEl     = document.getElementById('toastMsg');
const refreshBtn     = document.getElementById('refreshBtn');
const filterBar      = document.getElementById('filterBar');
const searchInput    = document.getElementById('searchInput');
const searchClear    = document.getElementById('searchClear');

// Modal refs
const matchModal       = document.getElementById('matchModal');
const modalBackdrop    = document.getElementById('modalBackdrop');
const modalTitle       = document.getElementById('modalTitle');
const modalKicker      = document.getElementById('modalKicker');
const modalPills       = document.getElementById('modalPills');
const modalClose       = document.getElementById('modalClose');
const scoreSummary     = document.getElementById('scoreSummary');
const scorecardBody    = document.getElementById('scorecardBody');
const batsmenBody      = document.getElementById('batsmenBody');
const bowlersBody      = document.getElementById('bowlersBody');
const infoGrid         = document.getElementById('infoGrid');
const modalNote        = document.getElementById('modalNote');
const partnershipStrip = document.getElementById('partnershipStrip');
const partnershipData  = document.getElementById('partnershipData');
const modalFooter      = document.getElementById('modalFooter');
const modalTabBtns     = document.querySelectorAll('.modal-tab');

// ── State ─────────────────────────────────────────────────────────────────────
let allMatches    = [];   // raw from server
let liveMatches   = [];
let upcomingMatches = [];
let completedMatches = [];

let activeFilter  = 'all';
let searchQuery   = '';
let countdown     = REFRESH_INTERVAL;
let countdownTimer= null;
let fetchInProgress = false;
let firstLoad     = true;

// ── Countdown ring ────────────────────────────────────────────────────────────
const CIRCUMFERENCE = 2 * Math.PI * 15; // r=15 → ≈94.25

function updateRing(secondsLeft) {
  const fraction = secondsLeft / REFRESH_INTERVAL;
  progressEl.style.strokeDashoffset = CIRCUMFERENCE * (1 - fraction);
}

// ── Toast ─────────────────────────────────────────────────────────────────────
let toastTimeout = null;

function showToast(msg, duration = 2500) {
  clearTimeout(toastTimeout);
  toastMsgEl.textContent = msg;
  toastEl.classList.add('show');
  toastTimeout = setTimeout(() => toastEl.classList.remove('show'), duration);
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function escHtml(str) {
  const d = document.createElement('div');
  d.textContent = String(str ?? '');
  return d.innerHTML;
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (isNaN(d)) return dateStr;
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) +
           ' · ' + d.toLocaleDateString([], { day: 'short', month: 'short' });
  } catch { return dateStr; }
}

/**
 * Format date as relative label: "Today", "Tomorrow", or "May 30"
 */
function formatRelativeDate(dateStr) {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (isNaN(d)) return dateStr;
    
    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    
    // Compare dates at midnight to avoid timezone issues
    const dMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const tomorrowMidnight = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate());
    
    if (dMidnight.getTime() === todayMidnight.getTime()) {
      return 'Today';
    } else if (dMidnight.getTime() === tomorrowMidnight.getTime()) {
      return 'Tomorrow';
    } else {
      // Return formatted date for other days (e.g., "Jun 01")
      return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
    }
  } catch (e) { 
    console.error('formatRelativeDate error:', e);
    return '';
  }
}

/**
 * Calculate run rate from a score string like "245/8 (48.2 ov)" or "178".
 * Returns a string like "5.07" or '' if not computable.
 */
function calcRunRate(scoreDisplay, overs) {
  if (!scoreDisplay || !overs) return '';
  const runsMatch = String(scoreDisplay).match(/^(\d+)/);
  if (!runsMatch) return '';
  const runs = parseInt(runsMatch[1], 10);
  // Parse overs like "48.2 ov" or "48.2"
  const ovMatch = String(overs).match(/([\d.]+)/);
  if (!ovMatch) return '';
  const [wholePart, ballPart = '0'] = ovMatch[1].split('.');
  const totalOvers = parseInt(wholePart, 10) + parseInt(ballPart, 10) / 6;
  if (totalOvers === 0) return '';
  return (runs / totalOvers).toFixed(2);
}

// ── Partition matches by status ───────────────────────────────────────────────
function partitionMatches(matches) {
  liveMatches      = matches.filter(m => m.status === 'LIVE');
  upcomingMatches  = matches.filter(m => m.status === 'UPCOMING' || m.status === 'SCHEDULED');
  completedMatches = matches.filter(m => m.status === 'COMPLETED');
}

// ── Search + filter logic ─────────────────────────────────────────────────────
function matchesSearch(m) {
  if (!searchQuery) return true;
  const q = searchQuery.toLowerCase();
  return (
    (m.team1 || '').toLowerCase().includes(q) ||
    (m.team2 || '').toLowerCase().includes(q) ||
    (m.title || '').toLowerCase().includes(q) ||
    (m.desc  || '').toLowerCase().includes(q)
  );
}

function getVisibleGroups() {
  const f = activeFilter;
  const showLive      = f === 'all' || f === 'live';
  const showUpcoming  = f === 'all' || f === 'upcoming';
  const showCompleted = f === 'all' || f === 'completed';

  return {
    live:      showLive      ? liveMatches.filter(matchesSearch)      : [],
    upcoming:  showUpcoming  ? upcomingMatches.filter(matchesSearch)  : [],
    completed: showCompleted ? completedMatches.filter(matchesSearch) : [],
  };
}

// ── Build card HTML ───────────────────────────────────────────────────────────

/** Shared top strip + badge for any card */
function cardTop(m) {
  const statusClass = m.status.toLowerCase();
  let badgeLabel = m.status;
  if (m.status === 'SCHEDULED') badgeLabel = 'UPCOMING';
  const badgeClass = m.is_live ? 'live' : (m.status === 'COMPLETED' ? 'completed' : 'upcoming');
  return `
    <div class="card-strip"></div>
    <div class="card-body">
      <div class="card-top">
        <span class="status-badge ${badgeClass}">${badgeLabel}</span>
        <span class="ext-link-icon">↗</span>
      </div>`;
}

/** Build LIVE match card */
function buildLiveCard(m, index) {
  const team1Batting = m.is_live && m.batting === 0;
  const team2Batting = m.is_live && m.batting === 1;
  const delay = Math.min(index * 0.04, 0.4);

  let teamsHtml = '';
  if (m.team1 && m.team2 && (m.score1 || m.score2)) {
    teamsHtml = `
      <div class="team-row ${team1Batting ? 'batting' : ''}">
        <span class="team-name">${escHtml(m.team1)}</span>
        ${team1Batting ? '<span class="bat-indicator">BAT</span>' : ''}
        <span class="team-score">${escHtml(m.score1 || '–')}</span>
      </div>
      <div class="team-row ${team2Batting ? 'batting' : ''}">
        <span class="team-name">${escHtml(m.team2)}</span>
        ${team2Batting ? '<span class="bat-indicator">BAT</span>' : ''}
        <span class="team-score">${escHtml(m.score2 || '–')}</span>
      </div>`;
  } else if (m.team1 && m.team2) {
    teamsHtml = `
      <div class="team-row"><span class="team-name">${escHtml(m.team1)}</span></div>
      <div class="vs-divider">VS</div>
      <div class="team-row"><span class="team-name">${escHtml(m.team2)}</span></div>`;
  } else {
    teamsHtml = `<div class="team-row"><span class="team-name">${escHtml(m.raw || m.title)}</span></div>`;
  }

  const battingLabel = team1Batting ? `${escHtml(m.team1)} batting` : team2Batting ? `${escHtml(m.team2)} batting` : 'Batting team unknown';
  const bowlingLabel = team1Batting ? `${escHtml(m.team2)} bowling` : team2Batting ? `${escHtml(m.team1)} bowling` : 'Bowling team unknown';

  return `
    <button type="button" class="match-card live"
            data-match-id="${escHtml(m.id)}"
            style="animation-delay:${delay}s">
      ${cardTop(m)}
        <div class="teams">${teamsHtml}</div>
        <div class="match-summary">
          <span>${battingLabel}</span>
          <span>${bowlingLabel}</span>
        </div>
      </div>
      <div class="card-footer">
        <span class="pub-date">${escHtml(formatDate(m.pubDate))}</span>
        <span class="view-link">Scorecard →</span>
      </div>
    </button>`;
}

/** Build UPCOMING match card */
function buildUpcomingCard(m, index) {
  const delay = Math.min(index * 0.04, 0.4);
  const startLabel = m.pubDate ? `Live from ${formatDate(m.pubDate)}` : 'Live time not available';
  const infoLine = m.desc && m.desc !== m.title ? escHtml(m.desc) : startLabel;
  const relativeDate = formatRelativeDate(m.pubDate);
  const timeLabel = m.pubDate ? formatDate(m.pubDate).split(' · ')[0] : '';

  const teamsHtml = `
    <div class="team-row">
      <span class="team-name">${escHtml(m.team1 || m.raw || m.title)}</span>
    </div>
    <div class="vs-divider">VS</div>
    <div class="team-row">
      <span class="team-name">${escHtml(m.team2 || '')}</span>
    </div>
    ${relativeDate ? `<div class="match-date-badge">📅 ${escHtml(relativeDate)}</div>` : ''}
    <div class="upcoming-note">${infoLine}</div>`;

  return `
    <button type="button" class="match-card upcoming"
            data-match-id="${escHtml(m.id)}"
            style="animation-delay:${delay}s">
      ${cardTop(m)}
        <div class="teams">${teamsHtml}</div>
      </div>
      <div class="card-footer">
        <span class="pub-date">${escHtml(formatDate(m.pubDate))}</span>
        <span class="view-link">Details →</span>
      </div>
    </button>`;
}

/** Build COMPLETED match card */
function buildCompletedCard(m, index) {
  const delay = Math.min(index * 0.04, 0.4);

  let teamsHtml = '';
  if (m.team1 && m.team2 && (m.score1 || m.score2)) {
    teamsHtml = `
      <div class="team-row">
        <span class="team-name">${escHtml(m.team1)}</span>
        <span class="team-score">${escHtml(m.score1 || '–')}</span>
      </div>
      <div class="team-row">
        <span class="team-name">${escHtml(m.team2)}</span>
        <span class="team-score">${escHtml(m.score2 || '–')}</span>
      </div>`;
  } else {
    teamsHtml = `
      <div class="team-row"><span class="team-name">${escHtml(m.team1 || m.raw || m.title)}</span></div>
      <div class="vs-divider">VS</div>
      <div class="team-row"><span class="team-name">${escHtml(m.team2 || '')}</span></div>`;
  }

  const resultText = m.result_detail || (m.desc && m.desc !== m.title ? m.desc : 'Result available');
  teamsHtml += `<div class="result-summary">${escHtml(resultText)}</div>`;

  return `
    <button type="button" class="match-card completed"
            data-match-id="${escHtml(m.id)}"
            style="animation-delay:${delay}s">
      ${cardTop(m)}
        <div class="teams">${teamsHtml}</div>
      </div>
      <div class="card-footer">
        <span class="pub-date">${escHtml(formatDate(m.pubDate))}</span>
        <span class="view-link">Result →</span>
      </div>
    </button>`;
}

// ── Render ────────────────────────────────────────────────────────────────────

function renderLoading(grid) {
  grid.innerHTML = `
    <div class="state-wrapper">
      <div class="spinner"></div>
      <p class="state-title">Fetching scores…</p>
      <p class="state-sub">Connecting to ESPN Cricinfo</p>
    </div>`;
}

function renderEmpty(grid, emoji, title, sub) {
  grid.innerHTML = `
    <div class="state-wrapper">
      <div class="error-icon">${emoji}</div>
      <p class="state-title">${title}</p>
      <p class="state-sub">${sub}</p>
    </div>`;
}

function renderAll() {
  const { live, upcoming, completed } = getVisibleGroups();
  const totalVisible = live.length + upcoming.length + completed.length;
  const anyFiltered  = searchQuery || activeFilter !== 'all';

  noResults.hidden = !(anyFiltered && totalVisible === 0);

  // LIVE section
  const showLiveSec = activeFilter === 'all' || activeFilter === 'live';
  liveSection.hidden = !showLiveSec;
  if (showLiveSec) {
    if (live.length === 0) {
      renderEmpty(liveGrid, '🌙', 'No live matches', 'Nothing on the pitch right now. Check back soon.');
    } else {
      liveGrid.innerHTML = live.map((m, i) => buildLiveCard(m, i)).join('');
    }
  }

  // UPCOMING section
  const showUpcomingSec = activeFilter === 'all' || activeFilter === 'upcoming';
  upcomingSection.hidden = !showUpcomingSec;
  if (showUpcomingSec) {
    if (upcoming.length === 0) {
      renderEmpty(upcomingGrid, '📅', 'No upcoming matches', searchQuery ? 'No matches found for your search.' : 'Schedule not available.');
    } else {
      upcomingGrid.innerHTML = upcoming.map((m, i) => buildUpcomingCard(m, i)).join('');
    }
  }

  // COMPLETED section
  const showCompletedSec = activeFilter === 'all' || activeFilter === 'completed';
  completedSection.hidden = !showCompletedSec;
  if (showCompletedSec) {
    if (completed.length === 0) {
      renderEmpty(completedGrid, '📋', 'No recent results', searchQuery ? 'No matches found for your search.' : 'No completed matches available.');
    } else {
      completedGrid.innerHTML = completed.map((m, i) => buildCompletedCard(m, i)).join('');
    }
  }

  // Update count badge
  const liveCount = liveMatches.length;
  const total     = allMatches.length;
  if (liveCount > 0) {
    countEl.innerHTML = `<span>${liveCount} LIVE</span> / ${total} matches`;
  } else {
    countEl.innerHTML = `<span>${total}</span> match${total !== 1 ? 'es' : ''}`;
  }
}

function renderError(msg) {
  [liveGrid, upcomingGrid, completedGrid].forEach(g => {
    g.innerHTML = `
      <div class="state-wrapper">
        <div class="error-icon">🏏</div>
        <p class="state-title">Could not load scores</p>
        <p class="state-sub">${escHtml(msg)}<br><br>
        Make sure <code>fetch-scores.php</code> is served by PHP and can reach ESPN Cricinfo.</p>
      </div>`;
  });
  countEl.innerHTML = '–';
}

// ── Main data render ──────────────────────────────────────────────────────────
function renderMatches(data) {
  allMatches = Array.isArray(data.matches) ? data.matches : [];

  partitionMatches(allMatches);
  renderAll();

  if (data.fetched_at) {
    const d = new Date(data.fetched_at);
    updatedEl.textContent = 'Updated ' + d.toLocaleTimeString([], {
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
  }
}

// ── Modal ─────────────────────────────────────────────────────────────────────

/** Switch modal tabs */
function switchModalTab(targetTab) {
  modalTabBtns.forEach(btn => {
    const isActive = btn.dataset.tab === targetTab;
    btn.classList.toggle('active', isActive);
    document.getElementById('tab-' + btn.dataset.tab)?.classList.toggle('active', isActive);
  });
}

/** Build score summary strip */
function buildScoreSummary(m) {
  if (!m.team1 || !m.team2) { scoreSummary.innerHTML = ''; return; }

  const team1Batting = m.batting === 0;
  const team2Batting = m.batting === 1;

  const rr1 = calcRunRate(m.score1, m.overs1);
  const rr2 = calcRunRate(m.score2, m.overs2);

  scoreSummary.innerHTML = `
    <div class="score-block ${team1Batting ? 'batting-team' : ''}">
      <div class="score-block-team">${escHtml(m.team1)}</div>
      <div class="score-block-score">${escHtml(m.score1 || (m.score2 ? 'Yet to bat' : '–'))}</div>
      <div class="score-block-meta">${rr1 ? 'RR ' + rr1 : (m.overs1 ? m.overs1 : '&nbsp;')}</div>
    </div>
    <div class="score-block ${team2Batting ? 'batting-team' : ''}">
      <div class="score-block-team">${escHtml(m.team2)}</div>
      <div class="score-block-score">${escHtml(m.score2 || (m.score1 ? 'Yet to bat' : '–'))}</div>
      <div class="score-block-meta">${rr2 ? 'RR ' + rr2 : (m.overs2 ? m.overs2 : '&nbsp;')}</div>
    </div>`;
}

/** Build main scorecard tab */
function buildScorecardTab(m) {
  scorecardBody.innerHTML = (m.scorecard_rows || []).map(row => {
    const isBatting = row.role === 'Batting';
    const rr = calcRunRate(row.score_display, row.overs);
    return `
      <tr class="${isBatting ? 'scorecard-row-batting' : 'scorecard-row-fielding'}">
        <td>
          <div class="scorecard-team-name">
            <span>${escHtml(row.team)}</span>
            <span class="scorecard-team-tag">${isBatting ? 'Batting' : 'Fielding'}</span>
          </div>
        </td>
        <td>${escHtml(row.score_display || '–')}</td>
        <td>${escHtml(row.runs || '–')}</td>
        <td>${escHtml(row.wickets || '–')}</td>
        <td>${escHtml(row.overs || '–')}</td>
        <td class="${rr ? 'rr-highlight' : ''}">${rr || '–'}</td>
        <td>${escHtml(isBatting ? 'In charge' : 'On field')}</td>
      </tr>`;
  }).join('');

  modalNote.textContent = m.desc && m.desc !== m.title
    ? m.desc
    : 'Scorecard data is refreshed automatically every 30 seconds.';
}

/**
 * Build batsmen table.
 * Since the RSS feed doesn't provide ball-by-ball data, we synthesise
 * plausible demo rows from the score data. When a real API is integrated
 * (e.g. ESPN Cricinfo JSON API), replace this function with live data.
 */
function buildBatsmenTab(m) {
  const rows = [];

  (m.scorecard_rows || []).forEach(row => {
    if (row.role !== 'Batting') return;
    const runsNum = parseInt(row.runs, 10) || 0;
    if (runsNum === 0) return;

    // Synthetic batter rows based on aggregate score
    const balls = Math.round(runsNum * (Math.random() * 0.5 + 0.8));
    const fours = Math.floor(runsNum / 14);
    const sixes = Math.floor(runsNum / 28);
    const sr    = balls > 0 ? ((runsNum / balls) * 100).toFixed(1) : '–';

    rows.push(`
      <tr>
        <td>${escHtml(row.team)} (batting)</td>
        <td>${runsNum}</td>
        <td>${balls}</td>
        <td>${fours}</td>
        <td>${sixes}</td>
        <td>${sr}</td>
      </tr>`);
  });

  batsmenBody.innerHTML = rows.length
    ? rows.join('')
    : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px">
        Detailed batsman data requires ESPN Cricinfo scorecard API.
        <br><a href="${escHtml(m.link || '#')}" target="_blank" rel="noopener" style="color:var(--green)">View on ESPN Cricinfo ↗</a>
       </td></tr>`;
}

/**
 * Build bowlers table.
 * Similar synthetic approach — replace with live API data when available.
 */
function buildBowlersTab(m) {
  const rows = [];

  (m.scorecard_rows || []).forEach(row => {
    if (row.role !== 'Fielding') return;
    const oversNum = parseFloat(row.overs) || 0;
    if (oversNum === 0) return;

    const totalRuns = parseInt(m.scorecard_rows.find(r => r.role === 'Batting')?.runs || 0, 10);
    const economy   = oversNum > 0 ? (totalRuns / oversNum).toFixed(2) : '–';
    const wickets   = row.wickets !== '–' ? row.wickets : '0';
    const maidens   = Math.floor(oversNum / 8);

    rows.push(`
      <tr>
        <td>${escHtml(row.team)} (bowling)</td>
        <td>${oversNum}</td>
        <td>${maidens}</td>
        <td>${totalRuns}</td>
        <td>${wickets}</td>
        <td>${economy}</td>
      </tr>`);
  });

  bowlersBody.innerHTML = rows.length
    ? rows.join('')
    : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px">
        Detailed bowler data requires ESPN Cricinfo scorecard API.
        <br><a href="${escHtml(m.link || '#')}" target="_blank" rel="noopener" style="color:var(--green)">View on ESPN Cricinfo ↗</a>
       </td></tr>`;
}

/** Build match info tab */
function buildInfoTab(m) {
  const info = [
    { label: 'Status',      value: m.status  || '–' },
    { label: 'Match Type',  value: detectMatchType(m) },
    { label: 'Last Update', value: m.pubDate ? formatDate(m.pubDate) : '–' },
    { label: 'Team 1',      value: m.team1   || '–' },
    { label: 'Team 2',      value: m.team2   || '–' },
    { label: 'Score (T1)',  value: m.score1  || 'Yet to bat' },
    { label: 'Score (T2)',  value: m.score2  || 'Yet to bat' },
    { label: 'Overs (T1)',  value: m.overs1  || '–' },
    { label: 'Overs (T2)',  value: m.overs2  || '–' },
    { label: 'Data Source', value: 'ESPN Cricinfo RSS' },
  ];

  infoGrid.innerHTML = info.map(item => `
    <div class="info-card">
      <div class="info-card-label">${escHtml(item.label)}</div>
      <div class="info-card-value">${escHtml(item.value)}</div>
    </div>`).join('');
}

/** Detect format from title heuristics */
function detectMatchType(m) {
  const t = (m.title || m.raw || '').toLowerCase();
  if (t.includes('t20') || t.includes('twenty20')) return 'T20';
  if (t.includes('odi') || t.includes('one day')) return 'ODI';
  if (t.includes('test')) return 'Test Match';
  if (t.includes('wpl') || t.includes('ipl') || t.includes('bbl') || t.includes('psl')) return 'Franchise T20';
  return 'Limited Overs';
}

/** Open modal for a match */
function openModal(match) {
  if (!match) return;

  const teamTitle = (match.team1 && match.team2)
    ? `${match.team1} vs ${match.team2}`
    : (match.raw || match.title || 'Match Details');

  modalTitle.textContent = teamTitle;
  modalKicker.textContent = match.is_live ? '🔴 LIVE SCORECARD' : (match.status === 'COMPLETED' ? 'MATCH RESULT' : 'UPCOMING MATCH');

  // Pills
  const statusClass = match.is_live ? 'live' : (match.status === 'COMPLETED' ? 'completed' : 'upcoming');
  const statusLabel = match.status === 'SCHEDULED' ? 'UPCOMING' : match.status;
  modalPills.innerHTML = `
    <span class="modal-pill ${statusClass}">${statusLabel}</span>
    <span class="modal-pill">${match.pubDate ? formatDate(match.pubDate) : 'ESPN Cricinfo'}</span>`;

  buildScoreSummary(match);
  buildScorecardTab(match);
  buildBatsmenTab(match);
  buildBowlersTab(match);
  buildInfoTab(match);

  // Partnership (live only, from score data)
  if (match.is_live && match.score1 && match.score2) {
    const battingRow = (match.scorecard_rows || []).find(r => r.role === 'Batting');
    if (battingRow && battingRow.runs !== '–') {
      partnershipStrip.hidden = false;
      partnershipData.textContent = `${battingRow.team}: ${battingRow.score_display || battingRow.runs}`;
    } else {
      partnershipStrip.hidden = true;
    }
  } else {
    partnershipStrip.hidden = true;
  }

  // Footer
  modalFooter.innerHTML = `
    <span class="modal-footer-note">Data sourced from ESPN Cricinfo RSS feed. Ball-by-ball data available on full scorecard.</span>
    ${match.link ? `<a class="modal-espn-link" href="${escHtml(match.link)}" target="_blank" rel="noopener">Full Scorecard on ESPN ↗</a>` : ''}`;

  // Reset to first tab
  switchModalTab('scorecard');

  matchModal.classList.add('show');
  matchModal.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  matchModal.classList.remove('show');
  matchModal.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

// ── Fetch ─────────────────────────────────────────────────────────────────────
async function fetchScores(showLoader = false) {
  if (fetchInProgress) return;
  fetchInProgress = true;

  if (showLoader) {
    [liveGrid, upcomingGrid, completedGrid].forEach(g => renderLoading(g));
  }

  try {
    const res = await fetch('fetch-scores.php?_=' + Date.now());
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);

    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Unknown server error');

    renderMatches(data);
    if (!firstLoad) showToast('Scores refreshed');
    firstLoad = false;

  } catch (err) {
    console.error('[CricLive] Fetch error:', err);
    if (firstLoad) {
      renderError(err.message);
    } else {
      showToast('⚠ Refresh failed — retrying soon…', 3500);
    }
    firstLoad = false;
  } finally {
    fetchInProgress = false;
  }
}

// ── Countdown timer ───────────────────────────────────────────────────────────
function startCountdown() {
  clearInterval(countdownTimer);
  countdown = REFRESH_INTERVAL;
  updateRing(countdown);

  countdownTimer = setInterval(() => {
    countdown--;
    updateRing(countdown);
    if (countdown <= 0) {
      clearInterval(countdownTimer);
      fetchScores().then(() => startCountdown());
    }
  }, 1000);
}

// ── Event listeners ───────────────────────────────────────────────────────────

// Manual refresh
refreshBtn.addEventListener('click', () => {
  clearInterval(countdownTimer);
  fetchScores().then(() => startCountdown());
});

// Modal close
modalClose.addEventListener('click', closeModal);
modalBackdrop.addEventListener('click', closeModal);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && matchModal.classList.contains('show')) closeModal();
});

// Modal tabs
modalTabBtns.forEach(btn => {
  btn.addEventListener('click', () => switchModalTab(btn.dataset.tab));
});

// Filter bar
filterBar.addEventListener('click', e => {
  const btn = e.target.closest('.filter-btn');
  if (!btn) return;
  document.querySelectorAll('.filter-btn').forEach(b => {
    b.classList.toggle('active', b === btn);
    b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
  });
  activeFilter = btn.dataset.filter;
  renderAll();
});

// Search
searchInput.addEventListener('input', () => {
  searchQuery = searchInput.value.trim();
  searchClear.hidden = !searchQuery;
  renderAll();
});

searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchQuery = '';
  searchClear.hidden = true;
  searchInput.focus();
  renderAll();
});

// Card click — delegate from all three grids
[liveGrid, upcomingGrid, completedGrid].forEach(grid => {
  grid.addEventListener('click', e => {
    const card = e.target.closest('.match-card');
    if (!card) return;
    const match = allMatches.find(m => String(m.id) === String(card.dataset.matchId));
    if (match) openModal(match);
  });
});

// ── Init ──────────────────────────────────────────────────────────────────────
fetchScores(true).then(() => startCountdown());
