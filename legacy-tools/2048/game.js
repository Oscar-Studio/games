import { slide, isGameOver } from './engine.js';
import { setupAudio } from './audio.js?v=20270101-assets';

const $ = id => document.getElementById(id);
const hues = [155, 202, 259, 319, 352, 25, 43, 178, 224, 280, 47];

// Floating score chips: vertical distance between stacked chips, how many stay
// on screen at once, and how far a single chip drifts up while it fades.
const GAIN_STEP = 12;
const GAIN_MAX = 3;
const GAIN_RISE = 10;

// Storage may be unavailable in private browsing; the game remains playable.
function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* In-memory play still works. */ }
}
function drop(key) {
    try { localStorage.removeItem(key); } catch { /* In-memory play still works. */ }
}

// The leaderboard module is optional. Dispatching an event keeps the game core
// independent of auth/network code, and keeps it runnable in the Node test
// harness (where window / CustomEvent don't exist).
function publishScore(score, reason) {
    try {
        if (typeof CustomEvent !== 'undefined' && typeof globalThis.dispatchEvent === 'function') {
            globalThis.dispatchEvent(new CustomEvent('game2048:score', { detail: { score, reason } }));
        }
    } catch { /* Score sync is best-effort. */ }
}

export class Game2048 {
    constructor() {
        this.board = document.querySelector('.game-container');
        this.container = $('tileContainer');
        this.modal = $('gameOverModal');
        this.motion = matchMedia('(prefers-reduced-motion: reduce)');
        this.animations = new Set();
        this.epoch = 0;
        this.sequence = 0;
        this.pendingTurn = null;
        this.queuedDirection = null;
        this.pointer = null;
        this.ended = false;
        this.gainChips = [];
        this.bestScore = Number(read('2048_bestScore', 0)) || 0;
        const records = read('2048_leaderboard', []);
        this.leaderboard = Array.isArray(records) ? records.filter(x => x && Number.isFinite(x.score) && typeof x.date === 'string').slice(0, 10) : [];
        $('bestScore').textContent = this.bestScore;
        this.applyTheme(read('2048_theme', 'jelly') === 'classic' ? 'classic' : 'jelly');
        this.audio = setupAudio($('audioSettings'), read('2048_audio', {}), settings => write('2048_audio', settings));
        this.loadLeaderboard();
        this.setupInput();
        // An unfinished run is resumed; only a fresh board starts a new game.
        if (!this.restoreGame()) this.startNewGame();
        this.observer = new ResizeObserver(() => this.resize());
        this.observer.observe(this.board);
        this.motion.addEventListener('change', () => this.resize());
    }

    applyTheme(theme) {
        this.theme = theme;
        document.documentElement.setAttribute('data-theme', theme);
        $('themeJelly')?.setAttribute('aria-pressed', String(theme === 'jelly'));
        $('themeClassic')?.setAttribute('aria-pressed', String(theme === 'classic'));
    }

    switchTheme(theme) {
        if (this.theme === theme) return;
        this.applyTheme(theme);
        write('2048_theme', theme);
        $('currentScoreBox')?.classList.remove('is-restored');
        this.clearScoreGains();
        // Settle any turn already in flight and measure the newly styled board.
        this.resize();
    }

    animate(element, frames, options) {
        const animation = element.animate(frames, options);
        animation.jellyHeld = options.fill === 'forwards';
        this.animations.add(animation);
        animation.finished.then(() => {
            // A finished forwards-filled animation still owns the visual style.
            if (!animation.jellyHeld) this.animations.delete(animation);
        }, () => this.animations.delete(animation));
        return animation.finished.catch(() => {});
    }

    cancelAnimations() {
        this.epoch++;
        for (const animation of this.animations) animation.cancel();
        this.animations.clear();
        for (const tile of this.container.children) tile.firstElementChild.removeAttribute('data-contact');
        this.queuedDirection = null;
    }

    startNewGame() {
        // A finished game was already reported in commitTurn(); only an abandoned
        // in-progress game needs reporting here. On construction `score` is still
        // undefined, so the very first call is skipped naturally.
        if (this.score > 0 && !this.ended) publishScore(this.score, 'abandon');
        this.cancelAnimations();
        this.clearScoreGains();
        this.clearSavedGame();
        this.pendingTurn = null;
        this.pointer = null;
        this.ended = false;
        this.score = 0;
        this.grid = Array.from({ length: 4 }, () => Array(4).fill(null));
        this.container.replaceChildren();
        this.modal.close();
        this.addRandomTile();
        this.addRandomTile();
        this.measure();
        this.render();
        this.updateScore(0);
        $('gameStatus').textContent = '新游戏开始。合并相同数字，挑战 2048。';
    }

    // A run in progress survives a refresh: the board and the score are written
    // to localStorage after every committed turn, so closing the tab does not
    // throw the game away. A damaged or stale save is simply ignored.
    restoreGame() {
        const saved = read('2048_savedGame', null);
        const rows = saved && Array.isArray(saved.grid) ? saved.grid : null;
        if (!rows || rows.length !== 4) return false;
        const board = [];
        for (const row of rows) {
            if (!Array.isArray(row) || row.length !== 4) return false;
            const cells = row.map(value => (typeof value === 'number' && Number.isFinite(value) && value >= 2 ? value : null));
            board.push(cells);
        }
        if (!board.flat().some(value => value !== null)) return false;
        this.grid = board.map(row => row.map(value => (value === null ? null : { id: `tile-${++this.sequence}`, value })));
        this.score = Number.isFinite(saved.score) && saved.score > 0 ? saved.score : 0;
        // A board that is already stuck cannot be played on any further.
        if (isGameOver(this.grid)) return false;
        this.ended = false;
        this.measure();
        this.render();
        this.updateScore(0);
        $('gameStatus').textContent = `已恢复上次的游戏进度，当前分数 ${this.score}。`;
        if (this.theme === 'jelly' && !this.motion.matches) this.pulseScoreBox();
        return true;
    }

    // One soft ring around the score box tells the player that the board they
    // see is the one they left behind.
    pulseScoreBox() {
        const box = $('currentScoreBox');
        if (!box?.classList) return;
        box.classList.remove('is-restored');
        void box.offsetWidth;
        box.classList.add('is-restored');
        // Chips inside the box animate too, and their events bubble up here.
        box.addEventListener('animationend', event => {
            if (event.target === box) box.classList.remove('is-restored');
        });
    }

    saveGame() {
        write('2048_savedGame', {
            score: this.score,
            grid: this.grid.map(row => row.map(tile => (tile ? tile.value : null))),
            savedAt: Date.now()
        });
    }

    clearSavedGame() {
        drop('2048_savedGame');
    }

    measure() {
        const first = this.board.querySelector('.grid-cell');
        const cell = first.getBoundingClientRect();
        const layer = this.container.getBoundingClientRect();
        const style = getComputedStyle(this.board.querySelector('.grid-container'));
        this.metrics = { size: cell.width, gap: parseFloat(style.gap), x: cell.left - layer.left, y: cell.top - layer.top };
    }

    resize() {
        this.cancelAnimations();
        this.pointer = null;
        if (this.pendingTurn) this.commitTurn();
        this.measure();
        this.render();
        if (this.ended && !this.modal.open && !this.dismissed) this.showGameOver();
    }

    position(r, c) {
        const { size, gap, x, y } = this.metrics;
        return `translate(${x + c * (size + gap)}px, ${y + r * (size + gap)}px)`;
    }

    addRandomTile() {
        const empty = [];
        this.grid.forEach((row, r) => row.forEach((tile, c) => { if (!tile) empty.push([r, c]); }));
        if (!empty.length) return null;
        const [r, c] = empty[Math.floor(Math.random() * empty.length)];
        const tile = { id: `tile-${++this.sequence}`, value: Math.random() < .9 ? 2 : 4 };
        this.grid[r][c] = tile;
        return tile.id;
    }

    render() {
        const alive = new Set();
        this.grid.forEach((row, r) => row.forEach((tile, c) => {
            if (!tile) return;
            alive.add(tile.id);
            let el = $(tile.id);
            if (!el) {
                el = document.createElement('div');
                el.id = tile.id;
                el.className = 'tile';
                const inner = document.createElement('div');
                inner.className = 'tile-inner';
                el.append(inner);
                this.container.append(el);
            }
            el.style.transform = this.position(r, c);
            el.style.width = el.style.height = `${this.metrics.size}px`;
            const inner = el.firstElementChild;
            inner.removeAttribute('data-contact');
            inner.setAttribute('data-value', tile.value);
            const level = Math.round(Math.log2(tile.value)) - 1;
            inner.style.setProperty('--hue', hues[level] ?? (47 + (level - 10) * 47) % 360);
            const digits = String(tile.value).length;
            inner.style.fontSize = `${this.metrics.size * Math.min(.43, .43 * 3 / Math.max(3, digits))}px`;
            inner.textContent = tile.value;
            el.setAttribute('aria-label', `${tile.value}，第 ${r + 1} 行，第 ${c + 1} 列`);
        }));
        for (const child of [...this.container.children]) if (!alive.has(child.id)) child.remove();
    }

    async move(direction) {
        if (this.modal.open || this.ended) return;
        if (this.pendingTurn) { this.queuedDirection = direction; return; }
        const turn = slide(this.grid, direction);
        if (!turn.changed) return;
        this.cancelAnimations();
        const epoch = this.epoch;
        this.pendingTurn = turn;
        const jellyMotion = this.theme === 'jelly' && !this.motion.matches;
        const duration = this.motion.matches ? 65 : this.theme === 'classic' ? 100 : turn.merges.length ? 135 : 175;
        const horizontal = direction === 1 || direction === 3;
        const sign = direction === 1 || direction === 2 ? 1 : -1;
        const shape = (along, across) => horizontal ? `scale(${along}, ${across})` : `scale(${across}, ${along})`;
        const shift = distance => horizontal ? `translateX(${distance}px)` : `translateY(${distance}px)`;
        const contactRadius = (offset, round = '23%') => horizontal
            ? (offset < 0 ? `${round} 0 0 ${round}` : `0 ${round} ${round} 0`)
            : (offset < 0 ? `${round} ${round} 0 0` : `0 0 ${round} ${round}`);
        const origin = horizontal ? `${sign > 0 ? 100 : 0}% 50%` : `50% ${sign > 0 ? 100 : 0}%`;
        const pairIds = new Set(turn.merges.flatMap(pair => [pair.lead, pair.incoming]));
        const contacts = new Map();
        if (jellyMotion) {
            for (const pair of turn.merges) {
                // Two separate lobes meet at the centre seam. Their combined footprint
                // stays inside the destination cell, including simultaneous neighbours.
                contacts.set(pair.lead, { ...pair, offset: sign * this.metrics.size * .255 });
                contacts.set(pair.incoming, { ...pair, offset: -sign * this.metrics.size * .255 });
            }
        }
        const sliding = [];
        const destinations = new Map(turn.moves.map(move => [move.id, move]));
        for (const [id, contact] of contacts) destinations.set(id, contact);
        for (const [id, move] of destinations) {
            const el = $(id);
            const from = el.style.transform;
            const contact = contacts.get(id);
            const to = this.position(move.r, move.c) + (contact ? ` ${shift(contact.offset)}` : '');
            el.style.transform = to;
            sliding.push(this.animate(el, [{ transform: from }, { transform: to }], { duration, easing: 'cubic-bezier(.22,.65,.32,1)' }));
            if (jellyMotion) {
                const inner = el.firstElementChild;
                inner.style.transformOrigin = contact ? '50% 50%' : origin;
                if (contact) inner.setAttribute('data-contact', horizontal
                    ? (contact.offset < 0 ? 'right' : 'left')
                    : (contact.offset < 0 ? 'bottom' : 'top'));
                sliding.push(this.animate(inner, contact ? [
                    { transform: 'scale(1)', borderRadius: '23%' },
                    { transform: shape(.74, .94), borderRadius: contactRadius(contact.offset), offset: .6 },
                    { transform: shape(.53, .88), borderRadius: contactRadius(contact.offset) }
                ] : [
                    { transform: 'scale(1)' },
                    { transform: shape(1.065, .945), offset: .5 },
                    { transform: 'scale(1)' }
                ], { duration, fill: contact ? 'forwards' : 'none' }));
            }
        }
        await Promise.all(sliding);
        if (epoch !== this.epoch) return;
        const settling = [];
        if (jellyMotion) {
            for (const move of turn.moves) {
                if (pairIds.has(move.id) || !$(move.id)) continue;
                const inner = $(move.id).firstElementChild;
                inner.style.transformOrigin = origin;
                // Signed overshoot + a smaller recoil makes left/right and up/down
                // visibly distinct, with the leading face taking the impact.
                settling.push(this.animate(inner, [
                    { transform: 'scale(1)' },
                    { transform: `${shift(sign * this.metrics.size * .045)} ${shape(.94, 1.045)}`, offset: .25 },
                    { transform: `${shift(-sign * this.metrics.size * .018)} ${shape(1.025, .98)}`, offset: .62 },
                    { transform: `${shift(sign * this.metrics.size * .006)} ${shape(.995, 1.005)}`, offset: .83 },
                    { transform: 'scale(1)' }
                ], { duration: 220, easing: 'ease-out' }));
            }
        }
        if (contacts.size) {
            const pressure = [];
            for (const [id, contact] of contacts) {
                const el = $(id);
                const inner = el.firstElementChild;
                const centre = this.position(contact.r, contact.c);
                // Both bodies press toward the seam, bulge perpendicular to it,
                // then lose their separate outlines before the new value appears.
                // Position and scale share keyframe offsets and easing: otherwise
                // the bodies shrink faster than they converge, exposing the board.
                // Flat contact faces overlap slightly to cover subpixel antialiasing.
                pressure.push(this.animate(el, [
                    { transform: `${centre} ${shift(contact.offset)}` },
                    { transform: `${centre} ${shift(contact.offset * .72)}`, offset: .65 },
                    { transform: `${centre} ${shift(contact.offset * .36)}` }
                ], { duration: 138, easing: 'ease-in-out', fill: 'forwards' }));
                pressure.push(this.animate(inner, [
                    { transform: shape(.53, .88), opacity: 1, borderRadius: contactRadius(contact.offset) },
                    { transform: shape(.44, 1.08), opacity: 1, borderRadius: contactRadius(contact.offset, '36%'), offset: .65 },
                    { transform: shape(.30, .96), opacity: 1, borderRadius: contactRadius(contact.offset, '48%') }
                ], { duration: 138, easing: 'ease-in-out', fill: 'forwards' }));
            }
            await Promise.all(pressure);
            if (epoch !== this.epoch) return;
        }
        // Release held contact shapes in the same frame as the board commit.
        for (const animation of this.animations) {
            if (animation.jellyHeld) { animation.cancel(); this.animations.delete(animation); }
        }
        const newId = this.commitTurn();
        this.render();
        if (jellyMotion) {
            for (const id of turn.merged) {
                const inner = $(id).firstElementChild;
                inner.style.transformOrigin = '50% 50%';
                settling.push(this.animate(inner, [
                    { transform: shape(.72, 1.06), opacity: 1, borderRadius: '38%' },
                    { transform: shape(1.06, .97), opacity: 1, borderRadius: '25%', offset: .42 },
                    { transform: shape(.985, 1.015), opacity: 1, borderRadius: '23%', offset: .76 },
                    { transform: 'scale(1)', opacity: 1, borderRadius: '23%' }
                ], { duration: 167, easing: 'ease-out' }));
            }
            if (newId) settling.push(this.animate($(newId).firstElementChild, [
                { transform: 'scale(.45)', opacity: 0 }, { transform: 'scale(1.06)', opacity: 1, offset: .7 }, { transform: 'scale(1)', opacity: 1 }
            ], { duration: turn.merges.length ? 167 : 200, easing: 'ease-out' }));
        }
        const queued = this.queuedDirection;
        this.queuedDirection = null;
        if (queued !== null && !this.ended) { this.move(queued); return; }
        await Promise.all(settling);
        if (epoch === this.epoch && this.ended) this.showGameOver();
    }

    commitTurn() {
        const turn = this.pendingTurn;
        this.pendingTurn = null;
        this.grid = turn.grid;
        this.score += turn.score;
        this.updateScore(turn.score);
        const id = this.addRandomTile();
        // The turn is complete: this is the state a refresh has to come back to.
        this.saveGame();
        this.audio?.effect(turn.score ? 'merge' : 'move');
        $('gameStatus').textContent = `当前分数 ${this.score}${turn.score ? `，本步增加 ${turn.score} 分` : ''}。`;
        if (isGameOver(this.grid)) {
            this.ended = true;
            this.dismissed = false;
            // A finished game has nothing left to resume.
            this.clearSavedGame();
            const rank = this.saveScore();
            publishScore(this.score, 'gameover');
            $('finalScore').textContent = this.score;
            $('finalRank').textContent = rank ? `本地最佳表现 · 第 ${rank} 名` : '每一步，都是新的可能。';
        }
        return id;
    }

    showGameOver() {
        if (!this.modal.open) {
            this.cancelAnimations();
            this.pointer = null;
            this.modal.showModal();
            this.audio?.effect('end');
        }
    }

    updateScore(gain) {
        $('currentScore').textContent = this.score;
        if (this.score > this.bestScore) {
            this.bestScore = this.score;
            write('2048_bestScore', this.bestScore);
        }
        $('bestScore').textContent = this.bestScore;
        if (gain && this.theme === 'jelly' && !this.motion.matches) this.showScoreGain(gain);
    }

    // Every gain event gets its own chip. Chips are not part of this.animations:
    // the next move cancels the board animations, and it must never wipe the
    // score readout. The newest chip sits on the anchor, older ones step up to
    // make room, so a burst of gains stays readable instead of flashing.
    showScoreGain(gain) {
        const layer = $('scoreGainLayer');
        if (!layer) return;
        const chip = document.createElement('span');
        chip.className = 'score-gain';
        const inner = document.createElement('span');
        inner.className = 'score-gain-inner';
        inner.textContent = `+${gain}`;
        chip.append(inner);
        layer.append(chip);
        const record = { chip, animation: null };
        this.gainChips.push(record);
        // A burst must not build a column taller than the box can carry.
        while (this.gainChips.length > GAIN_MAX) this.dropScoreGain(this.gainChips[0]);
        this.layoutScoreGains();
        // The more chips share the space, the shorter each one lives.
        const duration = Math.max(460, 820 - (this.gainChips.length - 1) * 130);
        record.animation = inner.animate([
            { opacity: 0, transform: `translateY(${GAIN_RISE * .5}px)`, easing: 'cubic-bezier(.3,0,.6,1)' },
            { opacity: 1, transform: 'translateY(0)', offset: .12, easing: 'cubic-bezier(.25,.6,.35,1)' },
            { opacity: 1, transform: `translateY(-${GAIN_RISE * .7}px)`, offset: .7, easing: 'cubic-bezier(.6,0,.9,.4)' },
            { opacity: 0, transform: `translateY(-${GAIN_RISE}px)` }
        ], { duration, fill: 'forwards' });
        record.animation.finished.then(() => this.dropScoreGain(record), () => this.dropScoreGain(record));
    }

    layoutScoreGains() {
        const count = this.gainChips.length;
        this.gainChips.forEach((record, index) => {
            // The newest chip owns the anchor, every older one steps up.
            record.chip.style.setProperty('--lift', `${-(count - 1 - index) * GAIN_STEP}px`);
        });
    }

    dropScoreGain(record) {
        const index = this.gainChips.indexOf(record);
        if (index < 0) return;
        this.gainChips.splice(index, 1);
        record.chip.remove();
        this.layoutScoreGains();
    }

    clearScoreGains() {
        const chips = this.gainChips;
        this.gainChips = [];
        for (const record of chips) {
            record.animation?.cancel();
            record.chip.remove();
        }
    }

    saveScore() {
        if (!this.score) return null;
        const entry = { score: this.score, date: new Date().toLocaleDateString(), timestamp: Date.now() };
        this.leaderboard.push(entry);
        this.leaderboard.sort((a, b) => b.score - a.score);
        const rank = this.leaderboard.indexOf(entry) + 1;
        this.leaderboard = this.leaderboard.slice(0, 10);
        write('2048_leaderboard', this.leaderboard);
        this.loadLeaderboard();
        return rank <= 10 ? rank : null;
    }

    loadLeaderboard() {
        const list = $('leaderboardList');
        list.replaceChildren();
        if (!this.leaderboard.length) {
            const empty = document.createElement('li');
            empty.className = 'empty-records';
            empty.innerHTML = '<span aria-hidden="true">✧</span><p>第一份纪录，等你创造</p><small>完成一局后，你的成绩会留在这里。</small>';
            list.append(empty);
        }
        this.leaderboard.forEach((entry, i) => {
            const li = document.createElement('li');
            li.className = 'leaderboard-item';
            for (const [className, text] of [['rank', String(i + 1).padStart(2, '0')], ['score', entry.score], ['date', entry.date]]) {
                const span = document.createElement('span');
                span.className = className;
                span.textContent = text;
                li.append(span);
            }
            list.append(li);
        });
    }

    setupInput() {
        for (const [id, theme] of [['themeJelly', 'jelly'], ['themeClassic', 'classic']]) {
            $(id)?.addEventListener('click', event => {
                this.switchTheme(theme);
                if (event.detail && !this.modal.open) this.board.focus({ preventScroll: true });
            });
        }
        const keys = { ArrowUp: 0, w: 0, ArrowRight: 1, d: 1, ArrowDown: 2, s: 2, ArrowLeft: 3, a: 3 };
        document.addEventListener('keydown', event => {
            if (event.altKey || event.ctrlKey || event.metaKey || this.modal.open || event.target.closest('button, a, input, textarea, select, summary')) return;
            const direction = keys[event.key] ?? keys[event.key.toLowerCase()];
            if (direction !== undefined) {
                event.preventDefault();
                this.audio?.unlock();
                this.move(direction);
            }
        });
        this.board.addEventListener('pointerdown', event => {
            if (!event.isPrimary || event.button !== 0 || this.modal.open) return;
            this.pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
            this.board.setPointerCapture(event.pointerId);
            this.board.focus({ preventScroll: true });
        });
        this.board.addEventListener('pointerup', event => {
            const start = this.pointer;
            if (!start || start.id !== event.pointerId) return;
            this.pointer = null;
            const dx = event.clientX - start.x, dy = event.clientY - start.y;
            this.audio?.unlock();
            if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
            this.move(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : (dy > 0 ? 2 : 0));
        });
        for (const name of ['pointercancel', 'lostpointercapture']) this.board.addEventListener(name, () => { this.pointer = null; });
        for (const id of ['newGameBtn', 'restartBtn']) {
            $(id).addEventListener('click', () => {
                this.audio?.unlock();
                this.audio?.effect('start');
                this.startNewGame();
                this.board.focus({ preventScroll: true });
            });
        }
        $('closeModalBtn').addEventListener('click', () => { this.dismissed = true; this.modal.close(); this.board.focus(); });
        this.modal.addEventListener('cancel', () => { this.dismissed = true; });
    }
}

new Game2048();
