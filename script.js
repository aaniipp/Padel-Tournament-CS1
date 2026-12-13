/* ============================================================
   PADEL TOURNAMENT PLATFORM — script.js
   Local Tournament & Match Engine
   ============================================================
   TABLE OF CONTENTS:
   1. CONSTANTS & STORAGE KEYS
   2. MATCH ENGINE (State, Points, Games, Sets, Tiebreak)
   3. UNDO / REDO HISTORY SYSTEM
   4. MATCH STORAGE & LOGGING
   5. PLAYER MANAGEMENT (CRUD)
   6. TOURNAMENT ENGINE (Americano, Mexicano, Courts, Plate)
   7. TOURNAMENT STORAGE
   8. UI RENDERERS (Home, Match, Standings, Setup)
   9. UI DIALOGS & WIZARDS (Modals, Toasts, Match & Tourney Setup)
   10. SYSTEM HELPERS (Haptic, Confetti, Theme)
   11. APPLICATION ROUTING & INITIALIZATION
   ============================================================ */

'use strict';

/* ============================================================
   1. CONSTANTS & STORAGE KEYS
   ============================================================ */
const POINT_SEQ      = ['0', '15', '30', '40'];
const GAMES_TO_SET   = 6;
const TIEBREAK_GAMES = 6;   // 6-6 triggers tiebreak
const TIEBREAK_WIN   = 7;   // First to 7 (lead by 2)
const SUPERTB_WIN    = 10;  // First to 10 (lead by 2)
const MIN_LEAD       = 2;
const SETS_TO_WIN    = 2;   // Best of 3 sets
const MAX_UNDO       = 50;

const LS = {
    MATCH:      'pt_match',
    PLAYERS:    'pt_players',
    MATCH_LOG:  'pt_match_log',
    TOURNAMENT: 'pt_tournament',
};


/* ============================================================
   2. MATCH ENGINE (State, Points, Games, Sets, Tiebreak)
   ============================================================ */
let matchState   = createEmptyMatch();
let matchHistory = [];

/**
 * Creates default state object for a fresh match.
 */
function createEmptyMatch() {
    return {
        pointsA:          0,
        pointsB:          0,
        gamesA:           0,
        gamesB:           0,
        setsA:            0,
        setsB:            0,
        setHistory:       [],
        tiebreakMode:     false,   // false | 'tiebreak' | 'supertiebreak'
        tbPointsA:        0,
        tbPointsB:        0,
        serverTeam:       'A',
        totalGamesPlayed: 0,
        status:           'idle',  // 'idle' | 'active' | 'finished'
        winner:           null,
        config: {
            teamA:         'Team A',
            teamB:         'Team B',
            deuceMode:     'golden',  // 'advantage' | 'golden' | 'star'
            superTiebreak: true,
        }
    };
}

/**
 * Deuce rules (FIP Rules of Padel 2026):
 *  - advantage: win by two points, unlimited deuces
 *  - golden:    at the first deuce, one deciding point wins the game
 *  - star:      advantage for two deuces; at the third deuce one deciding point ("Star Point")
 */
const DEUCE_MODES = {
    advantage: { label: 'Advantage',            decidingDeuce: Infinity },
    golden:    { label: 'Golden Point',         decidingDeuce: 1 },
    star:      { label: 'Star Point (FIP 2026)', decidingDeuce: 3 },
};

/** Deuce mode of a match config; older saved matches only had goldenPoint. */
function getDeuceMode(cfg) {
    if (cfg.deuceMode && DEUCE_MODES[cfg.deuceMode]) return cfg.deuceMode;
    return cfg.goldenPoint === false ? 'advantage' : 'golden';
}

/** Which deuce the score is at (1, 2, 3, …), or 0 when not level at 40 or more. */
function getDeuceNumber(pA, pB) {
    return pA === pB && pA >= 3 ? pA - 2 : 0;
}

/** True when the next point decides the game (golden or star point). */
function isDecidingPoint(s) {
    const n = getDeuceNumber(s.pointsA, s.pointsB);
    return n > 0 && n >= DEUCE_MODES[getDeuceMode(s.config)].decidingDeuce;
}

function cloneMatch(s) {
    return JSON.parse(JSON.stringify(s));
}

/** Escapes user text (player, team, tournament names) for innerHTML templates. */
function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
}

/**
 * Score point for Team A or Team B.
 */
function scorePoint(team) {
    if (matchState.status !== 'active') return;
    saveSnapshot();

    if (matchState.tiebreakMode) {
        scoreTbPoint(team);
    } else {
        scoreRegularPoint(team);
    }

    renderMatchPage();
    saveMatch();
}

/**
 * Points are counted as plain numbers (0, 1, 2, 3 = 40, 4+ = advantage zone);
 * getPointLabels() turns them into 15 / 30 / 40 / AD.
 */
function scoreRegularPoint(team) {
    const s = matchState;

    // Golden / Star Point: the point played at the deciding deuce wins the game
    if (isDecidingPoint(s)) {
        winGame(team);
        return;
    }

    if (team === 'A') s.pointsA++;
    else s.pointsB++;

    // Game won with at least 4 points and a 2-point lead (e.g. 40-15 → game, AD → game)
    const hi = Math.max(s.pointsA, s.pointsB);
    const lo = Math.min(s.pointsA, s.pointsB);
    if (hi >= 4 && hi - lo >= 2) winGame(team);
}

function scoreTbPoint(team) {
    const s      = matchState;
    const target = s.tiebreakMode === 'supertiebreak' ? SUPERTB_WIN : TIEBREAK_WIN;

    if (team === 'A') s.tbPointsA++;
    else s.tbPointsB++;

    const pA = s.tbPointsA;
    const pB = s.tbPointsB;

    if ((pA >= target || pB >= target) && Math.abs(pA - pB) >= MIN_LEAD) {
        winGame(pA > pB ? 'A' : 'B');
    } else {
        // Service rotation: after 1st point, then every 2 points
        const total = pA + pB;
        if (total === 1 || total % 2 === 1) {
            matchState.serverTeam = matchState.serverTeam === 'A' ? 'B' : 'A';
        }
    }
}

function winGame(team) {
    const s = matchState;
    const wasTiebreak = s.tiebreakMode;
    s.pointsA = 0;
    s.pointsB = 0;

    if (team === 'A') s.gamesA++;
    else s.gamesB++;

    s.totalGamesPlayed++;
    rotateService();

    // A (super) tiebreak game always decides the set (e.g. 7-6)
    if (wasTiebreak) winSet(team);
    else checkSetWin();

    if (s.status === 'active') checkChangeEnds(s.totalGamesPlayed);
}

function checkSetWin() {
    const s  = matchState;
    const gA = s.gamesA;
    const gB = s.gamesB;

    // 6-6 Triggers Tiebreak
    if (gA === TIEBREAK_GAMES && gB === TIEBREAK_GAMES) {
        enterTiebreak('tiebreak');
        return;
    }

    const winner = (gA >= GAMES_TO_SET && gA - gB >= MIN_LEAD) ? 'A'
                 : (gB >= GAMES_TO_SET && gB - gA >= MIN_LEAD) ? 'B'
                 : null;

    if (winner) winSet(winner);
}

function winSet(team) {
    const s = matchState;
    const entry = { a: s.gamesA, b: s.gamesB };
    if (s.tiebreakMode === 'tiebreak') {
        entry.tbA = s.tbPointsA;
        entry.tbB = s.tbPointsB;
    } else if (s.tiebreakMode === 'supertiebreak') {
        // Super tiebreak replaces the deciding set: record its points, e.g. [10-8]
        entry.a   = s.tbPointsA;
        entry.b   = s.tbPointsB;
        entry.stb = true;
    }
    s.setHistory.push(entry);
    s.tiebreakMode = false;
    s.tbPointsA    = 0;
    s.tbPointsB    = 0;

    if (team === 'A') s.setsA++;
    else s.setsB++;

    s.gamesA = 0;
    s.gamesB = 0;

    if (s.setsA >= SETS_TO_WIN || s.setsB >= SETS_TO_WIN) {
        finishMatch(team);
        return;
    }

    // At one set all, the deciding set is played as a super tiebreak
    if (s.config.superTiebreak && s.setsA === 1 && s.setsB === 1) {
        enterTiebreak('supertiebreak');
    }
}

function finishMatch(team) {
    matchState.status = 'finished';
    matchState.winner = team;
    appendMatchLog();
    saveMatch();
    showConfetti();
    haptic([80, 40, 80, 40, 80]);
    const name = team === 'A' ? matchState.config.teamA : matchState.config.teamB;
    showToast(`🏆 ${name} Wins!`, 'success', 3000);
    renderMatchPage();
}

/** Formats one set for display: 6–4, 7–6(5), [10–8] */
function formatSet(h) {
    if (h.stb) return `[${h.a}–${h.b}]`;
    if (h.tbA !== undefined) return `${h.a}–${h.b}(${Math.min(h.tbA, h.tbB)})`;
    return `${h.a}–${h.b}`;
}

function enterTiebreak(mode) {
    matchState.tiebreakMode = mode;
    matchState.tbPointsA    = 0;
    matchState.tbPointsB    = 0;
    const label = mode === 'supertiebreak' ? '🔥 Super Tiebreak! First to 10' : '⚡ Tiebreak! First to 7';
    showToast(label, 'warning', 2000);
    haptic([30, 20, 30]);
}

function rotateService() {
    matchState.serverTeam = matchState.serverTeam === 'A' ? 'B' : 'A';
}

function checkChangeEnds(totalGames) {
    if (totalGames % 2 === 1) {
        haptic([50, 30, 50, 30, 50]);
        showModal('🔄 Change Ends!', 'Players switch sides. Ready to continue?', 'Ready ✓', false, false);
    }
}

function getPointLabels() {
    const s = matchState;
    if (s.tiebreakMode) return { a: String(s.tbPointsA), b: String(s.tbPointsB) };
    const pA = s.pointsA;
    const pB = s.pointsB;
    if (pA >= 3 && pB >= 3) {
        if (pA === pB) {
            if (!isDecidingPoint(s)) return { a: '40', b: '40' };
            return getDeuceMode(s.config) === 'star' ? { a: '★', b: '★' } : { a: 'GP', b: 'GP' };
        }
        return pA > pB ? { a: 'AD', b: '40' } : { a: '40', b: 'AD' };
    }
    return { a: POINT_SEQ[pA] || '0', b: POINT_SEQ[pB] || '0' };
}

/** Badge for the current deuce situation, or '' when there is none. */
function getDeuceBadge(s) {
    const n = getDeuceNumber(s.pointsA, s.pointsB);
    if (!n) return '';
    if (isDecidingPoint(s)) {
        return getDeuceMode(s.config) === 'star'
            ? '<span class="badge badge-gold" title="Receiving pair chooses the side to receive from">⭐ Star Point</span>'
            : '<span class="badge badge-gold">👑 Golden Point</span>';
    }
    return `<span class="badge badge-muted">Deuce${n > 1 ? ' ' + n : ''}</span>`;
}


/* ============================================================
   3. UNDO / REDO HISTORY SYSTEM
   ============================================================ */
function saveSnapshot() {
    matchHistory.push(cloneMatch(matchState));
    if (matchHistory.length > MAX_UNDO) matchHistory.shift();
}

function undo() {
    if (!matchHistory.length) {
        showToast('Nothing to undo', 'warning');
        return;
    }
    matchState = matchHistory.pop();
    haptic(40);
    showToast('↩ Undone');
    renderMatchPage();
    saveMatch();
}

function canUndo() {
    return matchHistory.length > 0;
}


/* ============================================================
   4. MATCH STORAGE & LOGGING
   ============================================================ */
function saveMatch() {
    try {
        localStorage.setItem(LS.MATCH, JSON.stringify({ state: matchState, history: matchHistory }));
    } catch (e) {
        console.error('Failed to save match:', e);
    }
}

function loadMatch() {
    try {
        const d = JSON.parse(localStorage.getItem(LS.MATCH) || 'null');
        if (!d) return false;
        matchState   = d.state   || createEmptyMatch();
        matchHistory = d.history || [];
        return true;
    } catch (e) {
        return false;
    }
}

function getMatchLog() {
    try {
        return JSON.parse(localStorage.getItem(LS.MATCH_LOG) || '[]');
    } catch (e) {
        return [];
    }
}

function appendMatchLog() {
    const s = matchState;
    if (s.status !== 'finished' || s.logged) return;   // save each match only once
    s.logged = true;
    const log = getMatchLog();
    log.unshift({
        id:         `m_${Date.now()}`,
        teamA:      s.config.teamA,
        teamB:      s.config.teamB,
        winner:     s.winner === 'A' ? s.config.teamA : s.winner === 'B' ? s.config.teamB : null,
        setsA:      s.setsA,
        setsB:      s.setsB,
        setHistory: s.setHistory,
        date:       new Date().toISOString()
    });
    try {
        localStorage.setItem(LS.MATCH_LOG, JSON.stringify(log.slice(0, 50)));
    } catch (e) {}
}

function clearMatchLog() {
    localStorage.removeItem(LS.MATCH_LOG);
}

function startNewMatch(cfg = {}) {
    matchState   = createEmptyMatch();
    matchHistory = [];
    Object.assign(matchState.config, {
        teamA:         cfg.teamA         || 'Team A',
        teamB:         cfg.teamB         || 'Team B',
        deuceMode:     DEUCE_MODES[cfg.deuceMode] ? cfg.deuceMode : 'golden',
        superTiebreak: cfg.superTiebreak !== false,
    });
    matchState.serverTeam = cfg.firstServer || 'A';
    matchState.status     = 'active';
    saveMatch();
    renderMatchPage();
    showToast('🎾 Match started!', 'success');
    navigateTo('match');
}


/* ============================================================
   5. PLAYER MANAGEMENT (CRUD)
   ============================================================ */
function getPlayers() {
    try {
        return JSON.parse(localStorage.getItem(LS.PLAYERS) || '[]');
    } catch (e) {
        return [];
    }
}

function savePlayers(arr) {
    try {
        localStorage.setItem(LS.PLAYERS, JSON.stringify(arr));
    } catch (e) {}
}

function addPlayer(name) {
    const trimmed = (name || '').trim();
    if (!trimmed) return null;
    const players = getPlayers();
    if (players.some(p => p.name.toLowerCase() === trimmed.toLowerCase())) return null;
    const player = { id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name: trimmed };
    players.push(player);
    savePlayers(players);
    return player;
}

function deletePlayer(id) {
    savePlayers(getPlayers().filter(p => p.id !== id));
}

function updatePlayer(id, name) {
    const players = getPlayers();
    const p = players.find(p => p.id === id);
    if (p) {
        p.name = name.trim();
        savePlayers(players);
    }
}


/* ============================================================
   6. TOURNAMENT ENGINE (Americano, Mexicano, Courts, Plate)
   ============================================================ */
let T = createEmptyTournament();

function createEmptyTournament() {
    return {
        id:           null,
        name:         '',
        format:       'americano',
        status:       'setup',
        createdAt:    null,
        players:      [],
        courts:       [],
        matches:      [],
        plateBracket: [],
        currentRound: 0,
        totalRounds:  0,
        config: {
            courtsCount:    2,
            roundsCount:    4,
            pointsPerMatch: 21,
            plateBracket:   true,
        }
    };
}

function getPlayerName(id) {
    return T.players.find(p => p.id === id)?.name
        || getPlayers().find(p => p.id === id)?.name
        || id;
}

function getTeamLabel(ids) {
    return ids.map(id => getPlayerName(id)).join(' & ');
}

/** Team label, escaped for use inside innerHTML templates. */
function teamHtml(ids) {
    return esc(getTeamLabel(ids));
}

function initCourts(count) {
    T.courts = Array.from({ length: count }, (_, i) => ({
        id:          `court_${i+1}`,
        name:        `Court ${i+1}`,
        status:      'available', // 'available' | 'in_use' | 'maintenance'
        matchId:     null,
        totalPlayed: 0,
    }));
}

function assignCourt(matchId, silent = false) {
    const court = T.courts.find(c => c.status === 'available');
    if (!court) {
        if (!silent) showToast('⚠️ No courts available!', 'warning');
        return null;
    }
    court.status  = 'in_use';
    court.matchId = matchId;
    const m = findMatch(matchId);
    if (m) {
        m.courtId   = court.id;
        m.courtName = court.name;
        m.status    = 'in_progress';
        m.startedAt = new Date().toISOString();
    }
    saveTournament();
    renderTournamentPage();
    return court;
}

function releaseCourt(courtId) {
    const court = T.courts.find(c => c.id === courtId);
    if (!court) return;
    court.totalPlayed++;
    court.status  = 'available';
    court.matchId = null;
    saveTournament();
}

/**
 * Puts waiting matches on free courts: current-round matches first,
 * then consolation (plate) matches.
 */
function fillFreeCourts() {
    const waiting = [...getRoundMatches(T.currentRound), ...T.plateBracket]
        .filter(m => m.status === 'pending');
    for (const m of waiting) {
        if (!assignCourt(m.id, true)) break;
    }
}

function getCourtsInfo() {
    return {
        all:         T.courts,
        available:   T.courts.filter(c => c.status === 'available').length,
        inUse:       T.courts.filter(c => c.status === 'in_use').length,
        maintenance: T.courts.filter(c => c.status === 'maintenance').length,
    };
}

function makeMatch({ round, phase, teamA, teamB }) {
    return {
        id:          `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        round,
        phase,
        teamA:       [...teamA],
        teamB:       [...teamB],
        courtId:     null,
        courtName:   null,
        scoreA:      0,
        scoreB:      0,
        winnerId:    null,
        status:      'pending',
        startedAt:   null,
        completedAt: null,
    };
}

function findMatch(id) {
    return T.matches.find(m => m.id === id) || T.plateBracket.find(m => m.id === id) || null;
}

function getRoundMatches(round) {
    return T.matches.filter(m => m.round === round);
}

function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function buildRelMap(players) {
    const m = {};
    players.forEach(p => {
        m[p.id] = {};
        players.forEach(q => { if (q.id !== p.id) m[p.id][q.id] = 0; });
    });
    return m;
}

function incrRel(map, a, b) {
    if (!map[a]) map[a] = {};
    if (!map[b]) map[b] = {};
    map[a][b] = (map[a][b] || 0) + 1;
    map[b][a] = (map[b][a] || 0) + 1;
}

/* ── Fair Sit-out Rotation ───────────────────────────────── */
/**
 * Chooses who rests this round when not everyone fits on the courts:
 * players who rested least so far go first, then players who did not rest
 * last round; remaining ties are random.
 * @returns {Set<string>} ids of the players who sit out
 */
function pickSitters(ids, sitCount, lastSat, k) {
    if (k <= 0) return new Set();
    const order = shuffle(ids).sort((a, b) =>
        (sitCount[a] || 0) - (sitCount[b] || 0)
        || (lastSat.has(a) ? 1 : 0) - (lastSat.has(b) ? 1 : 0)
    );
    return new Set(order.slice(0, k));
}

/** Sit-out counts from the main-draw rounds played before `round`. */
function getSitHistory(round) {
    const sitCount = {};
    let lastSat    = new Set();
    for (let r = 1; r < round; r++) {
        const playing = new Set(getRoundMatches(r).flatMap(m => [...m.teamA, ...m.teamB]));
        lastSat = new Set(T.players.filter(p => !playing.has(p.id)).map(p => p.id));
        lastSat.forEach(id => { sitCount[id] = (sitCount[id] || 0) + 1; });
    }
    return { sitCount, lastSat };
}

/** Players resting in a main-draw round. */
function getRestingPlayers(round) {
    const playing = new Set(getRoundMatches(round).flatMap(m => [...m.teamA, ...m.teamB]));
    return T.players.filter(p => !playing.has(p.id));
}

/* ── Americano Draw Generation ───────────────────────────── */
function generateAmericanoDraw(players, courtsCount, roundsCount) {
    if (players.length < 4) throw new Error('Need at least 4 players');
    const matchesPerRound = Math.min(Math.floor(players.length / 4), courtsCount);
    const partnerMap  = buildRelMap(players);
    const opponentMap = buildRelMap(players);
    const allRounds   = [];
    const sitCount    = {};
    let lastSat       = new Set();

    for (let r = 0; r < roundsCount; r++) {
        const sitters = pickSitters(players.map(p => p.id), sitCount, lastSat,
                                    players.length - matchesPerRound * 4);
        sitters.forEach(id => { sitCount[id] = (sitCount[id] || 0) + 1; });
        lastSat = sitters;

        const active = players.filter(p => !sitters.has(p.id));
        const roundMatches = generateOneRound(active, matchesPerRound, partnerMap, opponentMap, r + 1);
        roundMatches.forEach(m => {
            incrRel(partnerMap, m.teamA[0], m.teamA[1]);
            incrRel(partnerMap, m.teamB[0], m.teamB[1]);
            [m.teamA[0], m.teamA[1]].forEach(a =>
                [m.teamB[0], m.teamB[1]].forEach(b => incrRel(opponentMap, a, b))
            );
        });
        allRounds.push(roundMatches);
    }
    return allRounds;
}

function generateOneRound(players, matchCount, pMap, oMap, round) {
    const matches = [];
    const used    = new Set();
    const ids     = shuffle(players.map(p => p.id));

    for (let m = 0; m < matchCount; m++) {
        const avail = ids.filter(id => !used.has(id));
        if (avail.length < 4) break;

        const group = bestGroupOfFour(avail, pMap);
        if (!group) break;
        const [p1, p2, p3, p4] = group;

        const pairings = [
            { a: [p1, p2], b: [p3, p4] },
            { a: [p1, p3], b: [p2, p4] },
            { a: [p1, p4], b: [p2, p3] },
        ];
        const best = pairings.reduce((acc, cur) => {
            const score = pairingPenalty(cur.a, cur.b, pMap, oMap);
            return score < acc.score ? { ...cur, score } : acc;
        }, { ...pairings[0], score: Infinity });

        matches.push(makeMatch({ round, phase: 'americano', teamA: best.a, teamB: best.b }));
        group.forEach(id => used.add(id));
    }
    return matches;
}

function bestGroupOfFour(available, pMap) {
    const cands = available.slice(0, 12);
    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < cands.length - 3; i++)
    for (let j = i + 1; j < cands.length - 2; j++)
    for (let k = j + 1; k < cands.length - 1; k++)
    for (let l = k + 1; l < cands.length; l++) {
        const g = [cands[i], cands[j], cands[k], cands[l]];
        let score = 0;
        for (let a = 0; a < 4; a++)
            for (let b = a + 1; b < 4; b++)
                score += (pMap[g[a]]?.[g[b]] || 0);
        if (score < bestScore) {
            bestScore = score;
            best = g;
        }
        if (bestScore === 0) return best;
    }
    return best;
}

function pairingPenalty(tA, tB, pMap, oMap) {
    const [a1, a2] = tA;
    const [b1, b2] = tB;
    const partner  = ((pMap[a1]?.[a2] || 0) + (pMap[b1]?.[b2] || 0)) * 10;
    const opponent = ([a1, a2].flatMap(a => [b1, b2].map(b => oMap[a]?.[b] || 0)).reduce((s, v) => s + v, 0)) * 5;
    return partner + opponent;
}

/* ── Mexicano Draw Generation ────────────────────────────── */
function generateMexicanoDraw(players, courtsCount, round, pMap) {
    const matchCount = Math.min(Math.floor(players.length / 4), courtsCount);

    // Rest players fairly first, then group the rest by standing
    const { sitCount, lastSat } = getSitHistory(round);
    const sitters = pickSitters(players.map(p => p.id), sitCount, lastSat,
                                players.length - matchCount * 4);
    const sorted = shuffle(players.filter(p => !sitters.has(p.id))).sort((a, b) =>
        b.points !== a.points ? b.points - a.points : (b.wins - b.losses) - (a.wins - a.losses)
    );
    const matches = [];

    for (let m = 0; m < matchCount; m++) {
        const base = m * 4;
        if (base + 3 >= sorted.length) break;
        const [p1, p2, p3, p4] = [sorted[base].id, sorted[base+1].id, sorted[base+2].id, sorted[base+3].id];
        const oMap = buildRelMap(players);
        const pairings = [
            { a: [p1, p2], b: [p3, p4] },
            { a: [p1, p3], b: [p2, p4] },
            { a: [p1, p4], b: [p2, p3] },
        ];
        const best = pairings.reduce((acc, cur) => {
            const score = pairingPenalty(cur.a, cur.b, pMap, oMap);
            return score < acc.score ? { ...cur, score } : acc;
        }, { ...pairings[0], score: Infinity });
        matches.push(makeMatch({ round, phase: 'mexicano', teamA: best.a, teamB: best.b }));
    }
    return matches;
}

/* ── Plate Bracket (Consolation) ─────────────────────────── */
function generatePlateBracket(round1Matches) {
    const losers = round1Matches
        .filter(m => m.status === 'completed' && m.winnerId)
        .map(m => m.winnerId === 'A' ? m.teamB : m.teamA);

    if (losers.length < 2) return [];
    const shuffled = shuffle(losers);
    const plates   = [];

    for (let i = 0; i + 1 < shuffled.length; i += 2) {
        const m = makeMatch({ round: 1, phase: 'plate', teamA: shuffled[i], teamB: shuffled[i+1] });
        plates.push(m);
        T.plateBracket.push(m);
    }
    saveTournament();
    return plates;
}

function completePlateMatch(matchId, sA, sB) {
    const m = T.plateBracket.find(x => x.id === matchId);
    if (!m) return;
    if (m.courtId) {
        const c = T.courts.find(x => x.id === m.courtId);
        if (c) m.courtName = c.name;
    }
    m.scoreA      = sA;
    m.scoreB      = sB;
    m.winnerId    = sA > sB ? 'A' : sB > sA ? 'B' : null;
    m.status      = 'completed';
    m.completedAt = new Date().toISOString();
    if (m.courtId) releaseCourt(m.courtId);
    fillFreeCourts();
    checkTournamentFinished();
    saveTournament();
}

/**
 * Rebuilds every player's points, W/D/L and +/- from the completed
 * main-draw matches, so an edited score is reflected everywhere.
 * Consolation (plate) matches do not count toward standings.
 */
function recomputeStandings() {
    T.players.forEach(p => {
        p.points = 0; p.pointDiff = 0; p.wins = 0; p.losses = 0; p.draws = 0;
    });

    const apply = (ids, pts, conceded, result) => ids.forEach(id => {
        const p = T.players.find(x => x.id === id);
        if (!p) return;
        p.points    += pts;
        p.pointDiff += pts - conceded;
        if (result === 'W') p.wins++;
        else if (result === 'L') p.losses++;
        else p.draws++;
    });

    T.matches.filter(m => m.status === 'completed').forEach(m => {
        const resA = m.winnerId === 'A' ? 'W' : m.winnerId === 'B' ? 'L' : 'D';
        const resB = m.winnerId === 'B' ? 'W' : m.winnerId === 'A' ? 'L' : 'D';
        apply(m.teamA, m.scoreA, m.scoreB, resA);
        apply(m.teamB, m.scoreB, m.scoreA, resB);
    });
}

/**
 * Changes the score of a match that is already completed.
 * Courts and rounds are untouched; standings are recalculated.
 */
function editResult(matchId, sA, sB) {
    const m = findMatch(matchId);
    if (!m || m.status !== 'completed') return;
    m.scoreA   = sA;
    m.scoreB   = sB;
    m.winnerId = sA > sB ? 'A' : sB > sA ? 'B' : null;
    m.editedAt = new Date().toISOString();
    recomputeStandings();
    saveTournament();
}

function recordResult(matchId, sA, sB) {
    const m = findMatch(matchId);
    if (!m) return;

    if (m.courtId) {
        const c = T.courts.find(x => x.id === m.courtId);
        if (c) m.courtName = c.name;
    }

    m.scoreA      = sA;
    m.scoreB      = sB;
    m.winnerId    = m.scoreA > m.scoreB ? 'A' : m.scoreB > m.scoreA ? 'B' : null;
    m.status      = 'completed';
    m.completedAt = new Date().toISOString();

    recomputeStandings();

    if (m.courtId) releaseCourt(m.courtId);

    const allDone = getRoundMatches(m.round).every(x => x.status === 'completed');
    if (allDone) onRoundComplete(m.round);
    else fillFreeCourts();

    saveTournament();
}

function onRoundComplete(round) {
    if (round === 1 && T.config.plateBracket && !T.plateBracket.length) {
        if (generatePlateBracket(getRoundMatches(1)).length) {
            showToast('🏅 Consolation Bracket open!', 'success');
        }
    }

    const next = round + 1;
    if (next <= T.totalRounds) {
        T.currentRound = next;

        if (T.format === 'mexicano') {
            const pMap = buildRelMap(T.players);
            T.matches.filter(m => m.status === 'completed').forEach(m => {
                incrRel(pMap, m.teamA[0], m.teamA[1]);
                incrRel(pMap, m.teamB[0], m.teamB[1]);
            });
            const nextMatches = generateMexicanoDraw(T.players, T.config.courtsCount, next, pMap);
            nextMatches.forEach(m => T.matches.push(m));
        }
        showToast(`🎾 Round ${next} starts!`, 'success');
    }

    fillFreeCourts();
    checkTournamentFinished();
    saveTournament();
    renderTournamentPage();
}

/**
 * Ends the tournament once the last round and every consolation match are done.
 */
function checkTournamentFinished() {
    if (T.status !== 'active') return;
    const mainDone = T.currentRound >= T.totalRounds
        && getRoundMatches(T.currentRound).every(m => m.status === 'completed');
    if (!mainDone) return;

    if (T.plateBracket.every(m => m.status === 'completed')) {
        T.status = 'finished';
        showToast('🏆 Tournament complete!', 'success', 3000);
        showConfetti();
    } else {
        showToast('⏳ Waiting for consolation matches', 'warning', 2500);
    }
}

function getTournamentStandings() {
    return [...T.players].sort((a, b) => {
        if (b.points    !== a.points)    return b.points    - a.points;
        if (b.pointDiff !== a.pointDiff) return b.pointDiff - a.pointDiff;
        return (b.wins || 0) - (a.wins || 0);
    });
}

function createAndStartTournament(cfg) {
    T = createEmptyTournament();
    T.id        = `t_${Date.now()}`;
    T.name      = cfg.name || 'Padel Open';
    T.format    = cfg.format || 'americano';
    T.status    = 'active';
    T.createdAt = new Date().toISOString();

    Object.assign(T.config, {
        courtsCount:    cfg.courtsCount    || 2,
        roundsCount:    cfg.roundsCount    || 4,
        pointsPerMatch: cfg.pointsPerMatch || 21,
        plateBracket:   cfg.plateBracket   !== false,
    });

    T.players = getPlayers().map(p => ({ ...p, points: 0, wins: 0, losses: 0, pointDiff: 0 }));

    if (T.players.length < 4) {
        showToast('Need at least 4 players!', 'warning');
        return;
    }

    initCourts(T.config.courtsCount);
    T.totalRounds  = T.config.roundsCount;
    T.currentRound = 1;

    if (T.format === 'americano') {
        const rounds = generateAmericanoDraw(T.players, T.config.courtsCount, T.config.roundsCount);
        T.matches    = rounds.flat();
    } else {
        const pMap   = buildRelMap(T.players);
        T.matches    = generateMexicanoDraw(T.players, T.config.courtsCount, 1, pMap);
    }

    fillFreeCourts();
    saveTournament();
    showToast(`🎾 ${T.name} started!`, 'success');
    navigateTo('standings');
}


/* ============================================================
   7. TOURNAMENT STORAGE
   ============================================================ */
function saveTournament() {
    try {
        localStorage.setItem(LS.TOURNAMENT, JSON.stringify(T));
    } catch (e) {}
}

function loadTournament() {
    try {
        const d = JSON.parse(localStorage.getItem(LS.TOURNAMENT) || 'null');
        if (d) T = d;
        return !!d;
    } catch (e) {
        return false;
    }
}


/* ============================================================
   8. UI RENDERERS (Home, Match, Standings, Setup)
   ============================================================ */

/* ── 8.1 HOME PAGE ───────────────────────────────────────── */
function renderHomePage() {
    const el = document.getElementById('home-content');
    if (!el) return;

    const hasTournament = T.status === 'active' && T.id;
    const hasLiveMatch  = matchState.status === 'active';
    const log = getMatchLog();
    const s   = matchState;

    // What is in progress comes first, so it can be resumed with one tap
    let resume = '';
    if (hasLiveMatch) {
        const pts = getPointLabels();
        resume += `
        <button class="resume-card" onclick="navigateTo('match')">
            <span class="resume-card-icon">⚡</span>
            <span class="resume-card-body">
                <span class="resume-card-kicker">Live match</span>
                <span class="resume-card-title" style="display:block;">${esc(s.config.teamA)} vs ${esc(s.config.teamB)}</span>
                <span class="resume-card-meta" style="display:block;">
                    <span>Sets ${s.setsA}–${s.setsB}</span> · <span>Games ${s.gamesA}–${s.gamesB}</span> · <span>Points ${esc(pts.a)}–${esc(pts.b)}</span>
                </span>
            </span>
            <span class="resume-card-go">Resume →</span>
        </button>`;
    }
    if (hasTournament) {
        const live = [...getRoundMatches(T.currentRound), ...T.plateBracket]
            .filter(m => m.status === 'in_progress').length;
        resume += `
        <button class="resume-card" onclick="navigateTo('standings')">
            <span class="resume-card-icon">🏆</span>
            <span class="resume-card-body">
                <span class="resume-card-kicker">Tournament · Round ${T.currentRound}/${T.totalRounds}</span>
                <span class="resume-card-title" style="display:block;">${esc(T.name)}</span>
                <span class="resume-card-meta" style="display:block;">
                    ${live ? `${live} match${live > 1 ? 'es' : ''} on court` : 'Waiting for courts'}
                </span>
            </span>
            <span class="resume-card-go">Open →</span>
        </button>`;
    }

    el.innerHTML = `
        ${resume ? `<div class="section-title">In progress</div>${resume}` : `
        <div class="empty-state" style="padding:16px 20px 28px;">
            <div class="empty-state-icon">🎾</div>
            <div class="empty-state-title">Ready to play?</div>
            <div class="empty-state-text">Score a single match, or run an Americano or Mexicano tournament.</div>
        </div>`}

        <div class="flex flex-col gap-sm" style="margin-top:${resume ? '20px' : '0'};">
            <button class="btn btn-primary btn-lg btn-block" onclick="showMatchSetup()">
                ⚡ Quick Match
            </button>
            <button class="btn btn-outline btn-lg btn-block" onclick="showTournamentSetup()">
                🏆 New Tournament
            </button>
        </div>

        ${log.length ? `
        <div style="margin-top:28px;">
            <div class="section-title">Recent Matches</div>
            ${renderLogCards(homeShowAllLog ? log : log.slice(0, 3))}
            ${log.length > 3 ? `
            <button class="btn btn-ghost btn-sm btn-block" onclick="homeShowAllLog = !homeShowAllLog; renderHomePage();">
                ${homeShowAllLog ? 'Show less ↑' : `See all (${log.length}) →`}
            </button>` : ''}
        </div>` : ''}
    `;
}

let homeShowAllLog = false;

/** Cards for saved quick-match results (Home and Match pages). */
function renderLogCards(log) {
    return log.map(m => `
        <div class="card" style="margin-bottom:8px;">
            <div style="font-size:14px;font-weight:600;">${esc(m.teamA)} vs ${esc(m.teamB)}</div>
            <div style="font-size:13px;margin-top:4px;">
                ${m.winner
                    ? `🏆 <strong class="text-accent">${esc(m.winner)}</strong> won`
                    : `<span class="text-muted">Ended with no winner</span>`}
            </div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
                ${(m.setHistory || []).map(formatSet).join(', ') || '—'} &bull;
                ${new Date(m.date).toLocaleDateString('en-GB')}
            </div>
        </div>`).join('');
}

/** Full match history with a clear button, shown on the Match page. */
function renderMatchHistorySection() {
    const log = getMatchLog();
    if (!log.length) return '';
    return `
        <div style="margin-top:24px;">
            <div class="section-title">Match History</div>
            ${renderLogCards(log)}
            <button class="btn btn-ghost btn-sm btn-block" style="margin-top:8px;" onclick="confirmClearLog()">
                🗑 Clear History
            </button>
        </div>`;
}

/* ── 8.2 MATCH PAGE ──────────────────────────────────────── */
function renderMatchPage() {
    const el = document.getElementById('match-content');
    if (!el) return;

    const s = matchState;

    if (s.status === 'idle') {
        el.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon">⚡</div>
                <div class="empty-state-title">No Active Match</div>
                <div class="empty-state-text">Start a quick match to begin scoring.</div>
                <button class="btn btn-primary btn-lg" onclick="showMatchSetup()">+ New Match</button>
            </div>
            ${renderMatchHistorySection()}`;
        return;
    }

    const labels     = getPointLabels();
    const winnerName = s.winner === 'A' ? s.config.teamA : s.winner === 'B' ? s.config.teamB : null;

    const setHist = s.setHistory.map(h => `<span class="set-badge">${formatSet(h)}</span>`).join('');

    let modeBadge = '';
    if (s.tiebreakMode === 'tiebreak')      modeBadge = '<span class="badge badge-warning">⚡ Tiebreak</span>';
    if (s.tiebreakMode === 'supertiebreak') modeBadge = '<span class="badge badge-danger">🔥 Super TB</span>';
    if (!s.tiebreakMode) modeBadge = getDeuceBadge(s);

    const isFinished = s.status === 'finished';

    el.innerHTML = `
        <div class="set-history">
            ${setHist}${modeBadge}
            ${!isFinished && !modeBadge ? `<span class="badge badge-muted">${DEUCE_MODES[getDeuceMode(s.config)].label}</span>` : ''}
        </div>

        <div class="scoreboard" aria-live="polite">
            ${renderTeamPanel('A', labels.a)}
            ${renderTeamPanel('B', labels.b)}
        </div>

        ${isFinished ? `
        <div class="winner-banner">
            ${winnerName ? `🏆 ${esc(winnerName)} Wins!` : 'Match ended — no winner'}
        </div>` : ''}

        <div class="match-actions">
            ${!isFinished ? `
            <button class="btn btn-outline" onclick="undo()" ${canUndo() ? '' : 'disabled'}>↩ Undo last point</button>
            <button class="btn btn-danger" onclick="confirmFinishMatch()">End match</button>
            ` : `
            <button class="btn btn-primary btn-block" onclick="showMatchSetup()">+ New Match</button>
            `}
        </div>
        ${isFinished ? `
        <div style="text-align:center;font-size:12px;color:var(--text-muted);margin-top:8px;">✓ Saved to match history</div>
        ${renderMatchHistorySection()}` : ''}
    `;
}

/**
 * One team's side of the scoreboard: name, serve marker, current points
 * (the biggest number), games and sets, and the +1 button.
 */
function renderTeamPanel(team, pointLabel) {
    const s        = matchState;
    const name     = team === 'A' ? s.config.teamA : s.config.teamB;
    const active   = s.status === 'active';
    const serving  = active && s.serverTeam === team;
    // During a super tiebreak there are no games: only the points count
    const games    = s.tiebreakMode === 'supertiebreak' ? '–' : (team === 'A' ? s.gamesA : s.gamesB);
    const sets     = team === 'A' ? s.setsA : s.setsB;
    const classes  = ['team-panel', serving ? 'serving' : '', s.winner === team ? 'winner' : ''].join(' ');

    return `
        <div class="${classes}">
            <div class="team-name">${esc(name)}</div>
            <span class="serve-chip">🎾 Serving</span>
            <div class="score-points" aria-label="${esc(name)} points: ${esc(pointLabel)}">${esc(pointLabel)}</div>
            <div class="score-stats">
                <div class="score-stat">
                    <div class="score-stat-value">${games}</div>
                    <div class="score-stat-label">Games</div>
                </div>
                <div class="score-stat">
                    <div class="score-stat-value">${sets}</div>
                    <div class="score-stat-label">Sets</div>
                </div>
            </div>
            ${active ? `
            <button class="btn-score-add" onclick="scorePoint('${team}')" aria-label="Point for ${esc(name)}">
                + Point
            </button>` : ''}
        </div>`;
}

/* ── 8.3 TOURNAMENT / STANDINGS PAGE ─────────────────────── */
function renderTournamentPage() {
    const el = document.getElementById('standings-content');
    if (!el) return;

    if (!T.id || T.status === 'setup') {
        el.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon">🏆</div>
                <div class="empty-state-title">No tournament yet</div>
                <div class="empty-state-text">Add at least 4 players, then start an Americano or Mexicano tournament.</div>
                <button class="btn btn-primary" onclick="showTournamentSetup()">+ New Tournament</button>
            </div>`;
        return;
    }

    const ci         = getCourtsInfo();
    const finished   = T.status === 'finished';
    const champion   = finished ? getTournamentStandings()[0] : null;
    const doneCount  = [...T.matches, ...T.plateBracket].filter(m => m.status === 'completed').length;

    const tabs = [
        { id: 'matches',   label: 'Matches' },
        { id: 'standings', label: 'Standings' },
        { id: 'history',   label: `History${doneCount ? ` (${doneCount})` : ''}` },
    ];

    let body = '';
    if (tournamentTab === 'standings')    body = renderStandingsTab();
    else if (tournamentTab === 'history') body = renderHistoryTab();
    else                                  body = renderMatchesTab();

    el.innerHTML = `
        <!-- Header -->
        <div class="card" style="margin-bottom:16px;">
            <div style="font-size:18px;font-weight:800;overflow-wrap:anywhere;">${esc(T.name)}</div>
            <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <span class="badge badge-accent">${T.format === 'mexicano' ? 'Mexicano' : 'Americano'}</span>
                <span class="badge badge-muted">Round ${T.currentRound}/${T.totalRounds}</span>
                ${finished
                    ? '<span class="badge badge-gold">Finished</span>'
                    : `<span class="badge ${ci.available ? 'badge-success' : 'badge-muted'}">${ci.available}/${ci.all.length} courts free</span>`}
            </div>
            ${champion ? `
            <div style="margin-top:12px;font-size:15px;font-weight:700;">
                🥇 Winner: <span class="text-accent">${esc(champion.name)}</span> · ${champion.points || 0} pts
            </div>` : ''}
        </div>

        <div class="segmented" role="tablist" aria-label="Tournament views">
            ${tabs.map(t => `
            <button role="tab" aria-selected="${tournamentTab === t.id}"
                onclick="tournamentTab='${t.id}'; renderTournamentPage();">${t.label}</button>`).join('')}
        </div>

        ${body}

        <div style="margin-top:32px;">
            <button class="btn btn-ghost btn-sm btn-block text-danger" onclick="confirmDeleteTournament()">
                End tournament and clear its data
            </button>
        </div>
    `;
}

let tournamentTab = 'matches';

/** One tournament match: status, court, teams, score and its next action. */
function renderTournamentMatchCard(m, isPlate = false) {
    const court = m.courtName || (m.courtId ? T.courts.find(c => c.id === m.courtId)?.name : '') || 'No court yet';
    const statusBadge = m.status === 'in_progress'
        ? '<span class="badge badge-success">▶ On court</span>'
        : m.status === 'completed'
        ? '<span class="badge badge-muted">✓ Done</span>'
        : '<span class="badge badge-warning">⏳ Waiting for court</span>';
    return `
        <div class="match-card" ${isPlate ? 'style="border-color:rgba(255,152,0,0.35);"' : ''}>
            <div class="match-card-meta">
                <span style="display:flex;gap:6px;">${isPlate ? '<span class="badge badge-warning">Plate</span>' : ''}${statusBadge}</span>
                <small class="text-muted">${court}</small>
            </div>
            <div class="match-card-teams">
                <div class="match-card-team ${m.winnerId === 'A' ? 'text-accent font-bold' : ''}">
                    ${teamHtml(m.teamA)} ${m.winnerId === 'A' ? '🏆' : ''}
                </div>
                <div class="match-card-score">
                    ${m.status === 'completed' ? `${m.scoreA}–${m.scoreB}` : 'vs'}
                </div>
                <div class="match-card-team right ${m.winnerId === 'B' ? 'text-accent font-bold' : ''}">
                    ${m.winnerId === 'B' ? '🏆 ' : ''}${teamHtml(m.teamB)}
                </div>
            </div>
            <div class="match-card-actions">
                ${m.status === 'pending' ? `<button class="btn btn-outline btn-sm" onclick="assignCourt('${m.id}');renderTournamentPage();">🎾 Assign court</button>` : ''}
                ${m.status === 'in_progress' ? `<button class="btn btn-primary btn-sm" onclick="showRecordResult('${m.id}')">Enter score</button>` : ''}
                ${m.status === 'completed' ? `<button class="btn btn-ghost btn-sm" onclick="showRecordResult('${m.id}')">✏️ Edit score</button>` : ''}
            </div>
        </div>`;
}

function renderMatchesTab() {
    const curMatches = getRoundMatches(T.currentRound);
    const resting    = getRestingPlayers(T.currentRound);
    const ci         = getCourtsInfo();
    const plates     = T.plateBracket.filter(m => m.status !== 'completed' || T.status === 'finished');

    return `
        <div class="section-title">Round ${T.currentRound} of ${T.totalRounds}</div>
        ${resting.length ? `
        <div class="card" style="margin-bottom:10px;padding:10px 12px;font-size:13px;">
            😴 <strong>Resting this round:</strong> ${resting.map(p => esc(p.name)).join(', ')}
        </div>` : ''}
        ${curMatches.map(m => renderTournamentMatchCard(m)).join('')}

        ${plates.length ? `
        <div style="margin-top:20px;">
            <div class="section-title">🏅 Consolation Bracket</div>
            ${plates.map(m => renderTournamentMatchCard(m, true)).join('')}
        </div>` : ''}

        <div style="margin-top:20px;">
            <div class="section-title">Courts</div>
            <div class="court-grid">
                ${ci.all.map(c => `
                <div class="court-card ${c.status}">
                    <div class="court-card-icon">${c.status === 'available' ? '✅' : c.status === 'in_use' ? '🎾' : '🔧'}</div>
                    <div class="court-card-name">${c.name}</div>
                    <div class="court-card-status">${c.status === 'available' ? 'Free' : c.status === 'in_use' ? 'In use' : 'Maintenance'}</div>
                </div>`).join('')}
            </div>
        </div>`;
}

function renderStandingsTab() {
    const standings = getTournamentStandings();
    const hasDraws  = standings.some(p => p.draws > 0);
    return `
        <div class="table-container card" style="padding:0;">
            <table class="table">
                <thead><tr>
                    <th>#</th>
                    <th style="text-align:left;">Player</th>
                    <th>W</th>${hasDraws ? '<th>D</th>' : ''}<th>L</th>
                    <th>Pts</th><th>+/-</th>
                </tr></thead>
                <tbody>
                ${standings.map((p, i) => `
                    <tr>
                        <td>${i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : i + 1}</td>
                        <td style="text-align:left;font-weight:600;">${esc(p.name)}</td>
                        <td class="text-success">${p.wins || 0}</td>
                        ${hasDraws ? `<td class="text-muted">${p.draws || 0}</td>` : ''}
                        <td class="text-muted">${p.losses || 0}</td>
                        <td><strong class="text-accent">${p.points || 0}</strong></td>
                        <td class="${(p.pointDiff || 0) >= 0 ? 'text-success' : 'text-danger'}">
                            ${(p.pointDiff || 0) > 0 ? '+' : ''}${p.pointDiff || 0}
                        </td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>
        <div class="hint">Ranked by points, then +/- (points won minus points lost), then wins.</div>`;
}

function renderHistoryTab() {
    const completed = [...T.matches, ...T.plateBracket]
        .filter(m => m.status === 'completed')
        .sort((a, b) => new Date(b.completedAt || 0) - new Date(a.completedAt || 0));

    if (!completed.length) {
        return `
        <div class="empty-state" style="padding:32px 20px;">
            <div class="empty-state-icon">📜</div>
            <div class="empty-state-title">No results yet</div>
            <div class="empty-state-text">Finished matches show up here, newest first. You can edit a score from here.</div>
        </div>`;
    }

    return completed.map(m => {
        const winnerName = m.winnerId === 'A' ? teamHtml(m.teamA) : (m.winnerId === 'B' ? teamHtml(m.teamB) : 'Draw');
        const timeTag = m.completedAt ? new Date(m.completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        return `
        <div class="card" style="margin-bottom:8px;padding:12px;">
            <div class="flex flex-between" style="align-items:center;margin-bottom:6px;gap:6px;">
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                    <span class="badge badge-muted">Round ${m.round}</span>
                    ${m.courtName ? `<span class="badge badge-accent">📍 ${m.courtName}</span>` : ''}
                    ${m.phase === 'plate' ? '<span class="badge badge-warning">Plate</span>' : ''}
                </div>
                <small class="text-muted">${timeTag}</small>
            </div>
            <div class="flex flex-between" style="align-items:center;gap:8px;">
                <div style="font-size:14px;font-weight:600;flex:1;">
                    <span class="${m.winnerId === 'A' ? 'text-accent font-bold' : ''}">${teamHtml(m.teamA)}</span>
                    <span class="text-muted" style="margin:0 4px;">vs</span>
                    <span class="${m.winnerId === 'B' ? 'text-accent font-bold' : ''}">${teamHtml(m.teamB)}</span>
                </div>
                <div class="text-accent" style="font-size:16px;font-weight:800;white-space:nowrap;">
                    ${m.scoreA} – ${m.scoreB}
                </div>
            </div>
            <div class="flex flex-between" style="align-items:center;font-size:12px;color:var(--text-muted);margin-top:4px;">
                <span>Winner: <strong class="text-success">${winnerName}</strong>${m.editedAt ? ' · edited' : ''}</span>
                <button class="btn btn-ghost btn-sm" onclick="showRecordResult('${m.id}')">✏️ Edit</button>
            </div>
        </div>`;
    }).join('');
}

/* ── 8.4 SETUP / PLAYERS PAGE ────────────────────────────── */
function renderSetupPage() {
    const el = document.getElementById('setup-content');
    if (!el) return;
    const players = getPlayers();
    const needed  = Math.max(0, 4 - players.length);

    el.innerHTML = `
        <form class="flex gap-sm" style="margin-bottom:8px;" onsubmit="event.preventDefault(); submitAddPlayer();">
            <label for="new-name-input" class="sr-only">Player name</label>
            <input type="text" id="new-name-input" class="input flex-1" placeholder="Add a player name"
                autocomplete="off" enterkeyhint="done" maxlength="30">
            <button type="submit" class="btn btn-primary">Add</button>
        </form>
        <div class="hint" style="margin:0 0 20px;">
            ${needed
                ? `Add ${needed} more player${needed > 1 ? 's' : ''} to start a tournament.`
                : 'Press Enter to add players one after another.'}
        </div>

        <div class="section-title">Players (${players.length})</div>
        <div id="players-list" class="card" style="padding:4px 16px;">
            ${players.length ? players.map(p => editingPlayerId === p.id ? `
            <form class="player-item" onsubmit="event.preventDefault(); saveEditPlayer('${p.id}');">
                <div class="avatar">${esc(p.name.charAt(0).toUpperCase())}</div>
                <label for="edit-name-input" class="sr-only">New name for ${esc(p.name)}</label>
                <input type="text" id="edit-name-input" class="input flex-1" value="${esc(p.name)}" maxlength="30"
                    onkeydown="if(event.key==='Escape'){editingPlayerId=null;renderSetupPage();}">
                <button type="submit" class="btn btn-primary btn-sm">Save</button>
                <button type="button" class="btn btn-ghost btn-sm" onclick="editingPlayerId=null; renderSetupPage();">Cancel</button>
            </form>` : `
            <div class="player-item">
                <div class="avatar">${esc(p.name.charAt(0).toUpperCase())}</div>
                <div class="player-item-info">
                    <div class="player-item-name">${esc(p.name)}</div>
                </div>
                <div class="player-item-actions">
                    <button class="btn btn-icon btn-ghost" aria-label="Rename ${esc(p.name)}"
                        onclick="editingPlayerId='${p.id}'; renderSetupPage();">✏️</button>
                    <button class="btn btn-icon btn-ghost" aria-label="Delete ${esc(p.name)}"
                        onclick="confirmDeletePlayer('${p.id}')">🗑</button>
                </div>
            </div>`).join('') :
            `<div class="empty-state" style="padding:28px 0;">
                <div class="empty-state-icon">👥</div>
                <div class="empty-state-title">No players yet</div>
                <div class="empty-state-text">Type a name above and press Enter. Players are saved on this device.</div>
            </div>`}
        </div>
    `;

    if (editingPlayerId) {
        const input = document.getElementById('edit-name-input');
        input?.focus();
        input?.select();
    }
}

let editingPlayerId = null;


/* ============================================================
   9. UI DIALOGS & WIZARDS (Modals, Toasts, Match & Tourney Setup)
   ============================================================ */

/* ── 9.1 Toast Notification ──────────────────────────────── */
let _toastTimer = null;
function showToast(msg, type = 'default', duration = 1600) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.className   = 'toast show';
    if (type === 'success')      el.style.borderColor = 'rgba(0,230,118,0.4)';
    else if (type === 'warning') el.style.borderColor = 'rgba(255,152,0,0.4)';
    else if (type === 'danger')  el.style.borderColor = 'rgba(255,82,82,0.4)';
    else                         el.style.borderColor = 'var(--bg-glass-border)';

    if (_toastTimer) clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => el.classList.remove('show'), duration);
}

/* ── 9.2 Modal Dialog (Promise-based) ────────────────────── */
let _modalResolve = null;
function showModal(title, message, confirmText = 'Confirm', isDanger = false, showCancel = true) {
    return new Promise(resolve => {
        _modalResolve = resolve;
        document.getElementById('modal-title').textContent   = title;
        document.getElementById('modal-message').textContent = message;
        const confirmBtn = document.getElementById('modal-confirm-btn');
        const cancelBtn  = document.getElementById('modal-cancel-btn');
        confirmBtn.textContent = confirmText;
        confirmBtn.className   = `btn ${isDanger ? 'btn-danger' : 'btn-primary'}`;
        cancelBtn.style.display = showCancel ? '' : 'none';
        document.getElementById('modal-overlay').classList.add('visible');
    });
}

function resolveModal(val) {
    document.getElementById('modal-overlay').classList.remove('visible');
    if (_modalResolve) {
        _modalResolve(val);
        _modalResolve = null;
    }
}

/* ── 9.3 Quick Match Setup Wizard ────────────────────────── */
function showMatchSetup() {
    const overlay = document.getElementById('wizard-overlay');
    document.getElementById('wiz-title').textContent  = 'Quick Match';
    document.getElementById('wiz-step').textContent   = '⚡ Configure match settings';
    document.getElementById('wiz-back').style.display = 'none';
    document.getElementById('wiz-next').textContent   = '🎾 Start Match';

    document.getElementById('wizard-body').innerHTML = `
        <div class="flex flex-col gap-md">
            <div class="form-group">
                <label class="form-label">Team A Name</label>
                <input type="text" id="ms-teamA" class="input" value="Team A" placeholder="Team A">
            </div>
            <div class="form-group">
                <label class="form-label">Team B Name</label>
                <input type="text" id="ms-teamB" class="input" value="Team B" placeholder="Team B">
            </div>
            <div class="form-group">
                <label class="form-label">First Server</label>
                <select id="ms-server" class="select">
                    <option value="A">Team A</option>
                    <option value="B">Team B</option>
                </select>
            </div>
            <div class="form-group">
                <label class="form-label">Deuce Rule (40-40)</label>
                <select id="ms-deuce" class="select">
                    <option value="golden" selected>👑 Golden Point</option>
                    <option value="star">⭐ Star Point (FIP 2026)</option>
                    <option value="advantage">Advantage</option>
                </select>
                <small class="text-muted" id="ms-deuce-help" style="margin-top:4px;"></small>
            </div>
            <div class="card" style="display:flex;flex-direction:column;gap:12px;">
                <label style="display:flex;align-items:flex-start;gap:10px;cursor:pointer;">
                    <input type="checkbox" id="ms-stb" checked style="margin-top:2px;flex-shrink:0;">
                    <div>
                        <div style="font-weight:700;">🔥 Super Tiebreak</div>
                        <small class="text-muted">3rd set uses Super Tiebreak (first to 10)</small>
                    </div>
                </label>
            </div>
        </div>
    `;

    const deuceHelp = {
        golden:    'At 40-40, one deciding point wins the game.',
        star:      'Advantage is played at the 1st and 2nd deuce; at the 3rd deuce one deciding point (Star Point) wins the game.',
        advantage: 'Classic deuce: a pair must win two points in a row.',
    };
    const deuceSelect = document.getElementById('ms-deuce');
    const showDeuceHelp = () => {
        document.getElementById('ms-deuce-help').textContent = deuceHelp[deuceSelect.value];
    };
    deuceSelect.addEventListener('change', showDeuceHelp);
    showDeuceHelp();

    document.getElementById('wiz-next').onclick = async () => {
        overlay.classList.remove('visible');
        if (matchState.status === 'active') {
            const ok = await showModal('Replace the live match?',
                `${matchState.config.teamA} vs ${matchState.config.teamB} is still in progress. It will be discarded and not saved to history.`,
                'Start new match', true, true);
            if (!ok) { overlay.classList.add('visible'); return; }
        }
        startNewMatch({
            teamA:         document.getElementById('ms-teamA').value.trim() || 'Team A',
            teamB:         document.getElementById('ms-teamB').value.trim() || 'Team B',
            firstServer:   document.getElementById('ms-server').value,
            deuceMode:     document.getElementById('ms-deuce').value,
            superTiebreak: document.getElementById('ms-stb').checked,
        });
    };
    overlay.classList.add('visible');
}

/* ── 9.4 Tournament Setup Wizard ─────────────────────────── */
function showTournamentSetup() {
    const overlay  = document.getElementById('wizard-overlay');
    const players  = getPlayers();

    document.getElementById('wiz-title').textContent  = 'New Tournament';
    document.getElementById('wiz-step').textContent   = '🏆 Configure tournament';
    document.getElementById('wiz-back').style.display = 'none';
    document.getElementById('wiz-next').textContent   = '🚀 Start Tournament';

    document.getElementById('wizard-body').innerHTML = `
        <div class="flex flex-col gap-md">
            <div class="form-group">
                <label class="form-label">Tournament Name</label>
                <input type="text" id="t-name" class="input" value="Padel Open" placeholder="Tournament name">
            </div>
            <div class="form-group">
                <label class="form-label">Format</label>
                <select id="t-format" class="select">
                    <option value="americano">Americano (rotate partners each round)</option>
                    <option value="mexicano">Mexicano (pair by standing each round)</option>
                </select>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                <div class="form-group">
                    <label class="form-label">Courts</label>
                    <input type="number" id="t-courts" class="input" min="1" max="10" value="2">
                </div>
                <div class="form-group">
                    <label class="form-label">Rounds</label>
                    <input type="number" id="t-rounds" class="input" min="1" max="20" value="4">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">Points per Match</label>
                <select id="t-pts" class="select">
                    <option value="16">16 pts</option>
                    <option value="21" selected>21 pts (standard)</option>
                    <option value="24">24 pts</option>
                    <option value="32">32 pts</option>
                </select>
            </div>
            <label style="display:flex;align-items:flex-start;gap:10px;cursor:pointer;background:var(--bg-glass);border-radius:var(--radius-md);padding:12px;">
                <input type="checkbox" id="t-plate" checked style="margin-top:2px;">
                <div>
                    <div style="font-weight:700;">🏅 Consolation Bracket</div>
                    <small class="text-muted">Round 1 losers get a separate bracket</small>
                </div>
            </label>
            <div class="card">
                <div style="font-size:13px;font-weight:600;margin-bottom:6px;">
                    👥 Players (${players.length})
                </div>
                ${players.length < 4
                    ? `<span class="badge badge-warning">Need at least 4 — add in Players tab</span>`
                    : `<div style="font-size:12px;color:var(--text-muted);line-height:1.7;">${players.map(p => esc(p.name)).join(' · ')}</div>`
                }
            </div>
        </div>
    `;

    if (players.length < 4) {
        // Not enough players: the main button takes the user where they can fix it
        document.getElementById('wiz-next').textContent = '👥 Add players';
        document.getElementById('wiz-next').onclick = () => {
            overlay.classList.remove('visible');
            navigateTo('setup');
            document.getElementById('new-name-input')?.focus();
        };
        overlay.classList.add('visible');
        return;
    }

    document.getElementById('wiz-next').onclick = async () => {
        overlay.classList.remove('visible');
        if (T.status === 'active' && T.id) {
            const ok = await showModal('Replace the running tournament?',
                `"${T.name}" is still in progress. Its matches and standings will be cleared.`,
                'Start new tournament', true, true);
            if (!ok) { overlay.classList.add('visible'); return; }
        }
        tournamentTab = 'matches';
        createAndStartTournament({
            name:           document.getElementById('t-name').value.trim() || 'Padel Open',
            format:         document.getElementById('t-format').value,
            courtsCount:    parseInt(document.getElementById('t-courts').value) || 2,
            roundsCount:    parseInt(document.getElementById('t-rounds').value) || 4,
            pointsPerMatch: parseInt(document.getElementById('t-pts').value) || 21,
            plateBracket:   document.getElementById('t-plate').checked,
        });
    };
    overlay.classList.add('visible');
}

/* ── 9.5 Record Match Score Wizard (Auto-balancing) ───────── */
function showRecordResult(matchId) {
    const m      = findMatch(matchId);
    if (!m) return;
    const target = T.config.pointsPerMatch;
    const overlay = document.getElementById('wizard-overlay');

    const isEdit = m.status === 'completed';
    document.getElementById('wiz-title').textContent  = isEdit ? 'Edit Match Score' : 'Enter Match Score';
    document.getElementById('wiz-step').textContent   = `${getTeamLabel(m.teamA)} vs ${getTeamLabel(m.teamB)}`;
    document.getElementById('wiz-back').style.display = 'none';
    document.getElementById('wiz-next').textContent   = isEdit ? '✅ Save Changes' : '✅ Save Result';

    const courtObj = m.courtId ? T.courts.find(c => c.id === m.courtId) : null;
    const defaultA = isEdit ? m.scoreA : Math.ceil(target / 2);
    const defaultB = isEdit ? m.scoreB : target - defaultA;

    // Draws already made from this result stay as they are
    const laterDrawNote = !isEdit ? '' :
        (m.phase === 'mexicano' && m.round < T.currentRound)
            ? 'Standings update now; pairings already made for later rounds stay the same.'
        : (m.phase !== 'plate' && m.round === 1 && T.plateBracket.length)
            ? 'Standings update now; the consolation bracket already made stays the same.'
        : '';

    document.getElementById('wizard-body').innerHTML = `
        <div style="text-align:center;margin-bottom:16px;">
            ${courtObj ? `<span class="badge badge-accent" style="margin-bottom:6px;">📍 ${courtObj.name}</span>` : ''}
            <div style="font-size:15px;font-weight:700;margin-top:4px;">${teamHtml(m.teamA)}</div>
            <div style="font-size:12px;color:var(--text-muted);margin:2px 0;">vs</div>
            <div style="font-size:15px;font-weight:700;">${teamHtml(m.teamB)}</div>
            <div style="font-size:13px;color:var(--accent);font-weight:700;margin-top:6px;">Target Total: ${target} pts</div>
        </div>

        <div class="flex gap-md" style="align-items:center;justify-content:center;">
            <!-- Team A input -->
            <div class="form-group flex-1" style="text-align:center;">
                <label class="form-label" style="text-align:center;font-size:12px;margin-bottom:4px;">
                    ${teamHtml(m.teamA)}
                </label>
                <div style="display:flex;align-items:center;gap:4px;">
                    <button type="button" class="btn btn-outline btn-sm" id="btn-dec-a" style="padding:10px 12px;font-size:18px;">−</button>
                    <input type="number" id="sc-A" class="input" min="0" max="${target}"
                        value="${defaultA}" style="font-size:28px;font-weight:800;text-align:center;padding:10px 4px;">
                    <button type="button" class="btn btn-outline btn-sm" id="btn-inc-a" style="padding:10px 12px;font-size:18px;">+</button>
                </div>
            </div>

            <div style="font-size:24px;font-weight:900;color:var(--text-muted);padding-top:18px;">:</div>

            <!-- Team B input -->
            <div class="form-group flex-1" style="text-align:center;">
                <label class="form-label" style="text-align:center;font-size:12px;margin-bottom:4px;">
                    ${teamHtml(m.teamB)}
                </label>
                <div style="display:flex;align-items:center;gap:4px;">
                    <button type="button" class="btn btn-outline btn-sm" id="btn-dec-b" style="padding:10px 12px;font-size:18px;">−</button>
                    <input type="number" id="sc-B" class="input" min="0" max="${target}"
                        value="${defaultB}" style="font-size:28px;font-weight:800;text-align:center;padding:10px 4px;">
                    <button type="button" class="btn btn-outline btn-sm" id="btn-inc-b" style="padding:10px 12px;font-size:18px;">+</button>
                </div>
            </div>
        </div>

        <div style="text-align:center;margin-top:12px;font-size:12px;color:var(--text-muted);">
            💡 Total points will automatically balance to <strong>${target}</strong>
        </div>
        ${laterDrawNote ? `
        <div class="card" style="margin-top:12px;padding:10px 12px;font-size:12px;color:var(--text-muted);">
            ℹ️ ${laterDrawNote}
        </div>` : ''}
    `;

    const inputA = document.getElementById('sc-A');
    const inputB = document.getElementById('sc-B');

    function updateFromA(valA) {
        let a = parseInt(valA, 10);
        if (isNaN(a)) a = 0;
        if (a > target) a = target;
        if (a < 0) a = 0;
        inputA.value = a;
        inputB.value = target - a;
    }

    function updateFromB(valB) {
        let b = parseInt(valB, 10);
        if (isNaN(b)) b = 0;
        if (b > target) b = target;
        if (b < 0) b = 0;
        inputB.value = b;
        inputA.value = target - b;
    }

    inputA.addEventListener('input', (e) => {
        if (e.target.value === '') return;
        updateFromA(e.target.value);
    });
    inputA.addEventListener('blur', (e) => {
        if (e.target.value === '') updateFromA(0);
    });

    inputB.addEventListener('input', (e) => {
        if (e.target.value === '') return;
        updateFromB(e.target.value);
    });
    inputB.addEventListener('blur', (e) => {
        if (e.target.value === '') updateFromB(0);
    });

    // Stepper Buttons
    document.getElementById('btn-dec-a')?.addEventListener('click', () => {
        updateFromA((parseInt(inputA.value, 10) || 0) - 1);
    });
    document.getElementById('btn-inc-a')?.addEventListener('click', () => {
        updateFromA((parseInt(inputA.value, 10) || 0) + 1);
    });
    document.getElementById('btn-dec-b')?.addEventListener('click', () => {
        updateFromB((parseInt(inputB.value, 10) || 0) - 1);
    });
    document.getElementById('btn-inc-b')?.addEventListener('click', () => {
        updateFromB((parseInt(inputB.value, 10) || 0) + 1);
    });

    document.getElementById('wiz-next').onclick = () => {
        const sA = parseInt(inputA.value, 10) || 0;
        const sB = parseInt(inputB.value, 10) || 0;
        overlay.classList.remove('visible');

        if (isEdit) {
            editResult(matchId, sA, sB);
            showToast('✏️ Score updated');
            renderTournamentPage();
            return;
        }

        // Toast first, so round/tournament messages from saving can replace it
        showToast('✅ Score saved!');
        const isPlate = T.plateBracket.some(x => x.id === matchId);
        if (isPlate) completePlateMatch(matchId, sA, sB);
        else         recordResult(matchId, sA, sB);

        renderTournamentPage();
    };
    overlay.classList.add('visible');
}

/* ── 9.6 Confirmation Modals ─────────────────────────────── */
async function confirmFinishMatch() {
    const ok = await showModal('End this match?', 'The current score is saved to match history. The leader wins; a tie ends with no winner.', 'End match', false, true);
    if (!ok || matchState.status !== 'active') return;

    const s   = matchState;
    const stb = s.tiebreakMode === 'supertiebreak';
    // Keep the unfinished set in the record
    const curA = stb ? s.tbPointsA : s.gamesA;
    const curB = stb ? s.tbPointsB : s.gamesB;
    if (curA || curB) s.setHistory.push(stb ? { a: curA, b: curB, stb: true } : { a: curA, b: curB });

    // Winner: more sets, else leader of the current set, else none
    let winner = null;
    if (s.setsA !== s.setsB)  winner = s.setsA > s.setsB ? 'A' : 'B';
    else if (curA !== curB)   winner = curA > curB ? 'A' : 'B';
    else if (s.tiebreakMode === 'tiebreak' && s.tbPointsA !== s.tbPointsB) {
        winner = s.tbPointsA > s.tbPointsB ? 'A' : 'B';
    }

    s.status = 'finished';
    s.winner = winner;
    appendMatchLog();
    saveMatch();
    renderMatchPage();
    const name = winner === 'A' ? s.config.teamA : winner === 'B' ? s.config.teamB : null;
    showToast(name ? `Match saved — ${name} wins` : 'Match saved — no winner', 'success');
}

async function confirmClearLog() {
    const ok = await showModal('Clear History?', 'All match records will be deleted.', 'Clear', true, true);
    if (ok) {
        clearMatchLog();
        renderMatchPage();
        renderHomePage();
        showToast('History cleared');
    }
}

async function confirmDeletePlayer(id) {
    const name = getPlayers().find(p => p.id === id)?.name;
    if (!name) return;
    const ok = await showModal(`Delete "${name}"?`, 'Remove this player from the list.', 'Delete', true, true);
    if (ok) {
        deletePlayer(id);
        renderSetupPage();
        showToast(`${name} removed`);
    }
}

async function confirmDeleteTournament() {
    const ok = await showModal('End Tournament?', 'This will clear all tournament data.', 'End It', true, true);
    if (ok) {
        localStorage.removeItem(LS.TOURNAMENT);
        T = createEmptyTournament();
        renderTournamentPage();
        showToast('Tournament ended');
    }
}

/* ── 9.7 Player Actions ──────────────────────────────────── */
function submitAddPlayer() {
    const input = document.getElementById('new-name-input');
    if (!input) return;
    const name = input.value.trim();
    if (!name) {
        showToast('Type a name first', 'warning');
        input.focus();
        return;
    }
    const p = addPlayer(name);
    if (!p) {
        showToast(`"${name}" is already in the list`, 'warning');
        input.select();
        return;
    }
    renderSetupPage();
    // Keep the keyboard open so the next name can be typed right away
    document.getElementById('new-name-input')?.focus();
    showToast(`${p.name} added`, 'success');
}

function saveEditPlayer(id) {
    const input   = document.getElementById('edit-name-input');
    const newName = (input?.value || '').trim();
    const players = getPlayers();
    const oldName = players.find(p => p.id === id)?.name;
    if (!oldName) return;

    if (!newName) {
        showToast('Name cannot be empty', 'warning');
        input?.focus();
        return;
    }
    if (players.some(p => p.id !== id && p.name.toLowerCase() === newName.toLowerCase())) {
        showToast(`"${newName}" is already in the list`, 'warning');
        input?.select();
        return;
    }

    editingPlayerId = null;
    if (newName !== oldName) {
        updatePlayer(id, newName);
        // Keep the running tournament in step with the new name
        const tp = T.players.find(p => p.id === id);
        if (tp) { tp.name = newName; saveTournament(); }
        showToast('Name updated', 'success');
    }
    renderSetupPage();
}


/* ============================================================
   10. SYSTEM HELPERS (Haptic, Confetti, Theme)
   ============================================================ */
function haptic(pattern = 30) {
    if (navigator.vibrate) {
        navigator.vibrate(Array.isArray(pattern) ? pattern : [pattern]);
    }
}

function showConfetti() {
    const colors = ['#ccff00', '#00e676', '#ff9800', '#ffd700', '#ff5252', '#2196f3'];
    for (let i = 0; i < 35; i++) {
        const el = document.createElement('div');
        el.className = 'confetti-particle';
        const size = 6 + Math.random() * 8;
        el.style.cssText = `
            left: ${Math.random() * 100}vw;
            width: ${size}px; height: ${size}px;
            background: ${colors[Math.floor(Math.random() * colors.length)]};
            border-radius: ${Math.random() > 0.5 ? '50%' : '2px'};
            animation-duration: ${1.4 + Math.random() * 1.2}s;
            animation-delay: ${Math.random() * 0.5}s;
        `;
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 3500);
    }
}

function toggleTheme() {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
    try { localStorage.setItem('pt_theme', next); } catch (e) {}
    updateThemeButton();
}

/** Theme button shows the theme it switches to; browser bar color follows the theme. */
function updateThemeButton() {
    const dark = document.documentElement.getAttribute('data-theme') !== 'light';
    const btn  = document.getElementById('theme-btn');
    if (btn) {
        btn.textContent = dark ? '☀️' : '🌙';
        btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f172a' : '#eef1f5');
}


/* ============================================================
   11. APPLICATION ROUTING & INITIALIZATION
   ============================================================ */
function navigateTo(pageId) {
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));

    const page = document.getElementById(`page-${pageId}`);
    const nav  = document.querySelector(`.nav-item[data-page="${pageId}"]`);
    if (page) page.classList.add('active');
    if (nav)  nav.classList.add('active');

    haptic(15);

    switch (pageId) {
        case 'home':      renderHomePage();        break;
        case 'match':     renderMatchPage();       break;
        case 'standings': renderTournamentPage();  break;
        case 'setup':     renderSetupPage();       break;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    // Navigation items
    document.querySelectorAll('.nav-item').forEach(btn => {
        btn.addEventListener('click', () => navigateTo(btn.dataset.page));
    });

    // Modal buttons
    document.getElementById('modal-confirm-btn')?.addEventListener('click', () => resolveModal(true));
    document.getElementById('modal-cancel-btn')?.addEventListener('click',  () => resolveModal(false));

    // Wizard actions
    document.getElementById('wiz-close')?.addEventListener('click', () => {
        document.getElementById('wizard-overlay').classList.remove('visible');
    });

    document.getElementById('wizard-overlay')?.addEventListener('click', e => {
        if (e.target === e.currentTarget) e.currentTarget.classList.remove('visible');
    });

    // Load persisted state
    loadMatch();
    loadTournament();
    updateThemeButton();

    // Initial page view
    navigateTo('home');
});
