'use strict';
/* The 15 faces a bot can wear. Every one is a small friendly robot head in 2.5D, drawn on a 24 x 24 grid and
 * lit from the top left: a front with a rounded, lit edge, a thick wall behind it (down and to the right), a
 * soft shadow on the tile, and a face on the front. The art has no colours of its own: each part names a tone
 * and styles.css turns the tones into shades of the bot's colour (.avatar svg .a and friends).
 *
 *   w  white         the brightest light
 *   a  lit           faces that look at the light
 *   b  body          faces in the middle, and rims
 *   c  wall          the side of an object, lit a little
 *   d  deep          the far end of a wall and the dark corners
 *   k  ink           screens, eyes and other dark details
 *   g  glow          a light that is switched on
 *   y  warm          the light of a bulb that is switched on
 *   x  shadow        the soft shadow under an object
 *
 * The lit edge and the soft shadow come from filters (DEFS) that are put in the page once.
 * The names and their order must match config::kBotIcons in src/config.h; each face has something on it
 * that fits its name (a bolt, a mortarboard, headphones, cat ears) so the picker still makes sense.
 */
(function (root) {
  const NAMES = ['bolt', 'spark', 'robot', 'book', 'pencil', 'code', 'rocket', 'bulb', 'flask', 'maths', 'music',
    'palette', 'game', 'globe', 'paw'];
  const LABELS = {
    bolt: 'Bolt', spark: 'Spark', robot: 'Robot', book: 'Book', pencil: 'Pencil', code: 'Code', rocket: 'Rocket',
    bulb: 'Idea', flask: 'Science', maths: 'Maths', music: 'Music', palette: 'Art', game: 'Games', globe: 'World',
    paw: 'Animals',
  };

  // How far the back of every object sits behind its front (down and to the right), in grid units, and how
  // many slices the wall is built from. Everything is drawn a little big and then shrunk by FIT so that the
  // wall fits inside the tile; LIFT moves the whole object up and left so front and wall are centred together.
  const DEPTH = { x: 2.9, y: 3.4 };
  const STEPS = 12;
  // The tiny avatars (the notch, a chat's message marks) are drawn lighter: fewer slices, no edge filter.
  let lite = false;
  const FIT = 0.9;
  const LIFT = { x: -DEPTH.x * FIT / 2, y: -DEPTH.y * FIT / 2 };

  const num = (v) => String(Math.round(v * 100) / 100);
  // Shapes: markup without a colour. A filled shape is painted by the group it sits in.
  const P = (d) => '<path d="' + d + '"/>';
  const Pl = (d, width) => '<path d="' + d + '" fill="none" stroke-width="' + width + '"/>'; // a line
  const R = (x, y, w, h, r) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + (r || 0) + '"/>';
  const C = (x, y, r) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '"/>';
  const Ring = (x, y, r, width) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="none" stroke-width="' + width + '"/>';
  const E = (x, y, rx, ry, turn) => '<ellipse cx="' + x + '" cy="' + y + '" rx="' + rx + '" ry="' + ry + '"' +
    (turn ? ' transform="rotate(' + turn + ' ' + x + ' ' + y + ')"' : '') + '/>';
  const T = (turn, x, y, inner) => '<g transform="rotate(' + turn + ' ' + x + ' ' + y + ')">' + inner + '</g>';
  const S = (scale, x, y, inner) => '<g transform="translate(' + x + ' ' + y + ') scale(' + scale + ')">' + inner + '</g>';
  const pill = (cx, cy, w, h) => R(num(cx - w / 2), num(cy - h / 2), w, h, num(w / 2));
  const smile = (cx, cy, w, drop, width) => Pl('M' + num(cx - w / 2) + ' ' + cy + 'q' + num(w / 2) + ' ' + drop + ' ' + w + ' 0', width);
  const joy = (cx, cy, w, rise, width) => Pl('M' + num(cx - w / 2) + ' ' + cy + 'q' + num(w / 2) + ' ' + (-2 * rise) + ' ' + w + ' 0', width);

  // Two dark round eyes, each with a small glint.
  const eyes = (x1, x2, y, r) => '<g class="k">' + C(x1, y, r) + C(x2, y, r) + '</g><g class="w">' +
    C(num(x1 - r * 0.34), num(y - r * 0.36), num(r * 0.32)) + C(num(x2 - r * 0.34), num(y - r * 0.36), num(r * 0.32)) + '</g>';

  const tone = (cls, inner) => '<g class="' + cls + '">' + inner + '</g>';
  const move = (dx, dy, inner) => '<g transform="translate(' + num(dx) + ' ' + num(dy) + ')">' + inner + '</g>';
  const flat = tone;
  // A shape painted with one of the shared light-and-dark overlays (see DEFS): white and black with some
  // transparency, so it works on every colour.
  const over = (id, shape) => '<g fill="url(#' + id + ')" stroke="none">' + shape + '</g>';

  // The thickness of an object: its outline, stepped from the front to the back, getting darker as it goes.
  // k is how thick (1 is the full depth); a part that sits on top of another is thinner.
  function wall(shape, k) {
    k = k || 1;
    const steps = Math.max(2, Math.round((lite ? 4 : STEPS) * k));
    let out = '';
    for (let i = steps; i >= 1; i--) {
      const far = Math.round((i - 1) / (steps - 1) * 100); // 0 next to the front, 100 at the back
      out += '<g class="wl" style="--t:color-mix(in srgb, var(--td) ' + far + '%, var(--tc))">' +
        move(DEPTH.x * k * i / steps, DEPTH.y * k * i / steps, shape) + '</g>';
    }
    return out;
  }
  // The soft shadow the object throws on the tile: its whole thickness, moved a little further away and blurred.
  const shade = (shape) => '<g class="sh" filter="url(#aeSoft)" transform="translate(' + num(DEPTH.x * 0.55 + 0.7) + ' ' +
    num(DEPTH.y * 0.55 + 1.3) + ')">' + tone('x', shape + move(DEPTH.x * 0.5, DEPTH.y * 0.5, shape) +
    move(DEPTH.x, DEPTH.y, shape)) + '</g>';
  // A front, lit at its edge and shaded across: everything inside gets the lit edge.
  const lit = (inner) => (lite ? '<g>' : '<g filter="url(#aeClay)">') + inner + '</g>';
  const body = (shape, cls) => lit(flat(cls, shape) + over('aeShade', shape));
  // A part that stands on the part below it, with a thickness of its own.
  const part = (shape, cls, k) => wall(shape, k) + body(shape, cls);
  // A dark screen set into the front: a thin dark rim on the top left makes it look sunk in.
  const screen = (x, y, w, h, r) => flat('k', R(x, y, w, h, r)) + flat('d', R(x + 0.5, y + 0.5, w - 0.5, h - 0.5, Math.max(0, r - 0.2)));
  // A whole object: its shadow, its wall, and then the parts from the back to the front.
  function solid(sil, stack) {
    return '<g transform="translate(' + num(LIFT.x) + ' ' + num(LIFT.y) + ') translate(12 12) scale(' + FIT + ') translate(-12 -12)">' +
      shade(sil) + wall(sil) + stack.join('') + '</g>';
  }

  const ART = {
    // Lightning: a visor and a lightning bolt for an antenna.
    bolt: () => {
      const head = R(4.4, 9.8, 15.2, 10.8, 4.6);
      const bolt = S(0.5, 6, -0.6, P('M14.6 2 5.6 13.2h5.2l-1.4 8.4 9.2-11.6h-5.4z'));
      return solid(head + bolt, [
        body(bolt, 'a'), body(head, 'a'),
        screen(6.4, 11.6, 11.2, 7, 2.6),
        flat('g', pill(9.6, 14.7, 2.1, 3) + pill(14.4, 14.7, 2.1, 3) + smile(12, 17.1, 3, 1.2, 0.9)),
      ]);
    },
    // Spark: a round friendly face with a small asterisk on a stalk.
    spark: () => {
      const head = R(4.2, 7.4, 15.6, 13.2, 6.4);
      const arm = (turn) => T(turn, 12, 10.5, Pl('M10.1 10.5h3.8', 1.15));
      return solid(head, [
        body(head, 'a'),
        flat('d', arm(0) + arm(45) + arm(90) + arm(135)),
        flat('b', E(7, 17.2, 1.5, 1, 0) + E(17, 17.2, 1.5, 1, 0)),
        eyes(9, 15, 14.9, 1.4),
        flat('k', smile(12, 17.6, 3.4, 1.8, 1.1)),
      ]);
    },
    // Robot: the classic: a boxy head, a ball on an antenna, ear pods and a grille for a mouth.
    robot: () => {
      const head = R(4.4, 8.4, 15.2, 12.2, 3.8);
      const pods = R(1.8, 12.2, 2.8, 5, 1.2) + R(19.4, 12.2, 2.8, 5, 1.2);
      const ball = C(12, 3.4, 1.9);
      const stick = Pl('M12 8.6V4.6', 1.5);
      return solid(head + pods + ball + stick, [
        flat('c', stick), body(pods, 'b'), body(ball, 'a'), body(head, 'a'),
        screen(6.4, 10.4, 11.2, 7.4, 2.6),
        flat('g', C(9.6, 13.4, 1.35) + C(14.4, 13.4, 1.35) + smile(12, 15.7, 3.4, 1.3, 0.9)),
      ]);
    },
    // Book: a scholar in a mortarboard and round glasses.
    book: () => {
      const head = R(4.2, 8.8, 15.6, 11.8, 5.6);
      const cap = P('M7.4 8.2v3c0 1.3 2 2.1 4.6 2.1s4.6-.8 4.6-2.1v-3z');
      const board = P('M12 2.4 2.6 5.8 12 9.2l9.4-3.4z');
      const tassel = Pl('M20.2 6.4v4.4', 0.9) + C(20.2, 11.4, 1);
      return solid(head + cap + board + tassel, [
        body(head, 'a'), part(cap, 'b', 0.4), part(board, 'd', 0.4), flat('b', tassel),
        flat('w', C(8.9, 14.6, 2.6) + C(15.1, 14.6, 2.6)),
        flat('d', Ring(8.9, 14.6, 2.6, 1) + Ring(15.1, 14.6, 2.6, 1) + Pl('M11.5 14.2h1', 0.9)),
        flat('k', C(9.1, 14.8, 1.1) + C(14.9, 14.8, 1.1) + smile(12, 18.4, 2.8, 1.2, 0.9)),
      ]);
    },
    // Pencil: a writer with a pencil behind the ear.
    pencil: () => {
      const head = R(4.2, 8.2, 15.6, 12.4, 6);
      const turn = (inner) => T(22, 17, 11, inner);
      const pencil = turn(P('M15.3 5.2h3.4L17 0.8z') + R(15.3, 5.2, 3.4, 9, 0.4));
      return solid(head + pencil, [
        body(pencil, 'b'),
        flat('a', turn(P('M15.3 5.2h1.4v9h-1.4z'))),
        flat('c', turn(R(15.3, 4.8, 3.4, 1))),
        flat('k', turn(P('M16.2 2.6h1.6L17 0.8z'))),
        body(head, 'a'),
        eyes(9, 15, 13.8, 1.4),
        flat('k', P('M9.8 16.6h4.4a2.2 2.1 0 0 1-4.4 0z')),
        flat('b', E(6.8, 16.2, 1.4, 1, 0) + E(17.2, 16.2, 1.4, 1, 0)),
      ]);
    },
    // Code: chevrons for eyes and a cursor for a mouth.
    code: () => {
      const head = R(4.2, 8, 15.6, 12.6, 3.4);
      const pods = R(2, 12.4, 2.2, 4.6, 0.9) + R(19.8, 12.4, 2.2, 4.6, 0.9);
      return solid(head + pods, [
        body(pods, 'b'), body(head, 'a'),
        screen(6.4, 10.2, 11.2, 7.6, 2.4),
        flat('g', Pl('M10.5 11.9 8.7 13.7l1.8 1.8', 1.2) + Pl('M13.5 11.9l1.8 1.8-1.8 1.8', 1.2) + Pl('M10.6 16.9h2.8', 1)),
      ]);
    },
    // Rocket: an astronaut: a round helmet with a big visor and a little antenna.
    rocket: () => {
      const collar = R(8.2, 18.6, 7.6, 2.8, 1.3);
      const helmet = C(12, 11.8, 8.2);
      const pods = R(2.2, 10, 2.6, 4.8, 1.1) + R(19.2, 10, 2.6, 4.8, 1.1);
      const ball = C(19, 3.2, 1.3);
      const stalk = Pl('M17.4 5.6 18.7 4', 1.1);
      return solid(collar + helmet + pods + ball + stalk, [
        flat('c', stalk), body(ball, 'a'), body(collar, 'b'), body(pods, 'b'), body(helmet, 'a'),
        screen(6.2, 7.8, 11.6, 8.4, 4.2),
        flat('w', Pl('M7.9 11.2q.6-1.8 2.4-2.4', 0.9)),
        flat('g', C(9.7, 12.4, 1.25) + C(14.3, 12.4, 1.25) + smile(12, 14.6, 2.6, 1.2, 0.8)),
      ]);
    },
    // Idea: a glowing bulb on top of the head.
    bulb: () => {
      const head = R(4.2, 9.6, 15.6, 11, 6);
      const glass = P('M12 1.2a3.5 3.5 0 0 0-2.2 6.2c.4.4.6.8.6 1.3v.4h3.2v-.4c0-.5.2-.9.6-1.3A3.5 3.5 0 0 0 12 1.2z');
      const cap = R(10.1, 8.6, 3.8, 2, 0.7);
      return solid(head + glass + cap, [
        body(cap, 'c'), body(glass, 'y'), body(head, 'a'),
        flat('w', C(11.2, 3.9, 1.3)),
        eyes(9, 15, 14.6, 1.4),
        flat('k', P('M9.9 17.3h4.2a2.1 2 0 0 1-4.2 0z')),
        flat('b', E(6.8, 17, 1.4, 1, 0) + E(17.2, 17, 1.4, 1, 0)),
      ]);
    },
    // Science: wild hair and goggles pushed up on the forehead.
    flask: () => {
      const head = R(4.4, 8.6, 15.2, 12, 5.4);
      const hair = E(8.4, 7.2, 2.2, 2.6, -20) + E(12, 5.8, 2.4, 3.2, 0) + E(15.6, 7.2, 2.2, 2.6, 20);
      return solid(head + hair, [
        body(hair, 'b'), body(head, 'a'),
        flat('d', R(4.2, 12.4, 15.6, 4, 2)),
        flat('c', C(8.8, 14.4, 3.1) + C(15.2, 14.4, 3.1)),
        flat('w', C(8.8, 14.4, 2.4) + C(15.2, 14.4, 2.4)),
        flat('k', C(9, 14.6, 1.25) + C(15, 14.6, 1.25)),
        flat('k', P('M9.6 18.2h4.8c0 1.6-1.1 2.3-2.4 2.3s-2.4-.7-2.4-2.3z')),
      ]);
    },
    // Maths: a calculator for a face: a little screen with eyes, and keys for a mouth.
    maths: () => {
      const head = R(4.6, 7.2, 14.8, 13.6, 3.4);
      return solid(head, [
        body(head, 'a'),
        screen(6.6, 9, 10.8, 5.4, 1.8),
        flat('g', C(9.8, 11.7, 1.2) + C(14.2, 11.7, 1.2)),
        flat('b', R(6.9, 16, 3, 2.2, 1) + R(10.5, 16, 3, 2.2, 1) + R(14.1, 16, 3, 2.2, 1)),
        flat('d', R(14.1, 16, 3, 2.2, 1)),
      ]);
    },
    // Music: headphones, closed happy eyes and a singing mouth.
    music: () => {
      const head = R(5.4, 7.6, 13.2, 13, 5.6);
      const band = Pl('M5.2 13.2C5.2 3.6 18.8 3.6 18.8 13.2', 1.9);
      const cups = R(2.2, 11, 4, 7, 1.9) + R(17.8, 11, 4, 7, 1.9);
      return solid(head + band + cups, [
        flat('d', band), body(head, 'a'), part(cups, 'b', 0.5),
        flat('d', R(2.9, 12, 1.3, 5, 0.65) + R(19.8, 12, 1.3, 5, 0.65)),
        flat('k', joy(9.2, 13.2, 2.8, 1.2, 1.1) + joy(14.8, 13.2, 2.8, 1.2, 1.1) + E(12, 16.8, 1.3, 1.6, 0)),
        flat('b', E(7.6, 16.4, 1.3, 0.9, 0) + E(16.4, 16.4, 1.3, 0.9, 0)),
      ]);
    },
    // Art: a beret.
    palette: () => {
      const head = R(4.4, 9, 15.2, 11.6, 5.8);
      const beret = P('M4.4 11C3.8 5.6 8.6 3 13.4 3.4c4.4.4 6.6 2.8 6.2 7.2C17 9.4 8 9.4 4.4 11z');
      return solid(head + beret, [
        body(head, 'a'), part(beret, 'b', 0.5), flat('d', C(13.4, 2.8, 0.9)),
        eyes(9, 15, 14.2, 1.4),
        flat('k', smile(12, 16.8, 3.4, 1.8, 1.1)),
        flat('c', C(17.3, 17.2, 1.1)) + flat('d', C(6.9, 17.2, 1.1)),
      ]);
    },
    // Games: pixel eyes and a headset.
    game: () => {
      const head = R(3.8, 8.4, 16.4, 12.2, 4.4);
      const cups = R(1.6, 11.6, 2.6, 5.2, 1.1) + R(19.8, 11.6, 2.6, 5.2, 1.1);
      const boom = Pl('M2.9 16.6c0 3 1.4 4.4 4.2 4.4', 1.3);
      const tip = C(7.6, 21, 1.3);
      return solid(head + cups + boom + tip, [
        flat('d', boom), body(tip, 'b'), body(cups, 'b'), body(head, 'a'),
        screen(6, 10.4, 12, 7.2, 2.2),
        flat('g', R(8.2, 12, 2.2, 2.2, 0.4) + R(13.6, 12, 2.2, 2.2, 0.4) + R(9.4, 15.6, 1.2, 1, 0.3) + R(10.6, 16.2, 2.8, 1, 0.3) + R(13.4, 15.6, 1.2, 1, 0.3)),
      ]);
    },
    // World: an explorer's hat.
    globe: () => {
      const head = R(4.6, 10.2, 14.8, 10.4, 5.2);
      const dome = P('M6 11C6 5 9 3 12 3s6 2 6 8z');
      const brim = E(12, 11, 9.6, 1.9, 0);
      return solid(head + dome + brim, [
        body(head, 'a'), part(dome, 'b', 0.5), part(brim, 'b', 0.4),
        flat('d', R(6.2, 8.4, 11.6, 1.8, 0.5)),
        eyes(9, 15, 14.6, 1.4),
        flat('k', smile(12, 17, 3.2, 1.6, 1.1)),
        flat('b', E(6.9, 17, 1.3, 0.9, 0) + E(17.1, 17, 1.3, 1, 0)),
      ]);
    },
    // Animals: a cat.
    paw: () => {
      const head = R(3.8, 8.6, 16.4, 12, 6.2);
      const ears = P('M4.6 12.4 5 3.4 11 8.8z') + P('M19.4 12.4 19 3.4 13 8.8z');
      return solid(head + ears, [
        body(ears, 'a'),
        flat('b', P('M6.2 9.6 6.4 5.8 9 8.4z') + P('M17.8 9.6 17.6 5.8 15 8.4z')),
        body(head, 'a'),
        flat('k', E(8.9, 13.8, 1.2, 1.8, 0) + E(15.1, 13.8, 1.2, 1.8, 0)),
        flat('d', P('M10.9 15.9h2.2L12 17.2z')),
        flat('k', Pl('M12 17.2q-.8 1.3-2 .8M12 17.2q.8 1.3 2 .8', 0.7)),
        flat('c', Pl('M3 15.2 6.2 15.6M3 17.6 6.2 17M21 15.2l-3.2.4M21 17.6l-3.2-.6', 0.6)),
      ]);
    },
  };

  // The filters every icon uses, and an overlay for rounder faces. They hold no colour of their own, so one
  // copy serves every bot: put it in the page once (svg() does that).
  //   aeClay   lights the edge of a front with a soft bevel (light from the top left)
  //   aeSoft   blurs a shadow
  //   aeShade  white at the top left, black at the bottom right, both faint
  const DEFS = '<svg id="aether-icon-defs" width="0" height="0" aria-hidden="true" focusable="false" ' +
    'style="position:absolute;width:0;height:0;overflow:hidden"><defs>' +
    '<filter id="aeClay" filterUnits="userSpaceOnUse" x="-6" y="-6" width="36" height="36" color-interpolation-filters="sRGB">' +
    '<feOffset in="SourceAlpha" dx="0.7" dy="0.7" result="m1"/>' +
    '<feComposite in="SourceAlpha" in2="m1" operator="out" result="rimA"/>' +
    '<feGaussianBlur in="rimA" stdDeviation="0.3" result="rimB"/>' +
    '<feFlood flood-color="#ffffff" flood-opacity="0.9"/><feComposite in2="rimB" operator="in" result="rimC"/>' +
    '<feComposite in="rimC" in2="SourceAlpha" operator="in" result="rim"/>' +
    '<feOffset in="SourceAlpha" dx="1.9" dy="1.9" result="m2"/>' +
    '<feComposite in="SourceAlpha" in2="m2" operator="out" result="glowA"/>' +
    '<feGaussianBlur in="glowA" stdDeviation="0.9" result="glowB"/>' +
    '<feFlood flood-color="#ffffff" flood-opacity="0.5"/><feComposite in2="glowB" operator="in" result="glowC"/>' +
    '<feComposite in="glowC" in2="SourceAlpha" operator="in" result="glow"/>' +
    '<feOffset in="SourceAlpha" dx="-1.5" dy="-1.5" result="m3"/>' +
    '<feComposite in="SourceAlpha" in2="m3" operator="out" result="darkA"/>' +
    '<feGaussianBlur in="darkA" stdDeviation="0.8" result="darkB"/>' +
    '<feFlood flood-color="#10204a" flood-opacity="0.34"/><feComposite in2="darkB" operator="in" result="darkC"/>' +
    '<feComposite in="darkC" in2="SourceAlpha" operator="in" result="dark"/>' +
    '<feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="dark"/><feMergeNode in="glow"/><feMergeNode in="rim"/></feMerge></filter>' +
    '<filter id="aeSoft" filterUnits="userSpaceOnUse" x="-6" y="-6" width="36" height="36">' +
    '<feGaussianBlur stdDeviation="1"/></filter>' +
    '<linearGradient id="aeShade" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="#fff" stop-opacity="0.34"/><stop offset="0.5" stop-color="#fff" stop-opacity="0"/>' +
    '<stop offset="1" stop-color="#233a8a" stop-opacity="0.22"/></linearGradient>' +
    '</defs></svg>';

  function ensureDefs() {
    if (typeof document === 'undefined' || !document.body || document.getElementById('aether-icon-defs')) return;
    document.body.insertAdjacentHTML('afterbegin', DEFS);
  }

  const SIZE = '<svg viewBox="0 0 24 24" aria-hidden="true">';
  function art(name, small) {
    // a name that is not one of the fifteen (even "constructor" or "__proto__") draws the robot
    const make = Object.prototype.hasOwnProperty.call(ART, name) ? ART[name] : ART.robot;
    lite = !!small;
    try {
      return make();
    } finally {
      lite = false;
    }
  }
  // The icon as an <svg> (small: for the tiny avatars, drawn lighter).
  function svg(name, small) {
    ensureDefs();
    return SIZE + art(name, small) + '</svg>';
  }

  const api = { NAMES, LABELS, art, svg, ART, DEFS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AetherIcons = api;
})(typeof self !== 'undefined' ? self : this);
