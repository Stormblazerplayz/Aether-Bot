'use strict';
/* The 15 faces a bot can wear. Every one is a friendly, rounded robot head in 2.5D, drawn on a 24 x 24 grid and
 * lit from the top left, in the Grok style: a rounded front with a bevelled, lit edge, a glossy shine on the front,
 * a thick wall behind it (down and to the right), a soft shadow on the tile, and a face with expressive eyes and
 * mouths. The art has no colours of its own: each part names a tone and styles.css turns the tones into shades of
 * the bot's colour (.avatar svg .a and friends).
 *
 *   w  white         the brightest light: shines and glints
 *   a  lit           the fronts, the faces that look at the light
 *   b  body          the middle tone: parts that stand out, cheeks, rims
 *   c  wall          the side of an object, lit a little
 *   d  deep          the far end of a wall and the dark corners
 *   k  ink           screens, eyes, mouths and other dark details
 *   g  glow          a light that is switched on
 *   y  warm          the light of a bulb that is switched on
 *   x  shadow        the soft shadow under an object
 *
 * The eyes of every face sit in a group with the class "eyes", so the bot rail can blink them (effects.css).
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
  const R = (x, y, w, h, r) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h +
    '" rx="' + (r || 0) + '"/>';
  const C = (x, y, r) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '"/>';
  const Ring = (x, y, r, width) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="none" stroke-width="' +
    width + '"/>';
  const E = (x, y, rx, ry, turn) => '<ellipse cx="' + x + '" cy="' + y + '" rx="' + rx + '" ry="' + ry + '"' +
    (turn ? ' transform="rotate(' + turn + ' ' + x + ' ' + y + ')"' : '') + '/>';
  const T = (turn, x, y, inner) => '<g transform="rotate(' + turn + ' ' + x + ' ' + y + ')">' + inner + '</g>';
  const S = (scale, x, y, inner) => '<g transform="translate(' + x + ' ' + y + ') scale(' + scale + ')">' + inner +
    '</g>';
  const pill = (cx, cy, w, h) => R(num(cx - w / 2), num(cy - h / 2), w, h, num(w / 2));
  const smile = (cx, cy, w, drop, width) => Pl('M' + num(cx - w / 2) + ' ' + cy + 'q' + num(w / 2) + ' ' + drop + ' ' +
    w + ' 0', width);
  const joy = (cx, cy, w, rise, width) => Pl('M' + num(cx - w / 2) + ' ' + cy + 'q' + num(w / 2) + ' ' +
    (-2 * rise) + ' ' + w + ' 0', width);
  // A filled grin: a flat top and a round bottom, like a half moon.
  const grin = (cx, cy, w, h) => P('M' + num(cx - w / 2) + ' ' + cy + 'h' + w + 'a' + num(w / 2) + ' ' + h +
    ' 0 0 1 ' + num(-w) + ' 0z');
  // An open mouth: an ellipse.
  const oh = (cx, cy, rx, ry) => E(cx, cy, rx, ry, 0);

  // A group that carries a tone (or a name the stylesheet knows); its shapes are painted by that tone.
  const group = (cls, inner) => '<g class="' + cls + '">' + inner + '</g>';
  const flat = (cls, inner) => group(cls, inner);
  const move = (dx, dy, inner) => '<g transform="translate(' + num(dx) + ' ' + num(dy) + ')">' + inner + '</g>';
  // A shape painted with one of the shared light-and-dark overlays (see DEFS): white and black with some
  // transparency, so it works on every colour.
  const over = (id, shape) => '<g fill="url(#' + id + ')" stroke="none">' + shape + '</g>';

  // The small white shine on an eye: at its top left, so every eye looks wet and lit.
  const shine = (x, y, r) => C(num(x - r * 0.36), num(y - r * 0.4), num(r * 0.34));
  // Two dark round eyes, each with a shine. They sit in one group, the one the rail blinks.
  const eyes = (x1, x2, y, r) => group('eyes', flat('k', C(x1, y, r) + C(x2, y, r)) +
    flat('w', shine(x1, y, r) + shine(x2, y, r)));
  // Two happy eyes, arches like ^ ^.
  const happy = (x1, x2, y, w) => group('eyes', flat('k', joy(x1, y, w, 1.2, 1.1) + joy(x2, y, w, 1.2, 1.1)));
  // A brow: a short bar, tipped by turn (degrees, clockwise) around its middle.
  const brow = (x, y, w, turn) => flat('k', T(turn, x, y, Pl('M' + num(x - w / 2) + ' ' + y + 'h' + w, 0.95)));
  // A cheek, a little darker than the front.
  const cheek = (x, y) => flat('b', E(x, y, 1.45, 0.9, 0));
  // A glossy highlight: a white ellipse on the front, a little see-through so the front shows under it.
  const gloss = (x, y, rx, ry, turn) => '<g class="w" opacity="0.85">' + E(x, y, rx, ry, turn) + '</g>';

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
  const shade = (shape) => '<g class="sh" filter="url(#aeSoft)" transform="translate(' +
    num(DEPTH.x * 0.55 + 0.7) + ' ' + num(DEPTH.y * 0.55 + 1.3) + ')">' + flat('x', shape + move(DEPTH.x * 0.5,
      DEPTH.y * 0.5, shape) + move(DEPTH.x, DEPTH.y, shape)) + '</g>';
  // A front, lit at its edge and shaded across: everything inside gets the lit edge.
  const lit = (inner) => (lite ? '<g>' : '<g filter="url(#aeClay)">') + inner + '</g>';
  const body = (shape, cls) => lit(flat(cls, shape) + over('aeShade', shape));
  // A part that stands on the part below it, with a thickness of its own.
  const part = (shape, cls, k) => wall(shape, k) + body(shape, cls);
  // A dark screen set into the front: a thin dark rim on the top left makes it look sunk in.
  const screen = (x, y, w, h, r) => flat('k', R(x, y, w, h, r)) +
    flat('d', R(x + 0.5, y + 0.5, w - 0.5, h - 0.5, Math.max(0, r - 0.2)));
  // A whole object: its shadow, its wall, and then the parts from the back to the front.
  function solid(sil, stack) {
    return '<g transform="translate(' + num(LIFT.x) + ' ' + num(LIFT.y) + ') translate(12 12) scale(' + FIT +
      ') translate(-12 -12)">' + shade(sil) + wall(sil) + stack.join('') + '</g>';
  }

  const ART = {
    // Lightning: a visor with glowing eyes, and a lightning bolt for an antenna.
    bolt: () => {
      const head = R(3.8, 8.8, 16.4, 12.4, 6.4);
      const bolt = S(0.5, 6.1, -0.4, P('M14.6 2 5.6 13.2h5.2l-1.4 8.4 9.2-11.6h-5.4z'));
      return solid(head + bolt, [
        body(bolt, 'a'), body(head, 'a'),
        screen(6.6, 11.4, 10.8, 6.8, 3.4),
        group('eyes', flat('g', pill(9.6, 14.4, 2.1, 3) + pill(14.4, 14.4, 2.1, 3))),
        flat('g', smile(12, 17.6, 3.2, 1.1, 0.9)),
        gloss(9, 10.5, 2.6, 1, -12),
      ]);
    },
    // Spark: a round, cheerful face with a small asterisk on the forehead.
    spark: () => {
      const head = R(3.8, 7.8, 16.4, 13.6, 7);
      const arm = (turn) => T(turn, 12, 10.2, Pl('M10.4 10.2h3.2', 1.1));
      return solid(head, [
        body(head, 'a'),
        flat('d', arm(0) + arm(45) + arm(90) + arm(135)),
        eyes(9, 15, 13.9, 1.55),
        cheek(6.6, 17.2), cheek(17.4, 17.2),
        flat('k', grin(12, 16.8, 4.2, 2.3)),
        gloss(8.2, 10, 2.2, 0.9, -16),
      ]);
    },
    // Robot: the classic: a rounded head, a ball on an antenna, ear pods and a glowing screen for a face.
    robot: () => {
      const head = R(4.2, 8.6, 15.6, 12.4, 6.2);
      const pods = R(2, 12, 2.6, 4.8, 1.3) + R(19.4, 12, 2.6, 4.8, 1.3);
      const ball = C(12, 3.6, 2);
      const stick = Pl('M12 8.8V5.4', 1.5);
      return solid(head + pods + ball + stick, [
        flat('c', stick), body(pods, 'b'), body(ball, 'a'), body(head, 'a'),
        screen(6.6, 10.8, 10.8, 7, 3.4),
        group('eyes', flat('g', C(9.6, 13.6, 1.4) + C(14.4, 13.6, 1.4)) + flat('w', shine(9.6, 13.6, 1.4) +
          shine(14.4, 13.6, 1.4))),
        flat('g', smile(12, 16.4, 3.4, 1.3, 0.9)),
        gloss(8.8, 10, 2.3, 0.9, -14),
      ]);
    },
    // Book: a scholar in a mortarboard and round glasses, with a calm smile.
    book: () => {
      const head = R(4, 9.4, 16, 12, 6.2);
      const cap = P('M7.6 8.8v3.4c0 1.2 2 2 4.4 2s4.4-.8 4.4-2V8.8z');
      const board = P('M12 2.2 2.8 5.7c-.5.2-.5.9 0 1.1L12 10.3l9.2-3.5c.5-.2.5-.9 0-1.1z');
      const tassel = Pl('M20.4 6.2v4.8', 0.9) + C(20.4, 11.6, 1);
      return solid(head + cap + board + tassel, [
        body(head, 'a'), part(cap, 'b', 0.4), part(board, 'd', 0.4), flat('b', tassel),
        flat('w', C(8.9, 14.6, 2.7) + C(15.1, 14.6, 2.7)),
        flat('d', Ring(8.9, 14.6, 2.7, 0.9) + Ring(15.1, 14.6, 2.7, 0.9) + Pl('M11.6 14.4h0.8', 0.9)),
        group('eyes', flat('k', C(9.1, 14.8, 1.15) + C(14.9, 14.8, 1.15)) + flat('w', shine(9.1, 14.8, 1.15) +
          shine(14.9, 14.8, 1.15))),
        flat('k', smile(12, 18.4, 2.8, 1.1, 0.9)),
        gloss(8.4, 10.9, 2, 0.8, -18),
      ]);
    },
    // Pencil: a writer with a pencil behind the ear. The eyes glance to the side, as if reading a line.
    pencil: () => {
      const head = R(4, 8.8, 16, 12.6, 6.6);
      const turn = (inner) => T(22, 17, 11, inner);
      const pencil = turn(P('M15.3 5.2h3.4L17 0.8z') + R(15.3, 5.2, 3.4, 9, 0.4));
      return solid(head + pencil, [
        body(pencil, 'b'),
        flat('a', turn(P('M15.3 5.2h1.4v9h-1.4z'))),
        flat('c', turn(R(15.3, 4.8, 3.4, 1))),
        flat('k', turn(P('M16.2 2.6h1.6L17 0.8z'))),
        body(head, 'a'),
        group('eyes', flat('k', C(9.2, 14, 1.5) + C(15.2, 14, 1.5)) + flat('w', C(10.1, 13.4, 0.5) +
          C(16.1, 13.4, 0.5))),
        brow(9.2, 11.2, 2.6, 0), brow(15.2, 11.2, 2.6, 0),
        flat('k', smile(12, 17.6, 2.6, 1, 0.9)),
        cheek(7.2, 17.4), cheek(16.8, 17.4),
        gloss(8.6, 10.6, 2.3, 0.85, -16),
      ]);
    },
    // Code: a screen for a face, with a prompt for eyes and a cursor for a mouth.
    code: () => {
      const head = R(3.8, 7.6, 16.4, 13.4, 6.4);
      const pods = R(1.8, 12, 2.4, 5, 1.2) + R(19.8, 12, 2.4, 5, 1.2);
      return solid(head + pods, [
        body(pods, 'b'), body(head, 'a'),
        screen(6.2, 10, 11.6, 8, 3.6),
        group('eyes', flat('g', Pl('M10.4 11.8 8.6 13.6l1.8 1.8', 1.25) + Pl('M13.6 11.8l1.8 1.8-1.8 1.8', 1.25))),
        flat('g', Pl('M10.6 16.8h2.8', 1.1)),
        gloss(8.2, 9.4, 2.3, 0.85, -16),
      ]);
    },
    // Rocket: an astronaut: a round helmet with a big visor, a shine on it and a little antenna.
    rocket: () => {
      const collar = R(8, 18.8, 8, 2.8, 1.4);
      const helmet = C(12, 11.8, 8.6);
      const pods = R(1.8, 10, 2.8, 5, 1.4) + R(19.4, 10, 2.8, 5, 1.4);
      const ball = C(19.2, 3.2, 1.4);
      const stalk = Pl('M17.6 5.4 18.9 4', 1.1);
      return solid(collar + helmet + pods + ball + stalk, [
        flat('c', stalk), body(ball, 'a'), body(collar, 'b'), body(pods, 'b'), body(helmet, 'a'),
        screen(6, 7.6, 12, 8.8, 4.4),
        flat('w', Pl('M7.8 11.2q.6-1.9 2.5-2.5', 0.9)),
        group('eyes', flat('g', C(9.6, 12.4, 1.35) + C(14.4, 12.4, 1.35))),
        flat('g', smile(12, 14.8, 2.8, 1.3, 0.8)),
        gloss(9, 5.6, 2.2, 0.8, -26),
      ]);
    },
    // Idea: a glowing bulb on top of the head, big eyes that are wide awake, and an "o" of surprise.
    bulb: () => {
      const head = R(3.8, 9.8, 16.4, 11.2, 6.4);
      const glass = P('M12 1.2a3.5 3.5 0 0 0-2.2 6.2c.4.4.6.8.6 1.3v.4h3.2v-.4c0-.5.2-.9.6-1.3A3.5 3.5 0 0 0 12 1.2z');
      const cap = R(10.1, 8.6, 3.8, 2, 0.7);
      return solid(head + glass + cap, [
        body(cap, 'c'), body(glass, 'y'), body(head, 'a'),
        flat('w', C(11.2, 3.8, 1.3)),
        group('eyes', flat('k', C(9, 14.6, 1.6) + C(15, 14.6, 1.6)) + flat('w', shine(9, 14.6, 1.6) +
          shine(15, 14.6, 1.6))),
        flat('k', oh(12, 18.4, 1.3, 1.5)),
        cheek(6.8, 17.2), cheek(17.2, 17.2),
        gloss(8, 11.8, 2.1, 0.8, -18),
      ]);
    },
    // Science: wild hair and goggles pushed up on the forehead, with a grin that has teeth.
    flask: () => {
      const head = R(3.9, 9, 16.2, 11.8, 6);
      const hair = E(8.2, 7.4, 2.3, 2.6, -22) + E(12, 6.2, 2.5, 3.1, 0) + E(15.8, 7.4, 2.3, 2.6, 22);
      return solid(head + hair, [
        body(hair, 'b'), body(head, 'a'),
        flat('d', R(3.9, 12.6, 16.2, 3.6, 1.8)),
        flat('c', C(8.8, 14.4, 3.1) + C(15.2, 14.4, 3.1)),
        flat('w', C(8.8, 14.4, 2.4) + C(15.2, 14.4, 2.4)),
        group('eyes', flat('k', C(9, 14.6, 1.3) + C(15, 14.6, 1.3))),
        flat('k', grin(12, 18.2, 4.6, 2.6)),
        flat('w', R(9.6, 18.2, 4.8, 1, 0.5)),
        gloss(7.6, 10.6, 1.9, 0.75, -18),
      ]);
    },
    // Maths: a calculator for a face: a little display with two digits for eyes, and keys for a smile.
    maths: () => {
      const head = R(4.2, 6.8, 15.6, 14.4, 5.4);
      return solid(head, [
        body(head, 'a'),
        screen(6.4, 8.8, 11.2, 5.8, 2.4),
        group('eyes', flat('g', C(9.6, 11.7, 1.25) + C(14.4, 11.7, 1.25))),
        flat('b', R(6.6, 15.8, 3.4, 2.4, 1.1) + R(10.3, 15.8, 3.4, 2.4, 1.1)),
        flat('d', R(14, 15.8, 3.4, 2.4, 1.1)),
        gloss(8.2, 8, 2, 0.7, -20),
      ]);
    },
    // Music: headphones, happy closed eyes and a singing mouth.
    music: () => {
      const head = R(5, 7.6, 14, 13.4, 6.4);
      const band = Pl('M5 13C5 3.6 19 3.6 19 13', 1.9);
      const cups = R(2.2, 10.8, 4.2, 7.2, 2.1) + R(17.6, 10.8, 4.2, 7.2, 2.1);
      return solid(head + band + cups, [
        flat('d', band), body(head, 'a'), part(cups, 'b', 0.5),
        flat('d', R(2.9, 11.8, 1.4, 5.2, 0.7) + R(19.7, 11.8, 1.4, 5.2, 0.7)),
        happy(9.2, 14.8, 13.4, 2.8),
        flat('k', oh(12, 17.2, 1.4, 1.7)),
        cheek(7.4, 16.6), cheek(16.6, 16.6),
        gloss(9, 9.6, 2, 0.75, -14),
      ]);
    },
    // Art: a beret, one open eye and one wink, and a smile.
    palette: () => {
      const head = R(3.8, 9.4, 16.4, 11.4, 6.2);
      const beret = P('M3.8 11.8C3.2 6 8.4 2.8 13.4 3.2c4.6.4 7.2 2.8 6.8 7.4-3.6-.6-9.6-.6-16.4 1.2z');
      return solid(head + beret, [
        body(head, 'a'), part(beret, 'b', 0.5), flat('d', C(13.4, 2.9, 0.9)),
        group('eyes', flat('k', C(9, 14.4, 1.45)) + flat('w', shine(9, 14.4, 1.45)) + flat('k', joy(15, 14.4, 2.8,
          1.2, 1.1))),
        flat('k', smile(12, 17.6, 3.6, 2, 1.1)),
        cheek(6.8, 16.8), cheek(17.2, 16.8),
        gloss(6.6, 12.2, 1.8, 0.75, -18),
      ]);
    },
    // Games: pixel eyes on a visor, a pixel grin and a headset with a mic.
    game: () => {
      const head = R(3.6, 8.2, 16.8, 12.8, 6.4);
      const cups = R(1.5, 11.4, 2.7, 5.4, 1.35) + R(19.8, 11.4, 2.7, 5.4, 1.35);
      const boom = Pl('M2.9 16.8c0 2.9 1.4 4.2 4.2 4.2', 1.3);
      const tip = C(7.6, 21.2, 1.3);
      return solid(head + cups + boom + tip, [
        flat('d', boom), body(tip, 'b'), body(cups, 'b'), body(head, 'a'),
        screen(5.8, 10.4, 12.4, 7.6, 3.2),
        group('eyes', flat('g', R(8.2, 12, 2.3, 2.3, 0.5) + R(13.5, 12, 2.3, 2.3, 0.5))),
        flat('g', R(9.4, 15.6, 1.3, 1.1, 0.3) + R(10.6, 16.2, 2.8, 1.1, 0.3) + R(13.3, 15.6, 1.3, 1.1, 0.3)),
        gloss(8.6, 9.6, 2.2, 0.8, -14),
      ]);
    },
    // World: an explorer's hat with a band, a grin and rosy cheeks.
    globe: () => {
      const head = R(3.8, 10.4, 16.4, 10.4, 5.4);
      const dome = P('M5.8 11.6C5.6 5.6 8.6 3.2 12 3.2s6.4 2.4 6.2 8.4z');
      const brim = E(12, 11.4, 9.8, 1.9, 0);
      return solid(head + dome + brim, [
        body(head, 'a'), part(dome, 'b', 0.5), part(brim, 'b', 0.4),
        flat('d', R(6, 8.6, 12, 1.9, 0.9)),
        gloss(9.2, 6.6, 1.5, 0.7, -30),
        eyes(9, 15, 15.2, 1.45),
        flat('k', grin(12, 17.6, 3.6, 2)),
        cheek(6.8, 17.2), cheek(17.2, 17.2),
      ]);
    },
    // Animals: a cat, with ears, whiskers, a nose and a little "w" of a mouth.
    paw: () => {
      const head = R(3.6, 9.2, 16.8, 11.4, 6);
      const ears = P('M4.4 13 4.8 3.2c.1-.6.8-.8 1.2-.3l5 6.4z') + P('M19.6 13 19.2 3.2c-.1-.6-.8-.8-1.2-.3l-5 6.4z');
      return solid(head + ears, [
        body(ears, 'a'),
        flat('b', P('M6 10.2 6.2 5.8l2.8 2.6z') + P('M18 10.2 17.8 5.8 15 8.4z')),
        body(head, 'a'),
        group('eyes', flat('k', E(8.9, 13.6, 1.25, 1.8, 0) + E(15.1, 13.6, 1.25, 1.8, 0)) +
          flat('w', C(8.5, 12.9, 0.45) + C(14.7, 12.9, 0.45))),
        flat('d', P('M10.9 15.9h2.2L12 17.2z')),
        flat('k', Pl('M12 17.2q-.8 1.3-2 .8M12 17.2q.8 1.3 2 .8', 0.7)),
        flat('c', Pl('M3 15.2 6.2 15.6M3 17.6 6.2 17M21 15.2l-3.2.4M21 17.6l-3.2-.6', 0.6)),
        cheek(6.6, 17.6), cheek(17.4, 17.6),
        gloss(8.4, 10.6, 2.2, 0.75, -14),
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
    '<filter id="aeClay" filterUnits="userSpaceOnUse" x="-6" y="-6" width="36" height="36" ' +
    'color-interpolation-filters="sRGB">' +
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
    '<feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="dark"/><feMergeNode in="glow"/>' +
    '<feMergeNode in="rim"/></feMerge></filter>' +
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
