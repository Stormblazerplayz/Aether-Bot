/* The orb at the top of each bot chat: a shaded sphere with rings and particles, drawn on a canvas. Its state
 * shows what the bot is doing: idle, thinking, writing, working, done or problem. With reduced motion (the system
 * setting), or where there are no animation frames, it is still: one picture, redrawn when the state changes.
 *
 * AetherOrb.mount(container, { size, state }) adds a canvas to the container and returns
 * { setState(name), destroy() }. The options may also carry requestAnimationFrame, cancelAnimationFrame and
 * reducedMotion. tests/test_orb.js uses them to step the animation by hand. Mounting again on the same container
 * replaces the orb that was there.
 * Plain browser JavaScript; tests/test_orb.js loads it in Node too.
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    } else {
        root.AetherOrb = api;
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // What each state looks like. tint is the colour of the sphere (RGB). spin is how fast the rings turn, in
    // radians a second; speed is how fast the particles orbit; pulse is how fast the sphere breathes (0 for none).
    // The rest are particular looks: flow (the particles stream outwards), burst (a flash when the state begins),
    // shake (the sphere jitters).
    const LOOK = {
        idle: {
            label: 'Bot is idle', tint: [96, 170, 255], rings: 2, spin: 0.25, speed: 0.5, particles: 8, pulse: 0.8,
        },
        thinking: {
            label: 'Bot is thinking', tint: [162, 132, 255], rings: 2, spin: 0.4, speed: 0.7, particles: 12,
            pulse: 2.2,
        },
        writing: {
            label: 'Bot is writing', tint: [84, 226, 196], rings: 2, spin: 0.6, speed: 1.1, particles: 16, pulse: 0,
            flow: true,
        },
        working: {
            label: 'Bot is working', tint: [126, 232, 255], rings: 3, spin: 1.3, speed: 1.8, particles: 22, pulse: 3,
        },
        done: {
            label: 'Bot is done', tint: [120, 236, 150], rings: 2, spin: 0.3, speed: 0.6, particles: 10, pulse: 0,
            burst: true,
        },
        problem: {
            label: 'Bot has a problem', tint: [255, 128, 120], rings: 2, spin: 0.5, speed: 0.9, particles: 8, pulse: 0,
            shake: true,
        },
    };

    const STATES = Object.freeze(Object.keys(LOOK));
    const DEFAULT_SIZE = 64; // CSS pixels
    const MIN_SIZE = 24;
    const MAX_SIZE = 512;
    const MAX_RATIO = 3; // the sharpest a canvas is drawn, on a very dense screen
    const GOLDEN_ANGLE = 2.399963229728653; // spreads the particles evenly round the sphere
    const BURST_SECONDS = 1.2;
    const BURST_PARTICLES = 12;

    const has = (table, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);
    const fraction = (x) => x - Math.floor(x);

    // A size in CSS pixels. Anything that is not a number (or numeric text) is the default. The rest is held to the
    // limits.
    function sizeOf(value) {
        const text = typeof value === 'string' && value.trim() !== '';
        const n = typeof value === 'number' ? value : text ? Number(value) : NaN;
        return Number.isFinite(n) ? Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(n))) : DEFAULT_SIZE;
    }

    // A colour from the tint, as CSS. A factor under 1 darkens it; a factor over 1 lightens it towards white.
    function tone(rgb, factor, alpha) {
        const part = (v) => Math.round(factor >= 1 ? v + (255 - v) * (factor - 1) : v * factor);
        const a = Math.min(1, Math.max(0, alpha));
        return 'rgba(' + part(rgb[0]) + ',' + part(rgb[1]) + ',' + part(rgb[2]) + ',' + a.toFixed(3) + ')';
    }

    // The soft glow round the sphere.
    function halo(ctx, cx, cy, radius, look) {
        const glow = ctx.createRadialGradient(cx, cy, radius * 0.8, cx, cy, radius * 1.9);
        glow.addColorStop(0, tone(look.tint, 1, 0.3));
        glow.addColorStop(1, tone(look.tint, 1, 0));
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 1.9, 0, Math.PI * 2);
        ctx.fill();
    }

    // One orbit round the sphere. The far half is drawn before the sphere, the near half after it, so the sphere
    // seems to sit inside the ring.
    function ring(ctx, cx, cy, radius, index, look, t, near) {
        const rx = radius * (1.55 + 0.2 * index);
        const ry = rx * 0.34;
        const turn = 0.35 + index * 1.05 + t * look.spin * (index % 2 ? -1 : 1);
        ctx.beginPath();
        if (near) {
            ctx.ellipse(cx, cy, rx, ry, turn, 0, Math.PI);
        } else {
            ctx.ellipse(cx, cy, rx, ry, turn, Math.PI, Math.PI * 2);
        }
        ctx.strokeStyle = tone(look.tint, 1.3, near ? 0.8 : 0.3);
        ctx.lineWidth = Math.max(1, radius * 0.045);
        ctx.stroke();
    }

    // The sphere, lit from the top left: a highlight there, deepening to a shadow at the bottom right, and a rim of
    // light along the top left edge. glow (0 to 1) is how bright the sphere is at this moment.
    function sphere(ctx, cx, cy, radius, look, glow) {
        const shade = ctx.createRadialGradient(cx - radius * 0.38, cy - radius * 0.42, radius * 0.08, cx, cy, radius);
        shade.addColorStop(0, tone(look.tint, 1.6 * glow, 1));
        shade.addColorStop(0.55, tone(look.tint, glow, 1));
        shade.addColorStop(1, tone(look.tint, 0.3, 1));
        ctx.fillStyle = shade;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.9, Math.PI * 1.1, Math.PI * 1.45);
        ctx.strokeStyle = tone([255, 255, 255], 1, 0.35 * glow);
        ctx.lineWidth = Math.max(1, radius * 0.08);
        ctx.stroke();
    }

    function dot(ctx, x, y, r, rgb, alpha) {
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.6, r), 0, Math.PI * 2);
        ctx.fillStyle = tone(rgb, 1.4, alpha);
        ctx.fill();
    }

    // The particles: small dots that orbit the sphere (or stream outwards while the bot writes), and the burst that a
    // done state throws out when it begins. age is how long the state has been on; the burst only lasts a while.
    function particles(ctx, cx, cy, radius, size, look, t, age) {
        for (let i = 0; i < look.particles; i++) {
            const seed = i + 1;
            const angle = i * GOLDEN_ANGLE + t * look.speed * (0.6 + 0.8 * fraction(seed * 0.618));
            const reach = look.flow
                ? 1.2 + 0.7 * fraction(fraction(seed * 0.414) + t * 0.35)
                : 1.25 + 0.45 * fraction(seed * 0.414);
            const x = cx + Math.cos(angle) * radius * reach;
            const y = cy + Math.sin(angle) * radius * reach * 0.42;
            const alpha = 0.45 + 0.55 * Math.max(0, Math.sin(angle));
            dot(ctx, x, y, size * (0.012 + 0.008 * fraction(seed * 0.732)), look.tint, alpha);
        }
        if (look.burst && age < BURST_SECONDS) {
            const k = age / BURST_SECONDS; // 0 as the burst starts, 1 when it has gone
            const reach = 1.1 + 1.3 * (1 - (1 - k) * (1 - k)); // it flies out fast, then slows
            for (let i = 0; i < BURST_PARTICLES; i++) {
                const angle = (i / BURST_PARTICLES) * Math.PI * 2;
                const x = cx + Math.cos(angle) * radius * reach;
                const y = cy + Math.sin(angle) * radius * reach;
                dot(ctx, x, y, size * 0.02 * (1 - k * 0.5), look.tint, 1 - k);
            }
        }
    }

    // One picture of the orb at animation time t, in seconds (0 for a still picture). age is how long the state has
    // been on, in seconds; a still picture passes Infinity, so that it shows no burst.
    function paint(ctx, size, look, t, age) {
        const mid = size / 2;
        const breath = look.pulse ? Math.sin(t * look.pulse) : 0;
        const jitter = look.shake ? Math.sin(t * 31) * size * 0.012 : 0;
        const cx = mid + jitter;
        const radius = size * 0.22 * (1 + 0.03 * breath);
        ctx.clearRect(0, 0, size, size);
        halo(ctx, cx, mid, radius, look);
        for (let i = 0; i < look.rings; i++) {
            ring(ctx, cx, mid, radius, i, look, t, false);
        }
        sphere(ctx, cx, mid, radius, look, 0.925 + 0.075 * breath);
        for (let i = 0; i < look.rings; i++) {
            ring(ctx, cx, mid, radius, i, look, t, true);
        }
        particles(ctx, cx, mid, radius, size, look, t, age);
    }

    // The browser's own frame function, or null where there is none (Node, or a page without a display).
    function browserFrame(name) {
        return typeof globalThis[name] === 'function' ? (arg) => globalThis[name](arg) : null;
    }

    // The system setting for reduced motion. If it cannot be read, the person has not asked for less motion.
    function prefersReducedMotion() {
        try {
            return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches === true;
        } catch (err) {
            return false;
        }
    }

    // What a container that cannot show an orb gets back: a handle whose calls do nothing.
    function inert() {
        return { setState() {}, destroy() {} };
    }

    const mounted = new WeakMap(); // container -> the orb on it, so that mounting again replaces it

    function mount(container, options) {
        const opts = options && typeof options === 'object' ? options : {};
        if (!container || typeof container.appendChild !== 'function') {
            return inert();
        }
        const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
        const canvas = doc && typeof doc.createElement === 'function' ? doc.createElement('canvas') : null;
        const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
        if (!ctx) {
            return inert();
        }
        const previous = mounted.get(container);
        if (previous) {
            previous.destroy();
        }

        const size = sizeOf(opts.size);
        const ratio = typeof devicePixelRatio === 'number' && devicePixelRatio > 1
            ? Math.min(devicePixelRatio, MAX_RATIO) : 1;
        const request = typeof opts.requestAnimationFrame === 'function'
            ? opts.requestAnimationFrame : browserFrame('requestAnimationFrame');
        const cancel = typeof opts.cancelAnimationFrame === 'function'
            ? opts.cancelAnimationFrame : browserFrame('cancelAnimationFrame');
        const reduced = typeof opts.reducedMotion === 'boolean' ? opts.reducedMotion : prefersReducedMotion();
        const still = reduced || request === null;

        // The drawing buffer is ratio times the size on the page, so that the orb is sharp on a dense screen.
        canvas.width = Math.round(size * ratio);
        canvas.height = Math.round(size * ratio);
        canvas.style.width = size + 'px';
        canvas.style.height = size + 'px';
        canvas.className = 'orb-canvas';
        canvas.setAttribute('role', 'img');
        container.appendChild(canvas);

        let state = has(LOOK, opts.state) ? opts.state : 'idle';
        canvas.setAttribute('data-state', state);
        canvas.setAttribute('aria-label', LOOK[state].label);

        let live = true;
        let frame = null; // the frame that is waiting to run, or null
        let origin = null; // the first time the loop saw; the animation counts from there
        let clock = 0; // seconds of animation at the last picture
        let since = 0; // the clock when the current state began

        function picture(t) {
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            paint(ctx, size, LOOK[state], t, still ? Infinity : t - since);
        }

        function tick(now) {
            frame = null;
            if (!live) {
                return;
            }
            if (Number.isFinite(now)) {
                if (origin === null) {
                    origin = now;
                }
                clock = Math.max(0, (now - origin) / 1000);
            }
            picture(clock);
            frame = request(tick);
        }

        function setState(next) {
            if (!live || !has(LOOK, next) || next === state) {
                return;
            }
            state = next;
            since = clock;
            canvas.setAttribute('data-state', state);
            canvas.setAttribute('aria-label', LOOK[state].label);
            if (still) {
                picture(clock);
            }
        }

        function destroy() {
            if (!live) {
                return;
            }
            live = false;
            if (frame !== null && cancel) {
                cancel(frame);
            }
            frame = null;
            if (mounted.get(container) === handle) {
                mounted.delete(container);
            }
            if (canvas.parentNode) {
                canvas.parentNode.removeChild(canvas);
            }
        }

        const handle = { setState, destroy };
        mounted.set(container, handle);
        picture(0); // the first picture is drawn at once, so the canvas is never blank
        if (!still) {
            frame = request(tick);
        }
        return handle;
    }

    return { STATES, mount };
});
