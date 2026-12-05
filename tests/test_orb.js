// Tests for web/orb.js: the animated orb. Plain Node, no browser. The container, the canvas and its 2D context
// are small fakes that count what is drawn, and the frame functions are injected, so each test steps the
// animation by hand.
// Run from the project folder:  node tests/test_orb.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../web/orb.js');

const STATES = ['idle', 'thinking', 'writing', 'working', 'done', 'problem'];

// A 2D context. It counts the pictures (clears) and the arcs drawn, and it keeps the colour stops of every
// gradient, so that a test can tell the states apart.
function fakeContext() {
    const ctx = {
        clears: 0,
        arcs: 0,
        gradients: [],
        setTransform() {},
        clearRect() {
            ctx.clears++;
        },
        beginPath() {},
        arc() {
            ctx.arcs++;
        },
        ellipse() {},
        fill() {},
        stroke() {},
        createRadialGradient() {
            const gradient = {
                stops: [],
                addColorStop(offset, colour) {
                    gradient.stops.push(colour);
                },
            };
            ctx.gradients.push(gradient);
            return gradient;
        },
    };
    return ctx;
}

// A canvas with attributes, a style and one 2D context.
function fakeCanvas() {
    const attributes = new Map();
    const canvas = {
        width: 0,
        height: 0,
        className: '',
        style: {},
        parentNode: null,
        ctx: fakeContext(),
        getContext: (kind) => (kind === '2d' ? canvas.ctx : null),
        setAttribute: (key, value) => {
            attributes.set(key, String(value));
        },
        getAttribute: (key) => (attributes.has(key) ? attributes.get(key) : null),
    };
    return canvas;
}

// A container that keeps the canvases put in it, as an element does.
function fakeContainer() {
    const children = [];
    const container = {
        children,
        ownerDocument: {
            createElement: (tag) => {
                assert.equal(tag, 'canvas');
                return fakeCanvas();
            },
        },
        appendChild(child) {
            children.push(child);
            child.parentNode = container;
            return child;
        },
        removeChild(child) {
            const at = children.indexOf(child);
            if (at !== -1) {
                children.splice(at, 1);
            }
            child.parentNode = null;
            return child;
        },
    };
    return container;
}

// Frame functions that wait for the test. A requested frame runs only when the test calls run(time). cancel() records
// the id but leaves the frame where it is, so a test can check that a frame which still runs draws nothing.
function fakeFrames() {
    const waiting = new Map();
    let last = 0;
    const frames = {
        requested: 0,
        cancelled: [],
        request(callback) {
            last++;
            frames.requested++;
            waiting.set(last, callback);
            return last;
        },
        cancel(id) {
            frames.cancelled.push(id);
        },
        run(time) {
            const due = [...waiting.values()];
            waiting.clear();
            for (const callback of due) {
                callback(time);
            }
            return due.length;
        },
        lastId: () => last,
    };
    return frames;
}

// Options for an animated orb that uses the fake frames.
const animated = (frames, extra = {}) => ({
    requestAnimationFrame: frames.request,
    cancelAnimationFrame: frames.cancel,
    reducedMotion: false,
    ...extra,
});

test('the six states are the ones the page uses, and each names itself and looks different', () => {
    assert.deepEqual(O.STATES, STATES);
    const c = fakeContainer();
    const orb = O.mount(c, { size: 64, reducedMotion: true });
    const canvas = c.children[0];
    const labels = new Set();
    const colours = new Set();
    for (const name of STATES) {
        orb.setState(name);
        assert.equal(canvas.getAttribute('data-state'), name);
        labels.add(canvas.getAttribute('aria-label'));
        const gradients = canvas.ctx.gradients;
        colours.add(gradients[gradients.length - 1].stops[0]); // the sphere's highlight, drawn last
    }
    assert.equal(labels.size, 6, 'two states share a label');
    assert.equal(colours.size, 6, 'two states look the same');
    assert.equal(c.children.length, 1);
});

test('the state given at mount is shown, and one that is not a state starts as idle', () => {
    const c = fakeContainer();
    O.mount(c, { state: 'done', reducedMotion: true });
    assert.equal(c.children[0].getAttribute('data-state'), 'done');
    assert.equal(c.children[0].getAttribute('aria-label'), 'Bot is done');

    const other = fakeContainer();
    O.mount(other, { state: 'sleeping', reducedMotion: true });
    assert.equal(other.children[0].getAttribute('data-state'), 'idle');
    O.mount(fakeContainer(), { reducedMotion: true });
});

test('a state that is not one of the six is ignored, and so is anything that is not a state name', () => {
    const c = fakeContainer();
    const frames = fakeFrames();
    const orb = O.mount(c, animated(frames, { state: 'thinking' }));
    const canvas = c.children[0];
    const requested = frames.requested;
    const drawn = canvas.ctx.clears;
    const junk = ['sleeping', '', 'Idle', 'constructor', '__proto__', 'toString', undefined, null, 7, {},
        'x'.repeat(5000)];
    for (const name of junk) {
        orb.setState(name);
    }
    assert.equal(canvas.getAttribute('data-state'), 'thinking');
    assert.equal(canvas.getAttribute('aria-label'), 'Bot is thinking');
    assert.equal(canvas.ctx.clears, drawn, 'an ignored state drew a picture');
    assert.equal(frames.requested, requested, 'an ignored state asked for a frame');
    assert.equal(frames.run(16), 1);
    assert.equal(canvas.getAttribute('data-state'), 'thinking');
});

test('the animation asks for one frame at a time, and each frame draws exactly one picture', () => {
    const c = fakeContainer();
    const frames = fakeFrames();
    const orb = O.mount(c, animated(frames, { size: 64 }));
    const canvas = c.children[0];
    assert.equal(canvas.ctx.clears, 1, 'the first picture is drawn at mount');
    assert.equal(frames.requested, 1, 'one frame is asked for at mount');
    for (let n = 1; n <= 5; n++) {
        assert.equal(frames.run(n * 16), 1, 'one frame waits after ' + (n - 1));
        assert.equal(canvas.ctx.clears, n + 1, 'pictures after ' + n + ' frames');
        assert.equal(frames.requested, n + 1, 'frames asked for after ' + n);
    }
    orb.setState('writing');
    assert.equal(canvas.ctx.clears, 6, 'a change of state waits for the next frame');
    assert.equal(frames.requested, 6);
    assert.equal(frames.run(96), 1);
    assert.equal(canvas.ctx.clears, 7);
    assert.equal(frames.requested, 7);
});

test('done throws a burst that lasts about a second, and then the orb settles', () => {
    const c = fakeContainer();
    const frames = fakeFrames();
    const orb = O.mount(c, animated(frames));
    const ctx = c.children[0].ctx;
    frames.run(0);
    orb.setState('done');
    let before = ctx.arcs;
    frames.run(100); // a tenth of a second in: the burst is still going
    const during = ctx.arcs - before;
    before = ctx.arcs;
    frames.run(2000); // two seconds in: it has gone
    const after = ctx.arcs - before;
    assert.ok(during > after, 'no burst while it is going');
    assert.equal(during - after, 12, 'the burst is twelve particles');
});

test('reduced motion draws one still picture at mount and one for each change, and asks for no frames', () => {
    const c = fakeContainer();
    const frames = fakeFrames();
    const orb = O.mount(c, animated(frames, { reducedMotion: true }));
    const canvas = c.children[0];
    assert.equal(canvas.ctx.clears, 1);
    assert.equal(frames.requested, 0);
    orb.setState('working');
    assert.equal(canvas.ctx.clears, 2);
    assert.equal(frames.run(16), 0);
    assert.equal(frames.requested, 0);
    assert.equal(canvas.ctx.clears, 2);
    orb.destroy();
    assert.deepEqual(frames.cancelled, []);
    assert.equal(c.children.length, 0);
});

test('the system setting for reduced motion is used when the page does not say', () => {
    const frames = fakeFrames();
    const options = { requestAnimationFrame: frames.request, cancelAnimationFrame: frames.cancel };
    try {
        globalThis.matchMedia = (query) => ({ matches: query === '(prefers-reduced-motion: reduce)' });
        O.mount(fakeContainer(), options);
        assert.equal(frames.requested, 0, 'the setting asks for less motion');

        globalThis.matchMedia = () => ({ matches: false });
        O.mount(fakeContainer(), options);
        assert.equal(frames.requested, 1, 'no preference: the orb moves');

        globalThis.matchMedia = () => {
            throw new Error('no media queries here');
        };
        O.mount(fakeContainer(), options);
        assert.equal(frames.requested, 2, 'a setting that cannot be read is no preference');
    } finally {
        delete globalThis.matchMedia;
    }
});

test('with no frame functions at all, the orb is a still picture', () => {
    const c = fakeContainer();
    const orb = O.mount(c, { state: 'working' }); // Node has no requestAnimationFrame
    assert.equal(c.children[0].ctx.clears, 1);
    assert.equal(c.children[0].getAttribute('data-state'), 'working');
    orb.destroy();
    assert.equal(c.children.length, 0);
});

test('destroy cancels the frame that is waiting, removes the canvas and stops the loop for good', () => {
    const c = fakeContainer();
    const frames = fakeFrames();
    const orb = O.mount(c, animated(frames));
    const canvas = c.children[0];
    frames.run(0);
    frames.run(16);
    const waiting = frames.lastId();
    orb.destroy();
    assert.deepEqual(frames.cancelled, [waiting]);
    assert.equal(c.children.length, 0, 'the canvas is removed');
    assert.equal(canvas.parentNode, null);

    // a frame that still runs after destroy draws nothing and asks for no more
    const drawn = canvas.ctx.clears;
    const requested = frames.requested;
    assert.equal(frames.run(32), 1);
    assert.equal(canvas.ctx.clears, drawn);
    assert.equal(frames.requested, requested);

    orb.setState('done');
    orb.destroy();
    assert.deepEqual(frames.cancelled, [waiting], 'a second destroy cancels nothing more');
    assert.equal(canvas.ctx.clears, drawn);
});

test('mounting again on the same container replaces the orb that was there', () => {
    const c = fakeContainer();
    const frames = fakeFrames();
    O.mount(c, animated(frames)); // frame 1 waits
    const second = O.mount(c, animated(frames, { state: 'done' })); // frame 1 is cancelled, frame 2 waits
    assert.equal(c.children.length, 1);
    assert.deepEqual(frames.cancelled, [1]);
    const canvas = c.children[0];
    assert.equal(canvas.getAttribute('data-state'), 'done');
    second.setState('problem');
    assert.equal(canvas.getAttribute('data-state'), 'problem');
    assert.equal(frames.run(16), 2, 'the old frame runs, and draws nothing');
    assert.equal(frames.requested, 3, 'only the new orb asked for a frame');
    assert.equal(c.children.length, 1);
});

test('a container that cannot show an orb gets a handle that does nothing and asks for no frames', () => {
    const frames = fakeFrames();
    const options = animated(frames);
    for (const bad of [undefined, null, 'div', 42, {}]) {
        const orb = O.mount(bad, options);
        orb.setState('done');
        orb.destroy();
        orb.destroy();
    }
    assert.equal(O.mount().setState('idle'), undefined);

    // a container with no 2D drawing: the orb is not added
    const c = fakeContainer();
    c.ownerDocument.createElement = () => ({ getContext: () => null, setAttribute() {}, style: {} });
    const orb = O.mount(c, options);
    orb.setState('thinking');
    assert.equal(c.children.length, 0);
    assert.equal(frames.requested, 0);
});

test('the size is in CSS pixels and held between 24 and 512, and a dense screen gets a sharper canvas', () => {
    const cases = [[undefined, 64], [null, 64], [NaN, 64], ['big', 64], [5, 24], [0, 24], [-3, 24], [100000, 512],
        ['96', 96], [63.6, 64], [128, 128]];
    for (const [size, px] of cases) {
        const c = fakeContainer();
        O.mount(c, { size, reducedMotion: true });
        const canvas = c.children[0];
        assert.equal(canvas.width, px, 'size ' + String(size));
        assert.equal(canvas.height, px, 'size ' + String(size));
        assert.equal(canvas.style.width, px + 'px', 'size ' + String(size));
        assert.equal(canvas.style.height, px + 'px', 'size ' + String(size));
    }
    globalThis.devicePixelRatio = 2;
    try {
        const c = fakeContainer();
        O.mount(c, { size: 64, reducedMotion: true });
        assert.equal(c.children[0].width, 128, 'the drawing is twice the size on the page');
        assert.equal(c.children[0].style.width, '64px');
    } finally {
        delete globalThis.devicePixelRatio;
    }
});
