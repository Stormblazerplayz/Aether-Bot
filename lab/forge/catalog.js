// Local fallback catalog — used only when the Forge3D CLI server is offline.
// Each recipe is real primitives + CSG (same kernel as engine.js), not a fake blob.

export const EXAMPLES = [
  { prompt: 'a treasure chest', hint: 'planked oak, arched lid, iron bands, lock and hasp' },
  { prompt: 'an open treasure chest', hint: 'lid up: velvet, coins, gems' },
  { prompt: 'a coffee mug', hint: 'hollow cup + handle' },
  { prompt: 'a tall vase', hint: 'hollow cylinder' },
  { prompt: 'a bowl', hint: 'hollowed sphere' },
  { prompt: 'a table', hint: 'top + legs' },
  { prompt: 'a chair', hint: 'seat, back, legs' },
  { prompt: 'a stool', hint: 'round seat' },
  { prompt: 'a lamp', hint: 'base + shade' },
  { prompt: 'a bookshelf', hint: 'case + shelves' },
  { prompt: 'a desk', hint: 'work table' },
  { prompt: 'a nightstand', hint: 'small cabinet' },
  { prompt: 'a bench', hint: 'wide seat' },
  { prompt: 'a compact sedan', hint: 'a detailed family car: body, glass, wheels, lights, interior (110+ parts)' },
  { prompt: 'a car', hint: 'body + wheels' },
  { prompt: 'a truck', hint: 'cab + bed + wheels' },
  { prompt: 'a house', hint: 'walls + roof' },
  { prompt: 'a sofa', hint: 'cushions + arms' },
  { prompt: 'a bed', hint: 'frame + mattress' },
  { prompt: 'a dresser', hint: 'drawers' },
  { prompt: 'a wardrobe', hint: 'tall cabinet' },
  { prompt: 'a crate', hint: 'slatted box' },
  { prompt: 'a clock', hint: 'mantel clock' },
  { prompt: 'a candle', hint: 'taper + holder' },
  { prompt: 'a pitcher', hint: 'jug + spout' },
  { prompt: 'a plate', hint: 'rim + well' },
  { prompt: 'a goblet', hint: 'stemware' },
  { prompt: 'a wine glass', hint: 'stemware' },
  { prompt: 'a basket', hint: 'slats + handle' },
  { prompt: 'a tray', hint: 'slab + lips' },
  { prompt: 'a bucket', hint: 'pail + bail' },
  { prompt: 'a pan', hint: 'skillet' },
  { prompt: 'a jar', hint: 'mason jar' },
  { prompt: 'a teapot', hint: 'spout + handle' },
  { prompt: 'a wine bottle', hint: 'tall neck' },
  { prompt: 'a salt shaker', hint: 'cap + holes' },
  { prompt: 'a carafe', hint: 'neck + foot' },
  { prompt: 'a pepper mill', hint: 'stacked rings' },
  { prompt: 'a flask', hint: 'flat body + cap' },
  { prompt: 'a cruet', hint: 'spout + stopper' },
  { prompt: 'a coaster', hint: 'slab + lips' },
  { prompt: 'a kettle', hint: 'whistle + handle' },
  { prompt: 'a rolling pin', hint: 'barrel + caps' },
  { prompt: 'a napkin', hint: 'folds + ring' },
  { prompt: 'a creamer', hint: 'small jug' },
  { prompt: 'a ladle', hint: 'cup + shaft' },
  { prompt: 'a butter dish', hint: 'lid + knob' },
  { prompt: 'a colander', hint: 'holes + handles' },
  { prompt: 'a spatula', hint: 'blade + shaft' },
  { prompt: 'a whisk', hint: 'wire boxes' },
  { prompt: 'a mortar', hint: 'bowl + pestle' },
  { prompt: 'a toaster', hint: 'slots + lever' },
  { prompt: 'a gravy boat', hint: 'spout + handle' },
  { prompt: 'a coffee maker', hint: 'tank + pot' },
  { prompt: 'a blender', hint: 'jar + blades' },
  { prompt: 'a wine rack', hint: 'cradles' },
  { prompt: 'a cafe', hint: 'mug + maker' },
  { prompt: 'a microwave', hint: 'window slab' },
  { prompt: 'a fork', hint: 'tine boxes' },
  { prompt: 'a spoon', hint: 'handle + scoop' },
  { prompt: 'a dinner knife', hint: 'blade + handle' },
  { prompt: 'chopsticks', hint: 'two sticks' },
  { prompt: 'a radio', hint: 'dial + grille' },
  { prompt: 'a speaker', hint: 'cabinet + cone' },
  { prompt: 'a toothbrush', hint: 'bristle boxes' },
  { prompt: 'a soap', hint: 'bar + dish' },
  { prompt: 'a towel', hint: 'folded leaves' },
  { prompt: 'a comb', hint: 'tooth boxes' },
  { prompt: 'a faucet', hint: 'spout + handle' },
  { prompt: 'a toothpaste', hint: 'tube + cap' },
  { prompt: 'a toilet paper', hint: 'roll + sheets' },
  { prompt: 'a vanity', hint: 'mirror + faucet' },
  { prompt: 'a toilet', hint: 'tank + bowl' },
  { prompt: 'a sink', hint: 'basin + deck' },
  { prompt: 'a bathtub', hint: 'tub + rim' },
  { prompt: 'a tissue box', hint: 'carton + sheets' },
  { prompt: 'a fridge', hint: 'case + doors' },
  { prompt: 'a stove', hint: 'cooktop + burners' },
  { prompt: 'a rug', hint: 'slab + fringe' },
  { prompt: 'a remote', hint: 'buttons' },
  { prompt: 'a shampoo', hint: 'bottle boxes' },
  { prompt: 'a laundry', hint: 'basket + towel' },
  { prompt: 'a washer', hint: 'door cylinder' },
  { prompt: 'a dryer', hint: 'lint door' },
  { prompt: 'a keyboard', hint: 'key boxes' },
  { prompt: 'a mouse', hint: 'buttons' },
  { prompt: 'a monitor', hint: 'screen + stand' },
  { prompt: 'a printer', hint: 'body + tray' },
  { prompt: 'an iron', hint: 'sole + handle' },
  { prompt: 'a fan', hint: 'blade boxes' },
  { prompt: 'a pen', hint: 'barrel + clip' },
  { prompt: 'a pencil', hint: 'ferrule + eraser' },
  { prompt: 'a webcam', hint: 'lens + clip' },
  { prompt: 'a bathroom scale', hint: 'deck + readout' },
  { prompt: 'a hanger', hint: 'hook + shoulders' },
  { prompt: 'headphones', hint: 'cups + band' },
  { prompt: 'a guitar', hint: 'body + neck' },
  { prompt: 'a trash can', hint: 'bin + lid' },
  { prompt: 'a broom', hint: 'bristle boxes' },
  { prompt: 'a notebook', hint: 'covers + pages' },
  { prompt: 'a utility', hint: 'broom + bin' },
  { prompt: 'a piano', hint: 'keys + fallboard' },
  { prompt: 'a microphone', hint: 'grille + stand' },
  { prompt: 'a backpack', hint: 'shell + straps' },
  { prompt: 'an umbrella', hint: 'canopy + ribs' },
  { prompt: 'a bicycle', hint: 'frame + wheels' },
  { prompt: 'a helmet', hint: 'shell + visor' },
  { prompt: 'a suitcase', hint: 'shell + handle' },
  { prompt: 'a camera', hint: 'body + lens' },
  { prompt: 'a drum', hint: 'shell + head' },
  { prompt: 'an amp', hint: 'cab + grille' },
  { prompt: 'a music stand', hint: 'desk + pole' },
  { prompt: 'a skateboard', hint: 'deck + trucks' },
  { prompt: 'a scooter', hint: 'deck + stem' },
  { prompt: 'a globe', hint: 'orb + meridians' },
  { prompt: 'a trophy', hint: 'cup + stem' },
  { prompt: 'a metronome', hint: 'body + pendulum' },
  { prompt: 'drumsticks', hint: 'stick boxes' },
  { prompt: 'a violin', hint: 'body + neck' },
  { prompt: 'a flashlight', hint: 'barrel + bezel' },
  { prompt: 'binoculars', hint: 'twin barrels + bridge' },
  { prompt: 'a telescope', hint: 'tube + finder' },
  { prompt: 'a harmonica', hint: 'comb + covers' },
  { prompt: 'a flute', hint: 'tube + keys' },
  { prompt: 'a stage', hint: 'mic + piano' },
  { prompt: 'a trumpet', hint: 'bell + valves' },
  { prompt: 'a cello', hint: 'body + spike' },
  { prompt: 'an observatory', hint: 'telescope + bench' },
  { prompt: 'a compass', hint: 'dial + needle' },
  { prompt: 'a clarinet', hint: 'tube + keys' },
  { prompt: 'a workshop', hint: 'crate + lamp' },
  { prompt: 'a saxophone', hint: 'body + bell' },
  { prompt: 'a typewriter', hint: 'body + platen' },
  { prompt: 'a darkroom', hint: 'camera + tray' },
  { prompt: 'a banjo', hint: 'pot + neck' },
  { prompt: 'an accordion', hint: 'bellows + keys' },
  { prompt: 'a tambourine', hint: 'shell + jingles' },
  { prompt: 'a harp', hint: 'pillar + strings' },
  { prompt: 'a conservatory', hint: 'plants + harp' },
  { prompt: 'a ukulele', hint: 'body + neck' },
  { prompt: 'a xylophone', hint: 'bars + frame' },
  { prompt: 'a locker', hint: 'case + doors' },
  { prompt: 'a locker room', hint: 'locker + bench' },
  { prompt: 'a mandolin', hint: 'bowl + neck' },
  { prompt: 'a library', hint: 'shelves + globe' },
  { prompt: 'a gong', hint: 'disk + stand' },
  { prompt: 'a studio', hint: 'mic + amp' },
  { prompt: 'an oboe', hint: 'tube + keys' },
  { prompt: 'a cymbal', hint: 'disk + stand' },
  { prompt: 'a bass guitar', hint: 'body + neck' },
  { prompt: 'a bassoon', hint: 'boot + tube' },
  { prompt: 'a conga', hint: 'shell + head' },
  { prompt: 'a bongo', hint: 'pair of shells' },
  { prompt: 'a tuba', hint: 'bell + valves' },
  { prompt: 'a thermos', hint: 'body + cap' },
  { prompt: 'a rec room', hint: 'sofa + tv' },
  { prompt: 'maracas', hint: 'pair of shakers' },
  { prompt: 'a cowbell', hint: 'bell + clamp' },
  { prompt: 'a french horn', hint: 'coil + bell' },
  { prompt: 'a recorder', hint: 'tube + holes' },
  { prompt: 'a lyre', hint: 'yoke + strings' },
  { prompt: 'a picnic', hint: 'basket + plate' },
  { prompt: 'a green room', hint: 'sofa + mirror' },
  { prompt: 'a pipe organ', hint: 'case + pipes' },
  { prompt: 'a djembe', hint: 'shell + head' },
  { prompt: 'a kazoo', hint: 'tube + hole' },
  { prompt: 'bagpipes', hint: 'bag + drones' },
  { prompt: 'a lunchbox', hint: 'case + latch' },
  { prompt: 'a practice room', hint: 'stand + piano' },
  { prompt: 'a watering can', hint: 'body + spout' },
  { prompt: 'a mailbox', hint: 'case + flag' },
  { prompt: 'a birdhouse', hint: 'nest + roof' },
  { prompt: 'a pantry', hint: 'jar + crate' },
  { prompt: 'a wheelbarrow', hint: 'tray + wheel' },
  { prompt: 'a birdbath', hint: 'basin + pedestal' },
  { prompt: 'a potting shed', hint: 'can + plant' },
  { prompt: 'a garden hose', hint: 'body + nozzle' },
  { prompt: 'a scarecrow', hint: 'post + shirt' },
  { prompt: 'a sunroom', hint: 'plant + birdbath' },
  { prompt: 'a lawnmower', hint: 'deck + handle' },
  { prompt: 'a bird feeder', hint: 'hopper + perch' },
  { prompt: 'a stepladder', hint: 'rails + steps' },
  { prompt: 'a greenhouse', hint: 'plants + can' },
  { prompt: 'a rake', hint: 'handle + tines' },
  { prompt: 'a compost bin', hint: 'bin + lid' },
  { prompt: 'a backyard', hint: 'mower + hose' },
  { prompt: 'a shovel', hint: 'handle + blade' },
  { prompt: 'a cooler', hint: 'case + lid' },
  { prompt: 'a tool shed', hint: 'crate + shovel' },
  { prompt: 'a firepit', hint: 'ring + logs' },
  { prompt: 'a hammock', hint: 'sling + posts' },
  { prompt: 'a campsite', hint: 'fire + cooler' },
  { prompt: 'a tent', hint: 'fly + poles' },
  { prompt: 'a sleeping bag', hint: 'roll + straps' },
  { prompt: 'an axe', hint: 'bit + handle' },
  { prompt: 'a canoe', hint: 'hull + thwarts' },
  { prompt: 'a fishing rod', hint: 'blank + reel' },
  { prompt: 'a hand saw', hint: 'blade + handle' },
  { prompt: 'a paddle', hint: 'blade + shaft' },
  { prompt: 'a camp stove', hint: 'burner + tank' },
  { prompt: 'a hammer', hint: 'head + handle' },
  { prompt: 'a dock', hint: 'canoe + paddle' },
  { prompt: 'a wrench', hint: 'jaw + handle' },
  { prompt: 'pliers', hint: 'jaws + grips' },
  { prompt: 'a screwdriver', hint: 'shank + handle' },
  { prompt: 'a life vest', hint: 'shell + straps' },
  { prompt: 'a picnic table', hint: 'top + benches' },
  { prompt: 'a clamp', hint: 'jaws + screw' },
  { prompt: 'a tape measure', hint: 'case + blade' },
  { prompt: 'a workbench', hint: 'top + vise' },
  { prompt: 'an anvil', hint: 'horn + face' },
  { prompt: 'a spirit level', hint: 'vial + body' },
  { prompt: 'a sawhorse', hint: 'beam + legs' },
  { prompt: 'a slide', hint: 'ramp + rails' },
  { prompt: 'a swing', hint: 'seat + frame' },
  { prompt: 'a sandbox', hint: 'bin + rim' },
  { prompt: 'a playground', hint: 'slide + swing' },
  { prompt: 'a seesaw', hint: 'plank + fulcrum' },
  { prompt: 'a trampoline', hint: 'mat + pads' },
  { prompt: 'a wagon', hint: 'bed + handle' },
  { prompt: 'a kite', hint: 'sail + spars' },
  { prompt: 'a basketball hoop', hint: 'rim + backboard' },
  { prompt: 'a jump rope', hint: 'handles + cord' },
  { prompt: 'a soccer goal', hint: 'posts + net' },
  { prompt: 'a baseball bat', hint: 'barrel + handle' },
  { prompt: 'a sports field', hint: 'hoop + goal' },
  { prompt: 'a tennis racket', hint: 'head + grip' },
  { prompt: 'a hockey stick', hint: 'blade + shaft' },
  { prompt: 'a frisbee', hint: 'disc + rim' },
  { prompt: 'a tennis court', hint: 'rackets + bench' },
  { prompt: 'a golf club', hint: 'head + shaft' },
  { prompt: 'a bowling pin', hint: 'neck + belly' },
  { prompt: 'a bowling ball', hint: 'core + holes' },
  { prompt: 'a bowling alley', hint: 'pin + ball' },
  { prompt: 'a pool cue', hint: 'shaft + tip' },
  { prompt: 'a dartboard', hint: 'face + rings' },
  { prompt: 'a dumbbell', hint: 'bells + bar' },
  { prompt: 'a billiards', hint: 'cue + dartboard' },
  { prompt: 'a gym', hint: 'dumbbell + bench' },
  { prompt: 'a kettlebell', hint: 'bell + handle' },
  { prompt: 'a yoga mat', hint: 'pad + strap' },
  { prompt: 'a barbell', hint: 'bar + plates' },
  { prompt: 'a treadmill', hint: 'deck + console' },
  { prompt: 'a foam roller', hint: 'roll + core' },
  { prompt: 'a medicine ball', hint: 'shell + grips' },
  { prompt: 'a weight bench', hint: 'pad + rack' },
  { prompt: 'a rowing machine', hint: 'rail + seat' },
  { prompt: 'a punch bag', hint: 'body + chain' },
  { prompt: 'a speed bag', hint: 'pouch + swivel' },
  { prompt: 'an exercise bike', hint: 'frame + pedals' },
  { prompt: 'a plyo box', hint: 'stack + grips' },
  { prompt: 'a pull-up bar', hint: 'bar + posts' },
  { prompt: 'a yoga block', hint: 'brick + edges' },
  { prompt: 'a resistance band', hint: 'strap + handles' },
  { prompt: 'a boxing gym', hint: 'bags + bench' },
  { prompt: 'a weight room', hint: 'barbell + bench' },
  { prompt: 'an ab roller', hint: 'wheel + grips' },
  { prompt: 'an elliptical', hint: 'ramp + pedals' },
  { prompt: 'a stability ball', hint: 'shell + ribs' },
  { prompt: 'a yoga studio', hint: 'mat + ball' },
  { prompt: 'a dip station', hint: 'rails + pads' },
  { prompt: 'a foam wedge', hint: 'ramp + ribs' },
  { prompt: 'a weight plate', hint: 'disc + hub' },
  { prompt: 'a slam ball', hint: 'shell + core' },
  { prompt: 'a battle rope', hint: 'coils + handles' },
  { prompt: 'a surfboard', hint: 'deck + fin' },
  { prompt: 'a beach ball', hint: 'shell + panels' },
  { prompt: 'a beach chair', hint: 'seat + back' },
  { prompt: 'a beach', hint: 'board + chair' },
  { prompt: 'a paddleboard', hint: 'deck + fin' },
  { prompt: 'a kickboard', hint: 'board + grips' },
  { prompt: 'a sandcastle', hint: 'keep + towers' },
  { prompt: 'a lifeguard chair', hint: 'perch + posts' },
  { prompt: 'a boogie board', hint: 'deck + slick' },
  { prompt: 'a snorkel', hint: 'tube + mouth' },
  { prompt: 'flippers', hint: 'blades + feet' },
  { prompt: 'a beach towel', hint: 'pad + stripes' },
  { prompt: 'an inner tube', hint: 'rings + valve' },
  { prompt: 'a swimming pool', hint: 'fins + tube' },
  { prompt: 'swim goggles', hint: 'lenses + strap' },
  { prompt: 'a sand pail', hint: 'pail + shovel' },
  { prompt: 'sunscreen', hint: 'bottle + cap' },
  { prompt: 'a scuba tank', hint: 'body + valve' },
  { prompt: 'a dive mask', hint: 'skirt + lens' },
  { prompt: 'a dive shop', hint: 'tank + mask' },
  { prompt: 'a swim cap', hint: 'dome + strap' },
  { prompt: 'a pool noodle', hint: 'foam + ridge' },
  { prompt: 'a regulator', hint: 'body + mouth' },
  { prompt: 'dive weights', hint: 'belt + pouches' },
  { prompt: 'a pull buoy', hint: 'foam + neck' },
  { prompt: 'a lane rope', hint: 'floats + line' },
  { prompt: 'a pool deck', hint: 'noodle + buoy' },
  { prompt: 'a wetsuit', hint: 'torso + zipper' },
  { prompt: 'a dive computer', hint: 'face + band' },
  { prompt: 'a rescue tube', hint: 'float + strap' },
  { prompt: 'swim paddles', hint: 'blades + grips' },
  { prompt: 'aqua dumbbells', hint: 'bells + bars' },
  { prompt: 'a nose clip', hint: 'pads + spring' },
  { prompt: 'a mesh bag', hint: 'net + handle' },
  { prompt: 'ear plugs', hint: 'tips + stems' },
  { prompt: 'a dive flag', hint: 'panel + mast' },
  { prompt: 'a swim meet', hint: 'paddles + bag' },
  { prompt: 'a starting block', hint: 'platform + posts' },
  { prompt: 'a pace clock', hint: 'face + digits' },
  { prompt: 'backstroke flags', hint: 'banners + line' },
  { prompt: 'a swim bench', hint: 'seat + back' },
  { prompt: 'a lane wedge', hint: 'ramp + ribs' },
  { prompt: 'a lap counter', hint: 'case + digits' },
  { prompt: 'a stopwatch', hint: 'face + buttons' },
  { prompt: 'a clipboard', hint: 'slate + clip' },
  { prompt: 'a timing table', hint: 'watch + clip' },
  { prompt: 'a megaphone', hint: 'bell + handle' },
  { prompt: 'a whistle', hint: 'body + pea' },
  { prompt: 'a heat sheet', hint: 'grid + header' },
  { prompt: 'an air horn', hint: 'can + nozzle' },
  { prompt: 'a lane number', hint: 'plate + digit' },
  { prompt: 'a starter pistol', hint: 'grip + barrel' },
  { prompt: 'a scoreboard', hint: 'panel + digit' },
  { prompt: 'a coach stand', hint: 'horn + board' },
  { prompt: 'a relay baton', hint: 'tube + cap' },
  { prompt: 'a medal podium', hint: 'step + plate' },
  { prompt: 'a touch pad', hint: 'plate + sensor' },
  { prompt: 'a false start rope', hint: 'line + post' },
  { prompt: 'an officials chair', hint: 'seat + desk' },
  { prompt: 'a lane timer', hint: 'case + digit' },
  { prompt: 'a dive slate', hint: 'plate + pencil' },
  { prompt: 'a team banner', hint: 'cloth + pole' },
  { prompt: 'an awards table', hint: 'podium + trophy' },
  { prompt: 'a gold medal', hint: 'disc + ribbon' },
  { prompt: 'a bcd', hint: 'bladder + inflator' },
  { prompt: 'a gear locker', hint: 'bcd + tank' },
  { prompt: 'a dive light', hint: 'head + grip' },
  { prompt: 'a water bottle', hint: 'body + cap' },
  { prompt: 'an octo', hint: 'mouth + hose' },
  { prompt: 'a silver medal', hint: 'disc + ribbon' },
  { prompt: 'a bronze medal', hint: 'disc + ribbon' },
  { prompt: 'a dive compass', hint: 'face + strap' },
  { prompt: 'a nav kit', hint: 'compass + slate' },
  { prompt: 'wet notes', hint: 'plate + ring' },
  { prompt: 'a fin bag', hint: 'sack + strap' },
  { prompt: 'a certificate', hint: 'plate + seal' },
  { prompt: 'an smb', hint: 'tube + flag' },
  { prompt: 'a plaque', hint: 'plate + stand' },
  { prompt: 'a kit bag', hint: 'fin bag + mesh bag' },
  { prompt: 'a dive reel', hint: 'spool + crank' },
  { prompt: 'an award ribbon', hint: 'bow + tail' },
  { prompt: 'a wreath', hint: 'hoop + leaf' },
  { prompt: 'an spg', hint: 'face + hose' },
  { prompt: 'a cafeteria', hint: 'tray + plate' },
  { prompt: 'a place setting', hint: 'plate + silverware' },
  { prompt: 'a music room', hint: 'speakers + radio' },
  { prompt: 'a bar', hint: 'stools + bottles' },
  { prompt: 'a bakery', hint: 'pin + bowl' },
  { prompt: 'a breakfast', hint: 'toaster + mug' },
  { prompt: 'a plant', hint: 'pot + leaves' },
  { prompt: 'an L-bracket', hint: 'two plates' },
  { prompt: 'a mug on a table', hint: 'compose' },
  { prompt: 'two tall boxes', hint: 'count + size' },
  { prompt: 'four stools around a table', hint: 'around' },
];

const R = Math.PI / 2;

export const RECIPES = {
  box: [{ kind: 'box', w: 1, h: 1, d: 1, name: 'box' }],
  cube: [{ kind: 'box', w: 1, h: 1, d: 1, name: 'cube' }],
  ball: [{ kind: 'sphere', r: 0.5, name: 'ball' }],
  sphere: [{ kind: 'sphere', r: 0.5, name: 'sphere' }],
  cone: [{ kind: 'cone', r: 0.5, h: 1, name: 'cone' }],
  ring: [{ kind: 'torus', R: 0.5, r: 0.14, name: 'ring' }],
  torus: [{ kind: 'torus', R: 0.5, r: 0.14, name: 'torus' }],

  mug: [
    { kind: 'cylinder', r: 0.5, h: 1, name: 'body' },
    { kind: 'cylinder', r: 0.38, h: 1, pos: [0, 0.18, 0], name: 'cutter', subtract: 'body' },
    { kind: 'torus', R: 0.22, r: 0.05, pos: [0.58, 0.08, 0], rot: [R, 0, 0], name: 'handle', union: 'body' },
  ],
  cup: 'mug',
  vase: [
    { kind: 'cylinder', r: 0.45, h: 1.3, name: 'body' },
    { kind: 'cylinder', r: 0.33, h: 1.3, pos: [0, 0.22, 0], name: 'cutter', subtract: 'body' },
  ],
  bottle: 'vase',
  bowl: [
    { kind: 'sphere', r: 0.7, name: 'body' },
    { kind: 'sphere', r: 0.56, pos: [0, 0.32, 0], name: 'cutter', subtract: 'body' },
  ],

  table: [
    { kind: 'box', w: 1.6, h: 0.12, d: 1, pos: [0, 0.7, 0], name: 'top' },
    { kind: 'box', w: 0.12, h: 0.7, d: 0.12, pos: [0.66, 0.35, 0.38], name: 'leg' },
    { kind: 'box', w: 0.12, h: 0.7, d: 0.12, pos: [-0.66, 0.35, 0.38], name: 'leg' },
    { kind: 'box', w: 0.12, h: 0.7, d: 0.12, pos: [0.66, 0.35, -0.38], name: 'leg' },
    { kind: 'box', w: 0.12, h: 0.7, d: 0.12, pos: [-0.66, 0.35, -0.38], name: 'leg' },
    { kind: 'box', w: 1.2, h: 0.08, d: 0.08, pos: [0, 0.58, 0.38], name: 'apron' },
    { kind: 'box', w: 1.2, h: 0.08, d: 0.08, pos: [0, 0.58, -0.38], name: 'apron' },
  ],
  desk: [
    { kind: 'box', w: 1.8, h: 0.08, d: 0.9, pos: [0, 0.74, 0], name: 'top' },
    { kind: 'box', w: 0.1, h: 0.74, d: 0.1, pos: [0.8, 0.37, 0.36], name: 'leg' },
    { kind: 'box', w: 0.1, h: 0.74, d: 0.1, pos: [-0.8, 0.37, 0.36], name: 'leg' },
    { kind: 'box', w: 0.1, h: 0.74, d: 0.1, pos: [0.8, 0.37, -0.36], name: 'leg' },
    { kind: 'box', w: 0.1, h: 0.74, d: 0.1, pos: [-0.8, 0.37, -0.36], name: 'leg' },
    { kind: 'box', w: 0.42, h: 0.28, d: 0.7, pos: [0.55, 0.52, 0], name: 'drawer' },
    { kind: 'box', w: 0.7, h: 0.04, d: 0.32, pos: [0, 0.62, 0.28], name: 'tray' },
  ],
  nightstand: [
    { kind: 'box', w: 0.7, h: 0.06, d: 0.5, pos: [0, 0.58, 0], name: 'top' },
    { kind: 'box', w: 0.66, h: 0.5, d: 0.46, pos: [0, 0.31, 0], name: 'case' },
    { kind: 'box', w: 0.58, h: 0.16, d: 0.42, pos: [0, 0.38, 0.02], name: 'drawer' },
    { kind: 'box', w: 0.08, h: 0.06, d: 0.08, pos: [-0.26, 0.03, -0.18], name: 'foot' },
    { kind: 'box', w: 0.08, h: 0.06, d: 0.08, pos: [0.26, 0.03, -0.18], name: 'foot' },
    { kind: 'box', w: 0.08, h: 0.06, d: 0.08, pos: [-0.26, 0.03, 0.18], name: 'foot' },
    { kind: 'box', w: 0.08, h: 0.06, d: 0.08, pos: [0.26, 0.03, 0.18], name: 'foot' },
  ],
  stool: [
    { kind: 'cylinder', r: 0.42, h: 0.08, pos: [0, 0.62, 0], name: 'seat' },
    { kind: 'box', w: 0.07, h: 0.62, d: 0.07, pos: [0.26, 0.31, 0.22], name: 'leg' },
    { kind: 'box', w: 0.07, h: 0.62, d: 0.07, pos: [-0.26, 0.31, 0.22], name: 'leg' },
    { kind: 'box', w: 0.07, h: 0.62, d: 0.07, pos: [0.26, 0.31, -0.22], name: 'leg' },
    { kind: 'box', w: 0.07, h: 0.62, d: 0.07, pos: [-0.26, 0.31, -0.22], name: 'leg' },
    { kind: 'box', w: 0.48, h: 0.04, d: 0.04, pos: [0, 0.22, 0.22], name: 'stretcher' },
    { kind: 'box', w: 0.48, h: 0.04, d: 0.04, pos: [0, 0.22, -0.22], name: 'stretcher' },
  ],
  chair: [
    { kind: 'box', w: 0.72, h: 0.08, d: 0.7, pos: [0, 0.5, 0], name: 'seat' },
    { kind: 'box', w: 0.72, h: 0.72, d: 0.08, pos: [0, 0.9, -0.31], name: 'back' },
    { kind: 'box', w: 0.07, h: 0.5, d: 0.07, pos: [0.3, 0.25, 0.28], name: 'leg' },
    { kind: 'box', w: 0.07, h: 0.5, d: 0.07, pos: [-0.3, 0.25, 0.28], name: 'leg' },
    { kind: 'box', w: 0.07, h: 0.5, d: 0.07, pos: [0.3, 0.25, -0.28], name: 'leg' },
    { kind: 'box', w: 0.07, h: 0.5, d: 0.07, pos: [-0.3, 0.25, -0.28], name: 'leg' },
    { kind: 'box', w: 0.08, h: 0.12, d: 0.5, pos: [0.38, 0.64, 0], name: 'arm' },
    { kind: 'box', w: 0.08, h: 0.12, d: 0.5, pos: [-0.38, 0.64, 0], name: 'arm' },
  ],
  bench: [
    { kind: 'box', w: 1.8, h: 0.08, d: 0.5, pos: [0, 0.42, 0], name: 'seat' },
    { kind: 'box', w: 1.8, h: 0.32, d: 0.07, pos: [0, 0.62, -0.2], name: 'back' },
    { kind: 'box', w: 0.08, h: 0.42, d: 0.42, pos: [0.78, 0.21, 0], name: 'leg' },
    { kind: 'box', w: 0.08, h: 0.42, d: 0.42, pos: [-0.78, 0.21, 0], name: 'leg' },
  ],
  bookshelf: [
    { kind: 'box', w: 1.2, h: 1.6, d: 0.08, pos: [0, 0.8, -0.16], name: 'back' },
    { kind: 'box', w: 0.08, h: 1.6, d: 0.36, pos: [0.56, 0.8, 0], name: 'side' },
    { kind: 'box', w: 0.08, h: 1.6, d: 0.36, pos: [-0.56, 0.8, 0], name: 'side' },
    { kind: 'box', w: 1.12, h: 0.06, d: 0.34, pos: [0, 0.06, 0], name: 'shelf' },
    { kind: 'box', w: 1.12, h: 0.06, d: 0.34, pos: [0, 0.54, 0], name: 'shelf' },
    { kind: 'box', w: 1.12, h: 0.06, d: 0.34, pos: [0, 1.02, 0], name: 'shelf' },
    { kind: 'box', w: 1.12, h: 0.06, d: 0.34, pos: [0, 1.5, 0], name: 'shelf' },
    { kind: 'box', w: 0.12, h: 0.28, d: 0.08, pos: [-0.3, 0.72, 0.1], name: 'book' },
    { kind: 'box', w: 0.1, h: 0.32, d: 0.08, pos: [-0.14, 0.74, 0.1], name: 'book' },
    { kind: 'box', w: 0.14, h: 0.26, d: 0.08, pos: [0.02, 0.71, 0.1], name: 'book' },
  ],
  lamp: [
    { kind: 'cylinder', r: 0.22, h: 0.08, pos: [0, 0.04, 0], name: 'base' },
    { kind: 'cylinder', r: 0.16, h: 0.06, pos: [0, 0.1, 0], name: 'step' },
    { kind: 'cylinder', r: 0.035, h: 0.7, pos: [0, 0.46, 0], name: 'pole' },
    { kind: 'cone', r: 0.28, h: 0.32, pos: [0, 0.92, 0], rot: [Math.PI, 0, 0], name: 'shade' },
    { kind: 'sphere', r: 0.06, pos: [0, 1.1, 0], name: 'finial' },
  ],
  sedan: [{ kind: 'builder', builder: 'sedan', name: 'sedan' }],
  car: [
    { kind: 'box', w: 1.8, h: 0.28, d: 0.72, pos: [0, 0.28, 0], name: 'body' },
    { kind: 'box', w: 0.85, h: 0.28, d: 0.68, pos: [-0.1, 0.54, 0], name: 'cabin' },
    { kind: 'cylinder', r: 0.16, h: 0.12, pos: [0.52, 0.16, 0.38], rot: [R, 0, 0], name: 'wheel' },
    { kind: 'cylinder', r: 0.16, h: 0.12, pos: [0.52, 0.16, -0.38], rot: [R, 0, 0], name: 'wheel' },
    { kind: 'cylinder', r: 0.16, h: 0.12, pos: [-0.52, 0.16, 0.38], rot: [R, 0, 0], name: 'wheel' },
    { kind: 'cylinder', r: 0.16, h: 0.12, pos: [-0.52, 0.16, -0.38], rot: [R, 0, 0], name: 'wheel' },
    { kind: 'box', w: 0.06, h: 0.08, d: 0.5, pos: [0.9, 0.28, 0], name: 'grill' },
    { kind: 'box', w: 0.08, h: 0.06, d: 0.12, pos: [0.88, 0.34, 0.26], name: 'light' },
    { kind: 'box', w: 0.08, h: 0.06, d: 0.12, pos: [0.88, 0.34, -0.26], name: 'light' },
  ],
  truck: [
    { kind: 'box', w: 0.70, h: 0.40, d: 0.76, pos: [0.50, 0.44, 0], name: 'cab' },
    { kind: 'box', w: 0.62, h: 0.06, d: 0.70, pos: [0.44, 0.68, 0], name: 'roof' },
    { kind: 'box', w: 0.38, h: 0.10, d: 0.70, pos: [0.94, 0.56, 0], name: 'hood' },
    { kind: 'box', w: 0.92, h: 0.08, d: 0.72, pos: [-0.44, 0.36, 0], name: 'bed' },
    { kind: 'box', w: 0.92, h: 0.24, d: 0.05, pos: [-0.44, 0.52, 0.36], name: 'bedL' },
    { kind: 'box', w: 0.92, h: 0.24, d: 0.05, pos: [-0.44, 0.52, -0.36], name: 'bedR' },
    { kind: 'box', w: 0.05, h: 0.22, d: 0.68, pos: [-0.90, 0.50, 0], name: 'tailgate' },
    { kind: 'cylinder', r: 0.15, h: 0.08, pos: [0.64, 0.15, 0.42], rot: [R, 0, 0], name: 'wheel0' },
    { kind: 'cylinder', r: 0.15, h: 0.08, pos: [-0.54, 0.15, 0.42], rot: [R, 0, 0], name: 'wheel1' },
    { kind: 'cylinder', r: 0.15, h: 0.08, pos: [0.64, 0.15, -0.42], rot: [R, 0, 0], name: 'wheel2' },
    { kind: 'cylinder', r: 0.15, h: 0.08, pos: [-0.54, 0.15, -0.42], rot: [R, 0, 0], name: 'wheel3' },
  ],
  house: [
    { kind: 'box', w: 1.6, h: 1.0, d: 1.2, pos: [0, 0.5, 0], name: 'walls' },
    { kind: 'cone', r: 1.15, h: 0.7, pos: [0, 1.3, 0], name: 'roof' },
    { kind: 'box', w: 0.28, h: 0.5, d: 0.06, pos: [0, 0.25, 0.63], name: 'door' },
    { kind: 'box', w: 0.28, h: 0.22, d: 0.04, pos: [-0.45, 0.62, 0.62], name: 'window' },
    { kind: 'box', w: 0.28, h: 0.22, d: 0.04, pos: [0.45, 0.62, 0.62], name: 'window' },
    { kind: 'box', w: 0.18, h: 0.36, d: 0.18, pos: [0.45, 1.35, -0.2], name: 'chimney' },
  ],
  bracket: [
    { kind: 'box', w: 1.2, h: 0.2, d: 0.8, pos: [0, 0.1, 0], name: 'base' },
    { kind: 'box', w: 0.2, h: 1.0, d: 0.8, pos: [-0.5, 0.7, 0], name: 'upright' },
  ],
  sofa: [
    { kind: 'box', w: 1.8, h: 0.28, d: 0.72, pos: [0, 0.36, 0], name: 'seat' },
    { kind: 'box', w: 1.8, h: 0.46, d: 0.16, pos: [0, 0.7, -0.28], name: 'back' },
    { kind: 'box', w: 0.16, h: 0.36, d: 0.72, pos: [0.82, 0.54, 0], name: 'arm' },
    { kind: 'box', w: 0.16, h: 0.36, d: 0.72, pos: [-0.82, 0.54, 0], name: 'arm' },
    { kind: 'box', w: 0.12, h: 0.22, d: 0.12, pos: [0.74, 0.11, 0.26], name: 'leg' },
    { kind: 'box', w: 0.12, h: 0.22, d: 0.12, pos: [-0.74, 0.11, 0.26], name: 'leg' },
    { kind: 'box', w: 0.12, h: 0.22, d: 0.12, pos: [0.74, 0.11, -0.26], name: 'leg' },
    { kind: 'box', w: 0.12, h: 0.22, d: 0.12, pos: [-0.74, 0.11, -0.26], name: 'leg' },
    { kind: 'box', w: 0.82, h: 0.1, d: 0.58, pos: [0.36, 0.52, 0.02], name: 'cushion' },
    { kind: 'box', w: 0.82, h: 0.1, d: 0.58, pos: [-0.36, 0.52, 0.02], name: 'cushion' },
  ],
  bed: [
    { kind: 'box', w: 1.7, h: 0.12, d: 2.1, pos: [0, 0.28, 0], name: 'frame' },
    { kind: 'box', w: 1.58, h: 0.16, d: 1.9, pos: [0, 0.4, 0.04], name: 'mattress' },
    { kind: 'box', w: 1.7, h: 0.7, d: 0.12, pos: [0, 0.65, -1.0], name: 'headboard' },
    { kind: 'box', w: 0.48, h: 0.12, d: 0.32, pos: [0.36, 0.54, -0.72], name: 'pillow' },
    { kind: 'box', w: 0.48, h: 0.12, d: 0.32, pos: [-0.36, 0.54, -0.72], name: 'pillow' },
    { kind: 'box', w: 0.1, h: 0.22, d: 0.1, pos: [0.76, 0.11, 0.96], name: 'leg' },
    { kind: 'box', w: 0.1, h: 0.22, d: 0.1, pos: [-0.76, 0.11, 0.96], name: 'leg' },
    { kind: 'box', w: 0.1, h: 0.22, d: 0.1, pos: [0.76, 0.11, -0.96], name: 'leg' },
    { kind: 'box', w: 0.1, h: 0.22, d: 0.1, pos: [-0.76, 0.11, -0.96], name: 'leg' },
  ],
  dresser: [
    { kind: 'box', w: 1.2, h: 0.9, d: 0.48, pos: [0, 0.51, 0], name: 'case' },
    { kind: 'box', w: 1.08, h: 0.22, d: 0.08, pos: [0, 0.78, 0.22], name: 'drawer' },
    { kind: 'box', w: 1.08, h: 0.22, d: 0.08, pos: [0, 0.52, 0.22], name: 'drawer' },
    { kind: 'box', w: 1.08, h: 0.22, d: 0.08, pos: [0, 0.26, 0.22], name: 'drawer' },
    { kind: 'box', w: 1.24, h: 0.05, d: 0.5, pos: [0, 0.98, 0], name: 'top' },
    { kind: 'box', w: 0.1, h: 0.08, d: 0.1, pos: [0.52, 0.04, 0.16], name: 'foot' },
    { kind: 'box', w: 0.1, h: 0.08, d: 0.1, pos: [-0.52, 0.04, 0.16], name: 'foot' },
    { kind: 'box', w: 0.1, h: 0.08, d: 0.1, pos: [0.52, 0.04, -0.16], name: 'foot' },
    { kind: 'box', w: 0.1, h: 0.08, d: 0.1, pos: [-0.52, 0.04, -0.16], name: 'foot' },
  ],
  clock: [
    { kind: 'box', w: 0.36, h: 0.48, d: 0.16, pos: [0, 0.32, 0], name: 'case' },
    { kind: 'box', w: 0.40, h: 0.08, d: 0.18, pos: [0, 0.58, 0], name: 'hood' },
    { kind: 'box', w: 0.44, h: 0.06, d: 0.20, pos: [0, 0.05, 0], name: 'base' },
    { kind: 'cylinder', r: 0.14, h: 0.03, pos: [0, 0.34, 0.09], name: 'face' },
    { kind: 'box', w: 0.08, h: 0.015, d: 0.015, pos: [0.03, 0.34, 0.12], name: 'hand' },
    { kind: 'box', w: 0.02, h: 0.10, d: 0.015, pos: [0, 0.38, 0.12], name: 'hand' },
    { kind: 'sphere', r: 0.02, pos: [0, 0.34, 0.12], name: 'hub' },
    { kind: 'box', w: 0.04, h: 0.08, d: 0.04, pos: [0, 0.66, 0], name: 'finial' },
  ],
  crate: [
    { kind: 'box', w: 0.7, h: 0.5, d: 0.5, pos: [0, 0.25, 0], name: 'case' },
    { kind: 'box', w: 0.68, h: 0.04, d: 0.06, pos: [0, 0.48, 0.22], name: 'slat' },
    { kind: 'box', w: 0.68, h: 0.04, d: 0.06, pos: [0, 0.36, 0.22], name: 'slat' },
    { kind: 'box', w: 0.68, h: 0.04, d: 0.06, pos: [0, 0.24, 0.22], name: 'slat' },
    { kind: 'box', w: 0.08, h: 0.5, d: 0.08, pos: [0.31, 0.25, 0.21], name: 'post' },
    { kind: 'box', w: 0.08, h: 0.5, d: 0.08, pos: [-0.31, 0.25, 0.21], name: 'post' },
  ],
  plant: [
    { kind: 'cylinder', r: 0.18, h: 0.22, pos: [0, 0.11, 0], name: 'pot' },
    { kind: 'sphere', r: 0.16, pos: [0, 0.28, 0], name: 'soil' },
    { kind: 'sphere', r: 0.2, pos: [0.08, 0.48, 0.04], name: 'leaf' },
    { kind: 'sphere', r: 0.18, pos: [-0.1, 0.5, -0.04], name: 'leaf' },
    { kind: 'sphere', r: 0.14, pos: [0.02, 0.62, 0.02], name: 'leaf' },
    { kind: 'cylinder', r: 0.02, h: 0.28, pos: [0, 0.36, 0], name: 'stem' },
  ],
  candle: [
    { kind: 'cylinder', r: 0.22, h: 0.04, pos: [0, 0.02, 0], name: 'saucer' },
    { kind: 'cylinder', r: 0.08, h: 0.08, pos: [0, 0.08, 0], name: 'cup' },
    { kind: 'cylinder', r: 0.035, h: 0.42, pos: [0, 0.33, 0], name: 'stick' },
    { kind: 'box', w: 0.02, h: 0.10, d: 0.02, pos: [0.04, 0.36, 0], name: 'drip0' },
    { kind: 'box', w: 0.008, h: 0.06, d: 0.008, pos: [0, 0.57, 0], name: 'wick' },
    { kind: 'cone', r: 0.03, h: 0.08, pos: [0, 0.64, 0], name: 'flame' },
  ],
  pitcher: [
    { kind: 'cylinder', r: 0.22, h: 0.40, pos: [0, 0.24, 0], name: 'body' },
    { kind: 'cylinder', r: 0.12, h: 0.14, pos: [0, 0.50, 0], name: 'neck' },
    { kind: 'box', w: 0.10, h: 0.08, d: 0.12, pos: [0.16, 0.52, 0], name: 'spout' },
    { kind: 'box', w: 0.03, h: 0.34, d: 0.04, pos: [-0.28, 0.28, 0], name: 'handle' },
  ],
  plate: [
    { kind: 'cylinder', r: 0.36, h: 0.03, pos: [0, 0.03, 0], name: 'well' },
    { kind: 'cylinder', r: 0.16, h: 0.04, pos: [0, 0.02, 0], name: 'foot' },
    { kind: 'box', w: 0.16, h: 0.02, d: 0.03, pos: [0, 0.06, 0.38], name: 'lipN' },
    { kind: 'box', w: 0.16, h: 0.02, d: 0.03, pos: [0, 0.06, -0.38], name: 'lipS' },
  ],
  basket: [
    { kind: 'box', w: 0.52, h: 0.03, d: 0.40, pos: [0, 0.03, 0], name: 'floor' },
    { kind: 'box', w: 0.54, h: 0.26, d: 0.04, pos: [0, 0.17, 0.18], name: 'slatN' },
    { kind: 'box', w: 0.54, h: 0.26, d: 0.04, pos: [0, 0.17, -0.18], name: 'slatS' },
    { kind: 'box', w: 0.36, h: 0.03, d: 0.03, pos: [0, 0.48, 0], name: 'handle' },
  ],
  tray: [
    { kind: 'box', w: 0.84, h: 0.03, d: 0.52, pos: [0, 0.03, 0], name: 'slab' },
    { kind: 'box', w: 0.84, h: 0.04, d: 0.03, pos: [0, 0.06, 0.24], name: 'lipN' },
    { kind: 'box', w: 0.84, h: 0.04, d: 0.03, pos: [0, 0.06, -0.24], name: 'lipS' },
    { kind: 'box', w: 0.04, h: 0.03, d: 0.22, pos: [-0.46, 0.07, 0], name: 'handleL' },
    { kind: 'box', w: 0.04, h: 0.03, d: 0.22, pos: [0.46, 0.07, 0], name: 'handleR' },
  ],
  bucket: [
    { kind: 'cylinder', r: 0.20, h: 0.32, pos: [0, 0.20, 0], name: 'body' },
    { kind: 'cylinder', r: 0.22, h: 0.03, pos: [0, 0.36, 0], name: 'rim' },
    { kind: 'box', w: 0.44, h: 0.03, d: 0.03, pos: [0, 0.52, 0], name: 'handleT' },
    { kind: 'box', w: 0.03, h: 0.16, d: 0.03, pos: [-0.22, 0.44, 0], name: 'handleL' },
    { kind: 'box', w: 0.03, h: 0.16, d: 0.03, pos: [0.22, 0.44, 0], name: 'handleR' },
  ],
  pan: [
    { kind: 'cylinder', r: 0.32, h: 0.04, pos: [0, 0.03, 0], name: 'well' },
    { kind: 'cylinder', r: 0.34, h: 0.05, pos: [0, 0.06, 0], name: 'rim' },
    { kind: 'box', w: 0.28, h: 0.03, d: 0.05, pos: [0.42, 0.07, 0], name: 'handle' },
  ],
  jar: [
    { kind: 'cylinder', r: 0.16, h: 0.30, pos: [0, 0.20, 0], name: 'body' },
    { kind: 'cylinder', r: 0.13, h: 0.04, pos: [0, 0.44, 0], name: 'lid' },
    { kind: 'box', w: 0.18, h: 0.12, d: 0.02, pos: [0, 0.20, 0.16], name: 'label' },
  ],
  teapot: [
    { kind: 'cylinder', r: 0.22, h: 0.22, pos: [0, 0.18, 0], name: 'body' },
    { kind: 'box', w: 0.14, h: 0.06, d: 0.06, pos: [0.22, 0.22, 0], name: 'spout' },
    { kind: 'box', w: 0.03, h: 0.16, d: 0.04, pos: [-0.28, 0.19, 0], name: 'handle' },
    { kind: 'cylinder', r: 0.14, h: 0.04, pos: [0, 0.34, 0], name: 'lid' },
  ],
  winebottle: [
    { kind: 'cylinder', r: 0.10, h: 0.36, pos: [0, 0.24, 0], name: 'body' },
    { kind: 'cylinder', r: 0.035, h: 0.18, pos: [0, 0.55, 0], name: 'neck' },
    { kind: 'box', w: 0.14, h: 0.16, d: 0.02, pos: [0, 0.24, 0.10], name: 'label' },
  ],
  shaker: [
    { kind: 'cylinder', r: 0.08, h: 0.16, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'cylinder', r: 0.075, h: 0.04, pos: [0, 0.23, 0], name: 'cap' },
    { kind: 'box', w: 0.10, h: 0.08, d: 0.015, pos: [0, 0.12, 0.08], name: 'label' },
  ],
  carafe: [
    { kind: 'cylinder', r: 0.16, h: 0.28, pos: [0, 0.20, 0], name: 'body' },
    { kind: 'cylinder', r: 0.05, h: 0.14, pos: [0, 0.45, 0], name: 'neck' },
    { kind: 'cylinder', r: 0.12, h: 0.04, pos: [0, 0.03, 0], name: 'foot' },
  ],
  mill: [
    { kind: 'cylinder', r: 0.07, h: 0.22, pos: [0, 0.16, 0], name: 'body' },
    { kind: 'cylinder', r: 0.075, h: 0.02, pos: [0, 0.08, 0], name: 'ring0' },
    { kind: 'box', w: 0.12, h: 0.02, d: 0.02, pos: [0.08, 0.34, 0], name: 'crank' },
  ],
  flask: [
    { kind: 'box', w: 0.16, h: 0.22, d: 0.06, pos: [0, 0.14, 0], name: 'body' },
    { kind: 'cylinder', r: 0.03, h: 0.035, pos: [0, 0.335, 0], name: 'cap' },
    { kind: 'box', w: 0.02, h: 0.03, d: 0.02, pos: [0.03, 0.32, 0], name: 'hinge0' },
  ],
  cruet: [
    { kind: 'cylinder', r: 0.07, h: 0.16, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'box', w: 0.06, h: 0.025, d: 0.025, pos: [0.05, 0.28, 0], name: 'spout' },
    { kind: 'cylinder', r: 0.02, h: 0.04, pos: [0, 0.33, 0], name: 'stopper' },
  ],
  coaster: [
    { kind: 'box', w: 0.18, h: 0.012, d: 0.18, pos: [0, 0.01, 0], name: 'slab' },
    { kind: 'box', w: 0.18, h: 0.018, d: 0.018, pos: [0, 0.02, 0.081], name: 'lipN' },
    { kind: 'box', w: 0.06, h: 0.01, d: 0.06, pos: [0, 0.018, 0], name: 'medallion' },
  ],
  kettle: [
    { kind: 'cylinder', r: 0.16, h: 0.16, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'cylinder', r: 0.03, h: 0.04, pos: [0, 0.275, 0], name: 'whistle' },
    { kind: 'box', w: 0.03, h: 0.16, d: 0.04, pos: [-0.27, 0.17, 0], name: 'handleC' },
  ],
  rollingpin: [
    { kind: 'cylinder', r: 0.05, h: 0.36, pos: [0, 0.08, 0], name: 'barrel' },
    { kind: 'cylinder', r: 0.02, h: 0.10, pos: [-0.24, 0.08, 0], name: 'handleL' },
    { kind: 'cylinder', r: 0.025, h: 0.02, pos: [0.30, 0.08, 0], name: 'capR' },
  ],
  napkin: [
    { kind: 'box', w: 0.16, h: 0.01, d: 0.16, pos: [0, 0.02, 0], name: 'leaf0' },
    { kind: 'box', w: 0.08, h: 0.02, d: 0.015, pos: [0, 0.05, 0.04], name: 'ring0' },
  ],
  creamer: [
    { kind: 'cylinder', r: 0.07, h: 0.12, pos: [0, 0.10, 0], name: 'body' },
    { kind: 'box', w: 0.06, h: 0.03, d: 0.03, pos: [0.08, 0.16, 0], name: 'spout' },
    { kind: 'box', w: 0.015, h: 0.08, d: 0.02, pos: [-0.11, 0.115, 0], name: 'handleC' },
  ],
  ladle: [
    { kind: 'sphere', r: 0.07, pos: [0, 0.08, 0], name: 'cup' },
    { kind: 'box', w: 0.025, h: 0.025, d: 0.28, pos: [0, 0.14, 0.24], name: 'shaft' },
  ],
  butterdish: [
    { kind: 'box', w: 0.22, h: 0.03, d: 0.12, pos: [0, 0.02, 0], name: 'base' },
    { kind: 'box', w: 0.20, h: 0.04, d: 0.10, pos: [0, 0.08, 0], name: 'lid' },
    { kind: 'box', w: 0.04, h: 0.03, d: 0.04, pos: [0, 0.12, 0], name: 'knob' },
  ],
  colander: [
    { kind: 'cylinder', r: 0.14, h: 0.10, pos: [0, 0.09, 0], name: 'bowl' },
    { kind: 'box', w: 0.10, h: 0.02, d: 0.03, pos: [-0.18, 0.15, 0], name: 'handleL' },
  ],
  spatula: [
    { kind: 'box', w: 0.12, h: 0.01, d: 0.16, pos: [0, 0.02, 0.10], name: 'blade' },
    { kind: 'box', w: 0.025, h: 0.02, d: 0.22, pos: [0, 0.03, -0.14], name: 'shaft' },
  ],
  whisk: [
    { kind: 'cylinder', r: 0.018, h: 0.12, pos: [0, 0.22, 0], name: 'grip' },
    { kind: 'box', w: 0.008, h: 0.14, d: 0.008, pos: [0.03, 0.08, 0], name: 'wire0' },
  ],
  mortar: [
    { kind: 'cylinder', r: 0.10, h: 0.10, pos: [0, 0.08, 0], name: 'bowl' },
    { kind: 'cylinder', r: 0.025, h: 0.14, pos: [0.12, 0.12, 0], name: 'pestle' },
  ],
  toaster: [
    { kind: 'box', w: 0.22, h: 0.14, d: 0.12, pos: [0, 0.10, 0], name: 'body' },
    { kind: 'box', w: 0.16, h: 0.02, d: 0.03, pos: [0, 0.18, 0.025], name: 'slot0' },
    { kind: 'box', w: 0.02, h: 0.06, d: 0.02, pos: [0.12, 0.12, 0], name: 'lever' },
  ],
  gravyboat: [
    { kind: 'cylinder', r: 0.10, h: 0.08, pos: [0, 0.08, 0], name: 'body' },
    { kind: 'box', w: 0.10, h: 0.03, d: 0.04, pos: [0.12, 0.12, 0], name: 'spout' },
    { kind: 'box', w: 0.02, h: 0.08, d: 0.025, pos: [-0.16, 0.10, 0], name: 'handleC' },
  ],
  coffeemaker: [
    { kind: 'box', w: 0.10, h: 0.22, d: 0.14, pos: [-0.06, 0.16, 0], name: 'body' },
    { kind: 'cylinder', r: 0.06, h: 0.12, pos: [0.07, 0.12, 0], name: 'pot' },
    { kind: 'box', w: 0.06, h: 0.02, d: 0.02, pos: [0.02, 0.28, 0], name: 'spout' },
  ],
  blender: [
    { kind: 'box', w: 0.16, h: 0.08, d: 0.16, pos: [0, 0.05, 0], name: 'base' },
    { kind: 'cylinder', r: 0.07, h: 0.16, pos: [0, 0.18, 0], name: 'jar' },
    { kind: 'box', w: 0.08, h: 0.01, d: 0.015, pos: [0, 0.11, 0], name: 'blade0' },
  ],
  winerack: [
    { kind: 'box', w: 0.04, h: 0.28, d: 0.18, pos: [-0.16, 0.16, 0], name: 'sideL' },
    { kind: 'box', w: 0.10, h: 0.03, d: 0.03, pos: [-0.06, 0.14, 0.06], name: 'cradle0' },
  ],
  microwave: [
    { kind: 'box', w: 0.36, h: 0.22, d: 0.24, pos: [0, 0.14, 0], name: 'body' },
    { kind: 'box', w: 0.20, h: 0.12, d: 0.02, pos: [-0.04, 0.15, 0.13], name: 'window' },
  ],
  fork: [
    { kind: 'box', w: 0.03, h: 0.015, d: 0.14, pos: [0, 0.02, -0.10], name: 'handle' },
    { kind: 'box', w: 0.01, h: 0.008, d: 0.10, pos: [-0.022, 0.02, 0.08], name: 'tine0' },
  ],
  spoon: [
    { kind: 'box', w: 0.03, h: 0.015, d: 0.14, pos: [0, 0.02, -0.10], name: 'handle' },
    { kind: 'box', w: 0.06, h: 0.012, d: 0.08, pos: [0, 0.018, 0.06], name: 'scoop' },
  ],
  knife: [
    { kind: 'box', w: 0.03, h: 0.018, d: 0.12, pos: [0, 0.02, -0.10], name: 'handle' },
    { kind: 'box', w: 0.022, h: 0.008, d: 0.16, pos: [0, 0.02, 0.08], name: 'blade' },
  ],
  chopsticks: [
    { kind: 'box', w: 0.012, h: 0.012, d: 0.22, pos: [-0.02, 0.02, 0], name: 'stick0' },
    { kind: 'box', w: 0.012, h: 0.012, d: 0.22, pos: [0.02, 0.02, 0.01], name: 'stick1' },
  ],
  radio: [
    { kind: 'box', w: 0.28, h: 0.14, d: 0.12, pos: [0, 0.10, 0], name: 'case' },
    { kind: 'box', w: 0.12, h: 0.08, d: 0.02, pos: [-0.06, 0.10, 0.07], name: 'grille' },
    { kind: 'box', w: 0.04, h: 0.04, d: 0.02, pos: [0.08, 0.12, 0.07], name: 'dial0' },
  ],
  speaker: [
    { kind: 'box', w: 0.22, h: 0.32, d: 0.16, pos: [0, 0.18, 0], name: 'cab' },
    { kind: 'cylinder', r: 0.08, h: 0.04, pos: [0, 0.20, 0.09], name: 'cone' },
  ],
  toothbrush: [
    { kind: 'box', w: 0.025, h: 0.018, d: 0.16, pos: [0, 0.02, -0.06], name: 'handle' },
    { kind: 'box', w: 0.006, h: 0.02, d: 0.006, pos: [-0.008, 0.036, 0.07], name: 'bristle0' },
  ],
  soap: [
    { kind: 'box', w: 0.10, h: 0.03, d: 0.06, pos: [0, 0.04, 0], name: 'bar' },
    { kind: 'box', w: 0.14, h: 0.015, d: 0.09, pos: [0, 0.015, 0], name: 'dish' },
  ],
  towel: [
    { kind: 'box', w: 0.28, h: 0.02, d: 0.02, pos: [0, 0.16, 0], name: 'bar' },
    { kind: 'box', w: 0.22, h: 0.12, d: 0.015, pos: [0, 0.09, 0.02], name: 'leaf0' },
  ],
  comb: [
    { kind: 'box', w: 0.16, h: 0.012, d: 0.018, pos: [0, 0.04, 0], name: 'spine' },
    { kind: 'box', w: 0.006, h: 0.028, d: 0.004, pos: [-0.05, 0.022, 0], name: 'tooth0' },
  ],
  faucet: [
    { kind: 'box', w: 0.10, h: 0.02, d: 0.10, pos: [0, 0.02, 0], name: 'base' },
    { kind: 'box', w: 0.018, h: 0.018, d: 0.10, pos: [0, 0.13, 0.04], name: 'spout' },
  ],
  toothpaste: [
    { kind: 'box', w: 0.04, h: 0.12, d: 0.022, pos: [0, 0.10, 0], name: 'tube' },
    { kind: 'box', w: 0.022, h: 0.028, d: 0.022, pos: [0, 0.21, 0], name: 'cap' },
  ],
  toiletpaper: [
    { kind: 'cylinder', r: 0.055, h: 0.10, pos: [0, 0.16, 0], name: 'roll' },
    { kind: 'box', w: 0.08, h: 0.10, d: 0.004, pos: [0, 0.08, 0.055], name: 'sheet0' },
  ],
  toilet: [
    { kind: 'box', w: 0.36, h: 0.22, d: 0.42, pos: [0, 0.20, 0.04], name: 'bowl' },
    { kind: 'box', w: 0.34, h: 0.28, d: 0.16, pos: [0, 0.50, -0.22], name: 'tank' },
  ],
  sink: [
    { kind: 'box', w: 0.50, h: 0.04, d: 0.36, pos: [0, 0.48, 0], name: 'deck' },
    { kind: 'box', w: 0.36, h: 0.10, d: 0.26, pos: [0, 0.42, 0], name: 'basin' },
  ],
  bathtub: [
    { kind: 'box', w: 1.20, h: 0.28, d: 0.50, pos: [0, 0.22, 0], name: 'tub' },
    { kind: 'box', w: 1.20, h: 0.04, d: 0.06, pos: [0, 0.38, 0.22], name: 'rimN' },
  ],
  tissuebox: [
    { kind: 'box', w: 0.22, h: 0.10, d: 0.12, pos: [0, 0.07, 0], name: 'carton' },
    { kind: 'box', w: 0.08, h: 0.04, d: 0.01, pos: [0, 0.15, 0], name: 'tissue0' },
  ],
  fridge: [
    { kind: 'box', w: 0.55, h: 1.20, d: 0.50, pos: [0, 0.64, 0], name: 'case' },
    { kind: 'box', w: 0.52, h: 0.72, d: 0.06, pos: [0, 0.44, 0.27], name: 'door' },
  ],
  stove: [
    { kind: 'box', w: 0.60, h: 0.55, d: 0.50, pos: [0, 0.32, 0], name: 'body' },
    { kind: 'box', w: 0.60, h: 0.04, d: 0.50, pos: [0, 0.61, 0], name: 'cooktop' },
  ],
  rug: [
    { kind: 'box', w: 1.20, h: 0.02, d: 0.80, pos: [0, 0.02, 0], name: 'slab' },
    { kind: 'box', w: 0.04, h: 0.006, d: 0.08, pos: [-0.40, 0.01, 0.44], name: 'fringeN0' },
  ],
  remote: [
    { kind: 'box', w: 0.05, h: 0.02, d: 0.16, pos: [0, 0.02, 0], name: 'body' },
    { kind: 'box', w: 0.012, h: 0.006, d: 0.012, pos: [-0.012, 0.032, 0.04], name: 'btn0' },
  ],
  shampoo: [
    { kind: 'box', w: 0.06, h: 0.16, d: 0.04, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'box', w: 0.028, h: 0.03, d: 0.028, pos: [0, 0.26, 0], name: 'cap' },
  ],
  washer: [
    { kind: 'box', w: 0.55, h: 0.70, d: 0.50, pos: [0, 0.39, 0], name: 'case' },
    { kind: 'cylinder', r: 0.16, h: 0.04, pos: [0, 0.42, 0.26], name: 'door' },
  ],
  dryer: [
    { kind: 'box', w: 0.55, h: 0.70, d: 0.50, pos: [0, 0.39, 0], name: 'case' },
    { kind: 'box', w: 0.20, h: 0.05, d: 0.04, pos: [0, 0.16, 0.26], name: 'lint' },
  ],
  keyboard: [
    { kind: 'box', w: 0.36, h: 0.02, d: 0.12, pos: [0, 0.02, 0], name: 'slab' },
    { kind: 'box', w: 0.018, h: 0.01, d: 0.018, pos: [-0.12, 0.03, 0.02], name: 'key0' },
  ],
  mouse: [
    { kind: 'box', w: 0.06, h: 0.03, d: 0.10, pos: [0, 0.025, 0], name: 'body' },
    { kind: 'box', w: 0.026, h: 0.01, d: 0.04, pos: [-0.014, 0.042, 0.02], name: 'btnL' },
  ],
  monitor: [
    { kind: 'box', w: 0.48, h: 0.28, d: 0.02, pos: [0, 0.36, 0], name: 'screen' },
    { kind: 'box', w: 0.22, h: 0.02, d: 0.14, pos: [0, 0.02, 0], name: 'base' },
  ],
  printer: [
    { kind: 'box', w: 0.40, h: 0.16, d: 0.30, pos: [0, 0.14, 0], name: 'body' },
    { kind: 'box', w: 0.34, h: 0.02, d: 0.16, pos: [0, 0.08, 0.18], name: 'inTray' },
  ],
  iron: [
    { kind: 'box', w: 0.12, h: 0.02, d: 0.22, pos: [0, 0.03, 0], name: 'sole' },
    { kind: 'box', w: 0.03, h: 0.06, d: 0.12, pos: [0, 0.14, -0.02], name: 'handle' },
  ],
  fan: [
    { kind: 'box', w: 0.16, h: 0.03, d: 0.16, pos: [0, 0.03, 0], name: 'base' },
    { kind: 'box', w: 0.12, h: 0.01, d: 0.04, pos: [0.08, 0.26, 0.04], name: 'blade0' },
  ],
  pen: [
    { kind: 'cylinder', r: 0.008, h: 0.14, pos: [0, 0.10, 0], name: 'barrel' },
    { kind: 'box', w: 0.006, h: 0.05, d: 0.004, pos: [0.012, 0.15, 0], name: 'clip' },
  ],
  pencil: [
    { kind: 'cylinder', r: 0.007, h: 0.14, pos: [0, 0.10, 0], name: 'barrel' },
    { kind: 'box', w: 0.016, h: 0.016, d: 0.016, pos: [0, 0.18, 0], name: 'ferrule' },
  ],
  webcam: [
    { kind: 'box', w: 0.08, h: 0.04, d: 0.05, pos: [0, 0.08, 0], name: 'body' },
    { kind: 'cylinder', r: 0.014, h: 0.016, pos: [0, 0.08, 0.03], name: 'lens' },
  ],
  bathroomscale: [
    { kind: 'box', w: 0.30, h: 0.03, d: 0.22, pos: [0, 0.03, 0], name: 'deck' },
    { kind: 'box', w: 0.10, h: 0.012, d: 0.04, pos: [0, 0.05, 0.06], name: 'readout' },
  ],
  hanger: [
    { kind: 'box', w: 0.02, h: 0.06, d: 0.01, pos: [0, 0.22, 0], name: 'hook' },
    { kind: 'box', w: 0.16, h: 0.014, d: 0.014, pos: [-0.10, 0.14, 0], name: 'shoulderL' },
  ],
  headphones: [
    { kind: 'box', w: 0.06, h: 0.08, d: 0.04, pos: [-0.10, 0.12, 0], name: 'cupL' },
    { kind: 'box', w: 0.22, h: 0.02, d: 0.02, pos: [0, 0.20, 0], name: 'band' },
  ],
  guitar: [
    { kind: 'box', w: 0.28, h: 0.06, d: 0.36, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'box', w: 0.06, h: 0.03, d: 0.32, pos: [0, 0.14, -0.30], name: 'neck' },
  ],
  trashcan: [
    { kind: 'box', w: 0.28, h: 0.36, d: 0.24, pos: [0, 0.22, 0], name: 'bin' },
    { kind: 'box', w: 0.30, h: 0.03, d: 0.26, pos: [0, 0.42, 0], name: 'lid' },
  ],
  broom: [
    { kind: 'cylinder', r: 0.012, h: 0.70, pos: [0, 0.50, 0], name: 'shaft' },
    { kind: 'box', w: 0.03, h: 0.10, d: 0.03, pos: [0, 0.06, 0], name: 'bristle0' },
  ],
  notebook: [
    { kind: 'box', w: 0.16, h: 0.012, d: 0.22, pos: [0, 0.03, 0], name: 'coverF' },
    { kind: 'box', w: 0.14, h: 0.02, d: 0.20, pos: [0, 0.04, 0], name: 'pages' },
  ],
  piano: [
    { kind: 'box', w: 1.20, h: 0.70, d: 0.40, pos: [0, 0.55, 0], name: 'case' },
    { kind: 'box', w: 1.10, h: 0.04, d: 0.16, pos: [0, 0.72, 0.14], name: 'fallboard' },
  ],
  microphone: [
    { kind: 'cylinder', r: 0.022, h: 0.06, pos: [0, 0.28, 0], name: 'grille' },
    { kind: 'cylinder', r: 0.012, h: 0.14, pos: [0, 0.08, 0], name: 'stand' },
  ],
  backpack: [
    { kind: 'box', w: 0.28, h: 0.40, d: 0.16, pos: [0, 0.26, 0], name: 'shell' },
    { kind: 'box', w: 0.04, h: 0.36, d: 0.02, pos: [-0.10, 0.28, -0.10], name: 'strapL' },
  ],
  umbrella: [
    { kind: 'box', w: 0.50, h: 0.03, d: 0.50, pos: [0, 0.74, 0], name: 'canopy' },
    { kind: 'box', w: 0.22, h: 0.01, d: 0.02, pos: [0.12, 0.72, 0], name: 'rib0' },
  ],
  bicycle: [
    { kind: 'cylinder', r: 0.16, h: 0.03, pos: [0.28, 0.16, 0], name: 'wheelF' },
    { kind: 'box', w: 0.40, h: 0.02, d: 0.02, pos: [0, 0.36, 0], name: 'top' },
  ],
  helmet: [
    { kind: 'box', w: 0.20, h: 0.12, d: 0.24, pos: [0, 0.12, 0], name: 'shell' },
    { kind: 'box', w: 0.16, h: 0.04, d: 0.06, pos: [0, 0.10, 0.12], name: 'visor' },
  ],
  suitcase: [
    { kind: 'box', w: 0.36, h: 0.50, d: 0.16, pos: [0, 0.29, 0], name: 'shell' },
    { kind: 'box', w: 0.12, h: 0.03, d: 0.04, pos: [0, 0.56, 0], name: 'handle' },
  ],
  camera: [
    { kind: 'box', w: 0.14, h: 0.08, d: 0.06, pos: [0, 0.08, 0], name: 'body' },
    { kind: 'cylinder', r: 0.03, h: 0.05, pos: [0, 0.08, 0.05], name: 'lens' },
  ],
  drum: [
    { kind: 'cylinder', r: 0.16, h: 0.14, pos: [0, 0.16, 0], name: 'shell' },
    { kind: 'box', w: 0.32, h: 0.02, d: 0.32, pos: [0, 0.24, 0], name: 'head' },
  ],
  amp: [
    { kind: 'box', w: 0.40, h: 0.36, d: 0.22, pos: [0, 0.22, 0], name: 'cab' },
    { kind: 'box', w: 0.32, h: 0.22, d: 0.02, pos: [0, 0.20, 0.12], name: 'grille' },
  ],
  musicstand: [
    { kind: 'cylinder', r: 0.014, h: 0.70, pos: [0, 0.40, 0], name: 'pole' },
    { kind: 'box', w: 0.36, h: 0.02, d: 0.24, pos: [0, 0.76, 0.04], name: 'desk' },
  ],
  skateboard: [
    { kind: 'box', w: 0.72, h: 0.02, d: 0.20, pos: [0, 0.10, 0], name: 'deck' },
    { kind: 'box', w: 0.08, h: 0.04, d: 0.16, pos: [0.22, 0.06, 0], name: 'truckF' },
  ],
  scooter: [
    { kind: 'box', w: 0.48, h: 0.03, d: 0.14, pos: [-0.04, 0.10, 0], name: 'deck' },
    { kind: 'cylinder', r: 0.016, h: 0.56, pos: [0.20, 0.40, 0], name: 'stem' },
  ],
  globe: [
    { kind: 'sphere', r: 0.16, pos: [0, 0.36, 0], name: 'orb' },
    { kind: 'box', w: 0.01, h: 0.32, d: 0.32, pos: [0, 0.36, 0], name: 'mer0' },
  ],
  trophy: [
    { kind: 'cylinder', r: 0.10, h: 0.12, pos: [0, 0.42, 0], name: 'cup' },
    { kind: 'cylinder', r: 0.03, h: 0.16, pos: [0, 0.26, 0], name: 'stem' },
  ],
  metronome: [
    { kind: 'box', w: 0.14, h: 0.28, d: 0.10, pos: [0, 0.22, 0], name: 'body' },
    { kind: 'box', w: 0.02, h: 0.22, d: 0.02, pos: [0.02, 0.26, 0.07], name: 'pendulum' },
  ],
  drumsticks: [
    { kind: 'box', w: 0.018, h: 0.018, d: 0.36, pos: [-0.03, 0.03, 0], name: 'stick0' },
    { kind: 'box', w: 0.022, h: 0.022, d: 0.03, pos: [-0.03, 0.03, 0.18], name: 'tip0' },
  ],
  violin: [
    { kind: 'box', w: 0.16, h: 0.04, d: 0.28, pos: [0, 0.08, 0], name: 'body' },
    { kind: 'box', w: 0.03, h: 0.025, d: 0.22, pos: [0, 0.09, -0.22], name: 'neck' },
  ],
  flashlight: [
    { kind: 'cylinder', r: 0.03, h: 0.16, pos: [0, 0.12, 0], name: 'barrel' },
    { kind: 'cylinder', r: 0.04, h: 0.04, pos: [0.10, 0.12, 0], name: 'bezel' },
  ],
  binoculars: [
    { kind: 'cylinder', r: 0.035, h: 0.16, pos: [-0.05, 0.08, 0], rot: [R, 0, 0], name: 'barrelL' },
    { kind: 'cylinder', r: 0.035, h: 0.16, pos: [0.05, 0.08, 0], rot: [R, 0, 0], name: 'barrelR' },
    { kind: 'box', w: 0.08, h: 0.03, d: 0.04, pos: [0, 0.09, 0], name: 'bridge' },
  ],
  telescope: [
    { kind: 'cylinder', r: 0.05, h: 0.36, pos: [0, 0.42, 0], rot: [0, 0, R], name: 'tube' },
    { kind: 'cylinder', r: 0.015, h: 0.12, pos: [0.04, 0.50, 0], rot: [0, 0, R], name: 'finder' },
  ],
  harmonica: [
    { kind: 'box', w: 0.16, h: 0.03, d: 0.05, pos: [0, 0.04, 0], name: 'body' },
    { kind: 'box', w: 0.14, h: 0.016, d: 0.03, pos: [0, 0.04, 0], name: 'comb' },
  ],
  flute: [
    { kind: 'cylinder', r: 0.012, h: 0.42, pos: [0, 0.06, 0], rot: [0, 0, R], name: 'tube' },
    { kind: 'box', w: 0.016, h: 0.008, d: 0.016, pos: [0, 0.075, 0], name: 'key1' },
  ],
  trumpet: [
    { kind: 'cylinder', r: 0.012, h: 0.22, pos: [0, 0.08, 0], rot: [0, 0, R], name: 'lead' },
    { kind: 'cone', r: 0.05, h: 0.08, pos: [0.16, 0.08, 0], name: 'bell' },
  ],
  cello: [
    { kind: 'box', w: 0.22, h: 0.06, d: 0.40, pos: [0, 0.28, 0], name: 'body' },
    { kind: 'box', w: 0.016, h: 0.16, d: 0.016, pos: [0, 0.08, 0.18], name: 'spike' },
  ],
  compass: [
    { kind: 'cylinder', r: 0.06, h: 0.03, pos: [0, 0.04, 0], name: 'body' },
    { kind: 'box', w: 0.10, h: 0.008, d: 0.10, pos: [0, 0.06, 0], name: 'dial' },
  ],
  clarinet: [
    { kind: 'cylinder', r: 0.014, h: 0.36, pos: [0, 0.06, 0], rot: [0, 0, R], name: 'tube' },
    { kind: 'cone', r: 0.03, h: 0.06, pos: [0.20, 0.06, 0], name: 'bell' },
  ],
  saxophone: [
    { kind: 'cylinder', r: 0.025, h: 0.22, pos: [0, 0.16, 0], name: 'body' },
    { kind: 'cone', r: 0.06, h: 0.10, pos: [0, 0.04, 0], name: 'bell' },
  ],
  typewriter: [
    { kind: 'box', w: 0.28, h: 0.08, d: 0.18, pos: [0, 0.10, 0], name: 'body' },
    { kind: 'box', w: 0.26, h: 0.04, d: 0.04, pos: [0, 0.16, -0.04], name: 'platen' },
  ],
  banjo: [
    { kind: 'cylinder', r: 0.10, h: 0.05, pos: [0, 0.12, 0], name: 'pot' },
    { kind: 'box', w: 0.03, h: 0.025, d: 0.28, pos: [0, 0.14, -0.22], name: 'neck' },
  ],
  accordion: [
    { kind: 'box', w: 0.06, h: 0.16, d: 0.12, pos: [-0.10, 0.12, 0], name: 'bass' },
    { kind: 'box', w: 0.04, h: 0.14, d: 0.10, pos: [0.01, 0.12, 0], name: 'bellow1' },
  ],
  tambourine: [
    { kind: 'cylinder', r: 0.08, h: 0.03, pos: [0, 0.06, 0], name: 'shell' },
    { kind: 'box', w: 0.02, h: 0.02, d: 0.008, pos: [0.08, 0.06, 0], name: 'jing0' },
  ],
  harp: [
    { kind: 'box', w: 0.03, h: 0.50, d: 0.03, pos: [0.12, 0.28, 0], name: 'pillar' },
    { kind: 'box', w: 0.006, h: 0.32, d: 0.006, pos: [0, 0.36, 0], name: 'str1' },
  ],
  ukulele: [
    { kind: 'box', w: 0.14, h: 0.04, d: 0.20, pos: [0, 0.10, 0], name: 'body' },
    { kind: 'box', w: 0.025, h: 0.022, d: 0.18, pos: [0, 0.11, -0.18], name: 'neck' },
  ],
  xylophone: [
    { kind: 'box', w: 0.14, h: 0.012, d: 0.03, pos: [0, 0.11, -0.10], name: 'bar0' },
    { kind: 'box', w: 0.02, h: 0.04, d: 0.28, pos: [-0.08, 0.08, 0], name: 'railL' },
  ],
  locker: [
    { kind: 'box', w: 0.36, h: 0.90, d: 0.28, pos: [0, 0.48, 0], name: 'case' },
    { kind: 'box', w: 0.16, h: 0.40, d: 0.02, pos: [-0.09, 0.70, 0.15], name: 'door0' },
  ],
  mandolin: [
    { kind: 'box', w: 0.16, h: 0.05, d: 0.18, pos: [0, 0.10, 0], name: 'bowl' },
    { kind: 'box', w: 0.022, h: 0.02, d: 0.20, pos: [0, 0.12, -0.18], name: 'neck' },
  ],
  gong: [
    { kind: 'cylinder', r: 0.12, h: 0.02, pos: [0, 0.36, 0], name: 'disk' },
    { kind: 'box', w: 0.02, h: 0.48, d: 0.02, pos: [-0.14, 0.26, 0], name: 'postL' },
  ],
  oboe: [
    { kind: 'cylinder', r: 0.012, h: 0.38, pos: [0, 0.06, 0], rot: [0, 0, R], name: 'tube' },
    { kind: 'box', w: 0.012, h: 0.008, d: 0.012, pos: [-0.02, 0.074, 0], name: 'key1' },
  ],
  cymbal: [
    { kind: 'cylinder', r: 0.10, h: 0.012, pos: [0, 0.42, 0], name: 'disk' },
    { kind: 'cylinder', r: 0.012, h: 0.36, pos: [0, 0.22, 0], name: 'pole' },
  ],
  bassguitar: [
    { kind: 'box', w: 0.26, h: 0.05, d: 0.32, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'box', w: 0.05, h: 0.028, d: 0.38, pos: [0, 0.14, -0.32], name: 'neck' },
  ],
  bassoon: [
    { kind: 'box', w: 0.07, h: 0.08, d: 0.09, pos: [0, 0.06, 0], name: 'boot' },
    { kind: 'cylinder', r: 0.016, h: 0.48, pos: [0, 0.36, 0.02], name: 'tube' },
  ],
  conga: [
    { kind: 'cylinder', r: 0.10, h: 0.28, pos: [0, 0.20, 0], name: 'shell' },
    { kind: 'cylinder', r: 0.11, h: 0.02, pos: [0, 0.35, 0], name: 'head' },
  ],
  bongo: [
    { kind: 'cylinder', r: 0.08, h: 0.16, pos: [-0.09, 0.14, 0], name: 'low' },
    { kind: 'cylinder', r: 0.06, h: 0.14, pos: [0.08, 0.13, 0], name: 'high' },
  ],
  tuba: [
    { kind: 'cone', r: 0.11, h: 0.16, pos: [0, 0.34, 0], name: 'bell' },
    { kind: 'box', w: 0.03, h: 0.05, d: 0.03, pos: [0.08, 0.16, 0.03], name: 'val0' },
  ],
  thermos: [
    { kind: 'cylinder', r: 0.055, h: 0.22, pos: [0, 0.16, 0], name: 'body' },
    { kind: 'cylinder', r: 0.048, h: 0.04, pos: [0, 0.29, 0], name: 'cap' },
  ],
  maracas: [
    { kind: 'sphere', r: 0.04, pos: [-0.08, 0.16, 0], name: 'headL' },
    { kind: 'cylinder', r: 0.01, h: 0.12, pos: [-0.08, 0.06, 0], name: 'stickL' },
  ],
  cowbell: [
    { kind: 'box', w: 0.08, h: 0.12, d: 0.06, pos: [0, 0.22, 0], name: 'bell' },
    { kind: 'box', w: 0.04, h: 0.03, d: 0.03, pos: [0, 0.30, 0], name: 'clamp' },
  ],
  frenchhorn: [
    { kind: 'cone', r: 0.10, h: 0.12, pos: [0.10, 0.22, 0], name: 'bell' },
    { kind: 'box', w: 0.14, h: 0.03, d: 0.14, pos: [0, 0.12, 0], name: 'coil0' },
  ],
  recorder: [
    { kind: 'cylinder', r: 0.014, h: 0.36, pos: [0, 0.06, 0], rot: [0, 0, R], name: 'tube' },
    { kind: 'box', w: 0.01, h: 0.008, d: 0.01, pos: [-0.08, 0.074, 0], name: 'hole0' },
  ],
  lyre: [
    { kind: 'box', w: 0.22, h: 0.02, d: 0.03, pos: [0, 0.28, 0], name: 'yoke' },
    { kind: 'box', w: 0.006, h: 0.18, d: 0.006, pos: [-0.06, 0.18, 0], name: 's0' },
  ],
  organ: [
    { kind: 'box', w: 0.36, h: 0.22, d: 0.16, pos: [0, 0.16, 0], name: 'case' },
    { kind: 'box', w: 0.03, h: 0.28, d: 0.03, pos: [-0.12, 0.42, 0], name: 'pipe0' },
  ],
  djembe: [
    { kind: 'cone', r: 0.09, h: 0.22, pos: [0, 0.18, 0], name: 'shell' },
    { kind: 'cylinder', r: 0.10, h: 0.02, pos: [0, 0.30, 0], name: 'head' },
  ],
  kazoo: [
    { kind: 'cylinder', r: 0.014, h: 0.14, pos: [0, 0.05, 0], rot: [0, 0, R], name: 'tube' },
    { kind: 'box', w: 0.02, h: 0.012, d: 0.02, pos: [0, 0.064, 0], name: 'hole' },
  ],
  bagpipes: [
    { kind: 'box', w: 0.16, h: 0.10, d: 0.12, pos: [0, 0.12, 0], name: 'bag' },
    { kind: 'cylinder', r: 0.012, h: 0.22, pos: [-0.04, 0.28, 0], name: 'drone0' },
  ],
  lunchbox: [
    { kind: 'box', w: 0.18, h: 0.08, d: 0.12, pos: [0, 0.08, 0], name: 'case' },
    { kind: 'box', w: 0.03, h: 0.02, d: 0.016, pos: [0, 0.11, 0.06], name: 'latch' },
  ],
  wateringcan: [
    { kind: 'cylinder', r: 0.07, h: 0.14, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'box', w: 0.12, h: 0.02, d: 0.02, pos: [0.12, 0.16, 0], name: 'spout' },
  ],
  mailbox: [
    { kind: 'box', w: 0.16, h: 0.10, d: 0.10, pos: [0, 0.28, 0], name: 'case' },
    { kind: 'box', w: 0.04, h: 0.08, d: 0.012, pos: [-0.10, 0.34, 0], name: 'flag' },
  ],
  birdhouse: [
    { kind: 'box', w: 0.12, h: 0.14, d: 0.12, pos: [0, 0.16, 0], name: 'case' },
    { kind: 'box', w: 0.16, h: 0.03, d: 0.16, pos: [0, 0.25, 0], name: 'roof' },
  ],
  wheelbarrow: [
    { kind: 'box', w: 0.22, h: 0.06, d: 0.14, pos: [0, 0.16, 0], name: 'tray' },
    { kind: 'cylinder', r: 0.05, h: 0.03, pos: [0.12, 0.06, 0], rot: [0, 0, R], name: 'wheel' },
  ],
  birdbath: [
    { kind: 'cylinder', r: 0.12, h: 0.03, pos: [0, 0.28, 0], name: 'basin' },
    { kind: 'cylinder', r: 0.04, h: 0.18, pos: [0, 0.16, 0], name: 'pedestal' },
  ],
  gardenhose: [
    { kind: 'box', w: 0.16, h: 0.04, d: 0.16, pos: [0, 0.08, 0], name: 'body' },
    { kind: 'box', w: 0.08, h: 0.02, d: 0.02, pos: [0.12, 0.10, 0], name: 'nozzle' },
  ],
  scarecrow: [
    { kind: 'box', w: 0.04, h: 0.36, d: 0.04, pos: [0, 0.20, 0], name: 'post' },
    { kind: 'box', w: 0.16, h: 0.14, d: 0.08, pos: [0, 0.28, 0], name: 'shirt' },
  ],
  lawnmower: [
    { kind: 'box', w: 0.22, h: 0.05, d: 0.16, pos: [0, 0.10, 0], name: 'deck' },
    { kind: 'box', w: 0.02, h: 0.16, d: 0.02, pos: [-0.06, 0.24, -0.10], name: 'handleL' },
  ],
  birdfeeder: [
    { kind: 'box', w: 0.08, h: 0.12, d: 0.08, pos: [0, 0.22, 0], name: 'hopper' },
    { kind: 'box', w: 0.14, h: 0.016, d: 0.016, pos: [0, 0.16, 0.05], name: 'perch' },
  ],
  stepladder: [
    { kind: 'box', w: 0.03, h: 0.36, d: 0.03, pos: [-0.08, 0.22, 0], name: 'railL' },
    { kind: 'box', w: 0.16, h: 0.02, d: 0.06, pos: [0, 0.10, 0], name: 'step0' },
  ],
  rake: [
    { kind: 'box', w: 0.02, h: 0.02, d: 0.32, pos: [0, 0.16, -0.06], name: 'handle' },
    { kind: 'box', w: 0.012, h: 0.06, d: 0.012, pos: [-0.06, 0.08, 0.12], name: 'tine0' },
  ],
  compostbin: [
    { kind: 'box', w: 0.16, h: 0.16, d: 0.14, pos: [0, 0.12, 0], name: 'bin' },
    { kind: 'box', w: 0.18, h: 0.03, d: 0.16, pos: [0, 0.22, 0], name: 'lid' },
  ],
  shovel: [
    { kind: 'box', w: 0.02, h: 0.02, d: 0.28, pos: [0, 0.18, -0.08], name: 'handle' },
    { kind: 'box', w: 0.12, h: 0.02, d: 0.10, pos: [0, 0.10, 0.16], name: 'blade' },
  ],
  cooler: [
    { kind: 'box', w: 0.22, h: 0.12, d: 0.14, pos: [0, 0.10, 0], name: 'case' },
    { kind: 'box', w: 0.22, h: 0.03, d: 0.14, pos: [0, 0.18, 0], name: 'lid' },
  ],
  firepit: [
    { kind: 'box', w: 0.22, h: 0.04, d: 0.22, pos: [0, 0.06, 0], name: 'ring' },
    { kind: 'box', w: 0.12, h: 0.03, d: 0.03, pos: [0, 0.10, 0.02], name: 'log0' },
  ],
  hammock: [
    { kind: 'box', w: 0.28, h: 0.02, d: 0.12, pos: [0, 0.16, 0], name: 'sling' },
    { kind: 'box', w: 0.03, h: 0.28, d: 0.03, pos: [-0.16, 0.16, 0], name: 'postL' },
  ],
  tent: [
    { kind: 'box', w: 0.28, h: 0.02, d: 0.20, pos: [0, 0.22, 0], name: 'fly' },
    { kind: 'box', w: 0.02, h: 0.22, d: 0.02, pos: [-0.10, 0.13, 0], name: 'poleL' },
  ],
  sleepingbag: [
    { kind: 'box', w: 0.10, h: 0.10, d: 0.22, pos: [0, 0.10, 0], name: 'roll' },
    { kind: 'box', w: 0.12, h: 0.016, d: 0.016, pos: [0, 0.14, 0.04], name: 'strap0' },
  ],
  axe: [
    { kind: 'box', w: 0.10, h: 0.04, d: 0.06, pos: [0.04, 0.16, 0.10], name: 'bit' },
    { kind: 'box', w: 0.03, h: 0.03, d: 0.28, pos: [0, 0.14, -0.04], name: 'handle' },
  ],
  canoe: [
    { kind: 'box', w: 0.36, h: 0.06, d: 0.12, pos: [0, 0.08, 0], name: 'hull' },
    { kind: 'box', w: 0.12, h: 0.016, d: 0.016, pos: [0, 0.12, 0.04], name: 'thwart0' },
  ],
  fishingrod: [
    { kind: 'box', w: 0.02, h: 0.02, d: 0.36, pos: [0, 0.16, 0], name: 'blank' },
    { kind: 'box', w: 0.05, h: 0.05, d: 0.04, pos: [0.03, 0.14, -0.08], name: 'reel' },
  ],
  handsaw: [
    { kind: 'box', w: 0.28, h: 0.06, d: 0.012, pos: [0.02, 0.14, 0], name: 'blade' },
    { kind: 'box', w: 0.08, h: 0.08, d: 0.02, pos: [-0.14, 0.14, 0], name: 'handle' },
  ],
  paddle: [
    { kind: 'box', w: 0.08, h: 0.02, d: 0.16, pos: [0, 0.16, 0.12], name: 'blade' },
    { kind: 'box', w: 0.02, h: 0.02, d: 0.22, pos: [0, 0.16, -0.06], name: 'shaft' },
  ],
  campstove: [
    { kind: 'box', w: 0.05, h: 0.02, d: 0.05, pos: [-0.04, 0.14, 0], name: 'burner0' },
    { kind: 'box', w: 0.06, h: 0.10, d: 0.06, pos: [0.12, 0.10, 0], name: 'tank' },
  ],
  hammer: [
    { kind: 'box', w: 0.10, h: 0.04, d: 0.04, pos: [0, 0.16, 0.12], name: 'head' },
    { kind: 'box', w: 0.03, h: 0.03, d: 0.26, pos: [0, 0.14, -0.02], name: 'handle' },
  ],
  wrench: [
    { kind: 'box', w: 0.06, h: 0.03, d: 0.04, pos: [0.02, 0.14, 0.12], name: 'jaw0' },
    { kind: 'box', w: 0.03, h: 0.02, d: 0.24, pos: [0, 0.14, -0.02], name: 'handle' },
  ],
  pliers: [
    { kind: 'box', w: 0.03, h: 0.03, d: 0.08, pos: [-0.03, 0.16, 0.10], name: 'jawL' },
    { kind: 'box', w: 0.03, h: 0.03, d: 0.16, pos: [-0.04, 0.14, -0.06], name: 'gripL' },
  ],
  screwdriver: [
    { kind: 'box', w: 0.016, h: 0.016, d: 0.20, pos: [0, 0.16, 0.04], name: 'shank' },
    { kind: 'box', w: 0.04, h: 0.04, d: 0.12, pos: [0, 0.16, -0.12], name: 'handle' },
  ],
  lifevest: [
    { kind: 'box', w: 0.16, h: 0.20, d: 0.08, pos: [0, 0.16, 0], name: 'shell' },
    { kind: 'box', w: 0.18, h: 0.02, d: 0.02, pos: [0, 0.20, 0.02], name: 'strap0' },
  ],
  picnictable: [
    { kind: 'box', w: 0.32, h: 0.02, d: 0.16, pos: [0, 0.16, 0], name: 'top' },
    { kind: 'box', w: 0.32, h: 0.016, d: 0.06, pos: [0, 0.10, 0.12], name: 'benchL' },
  ],
  clamp: [
    { kind: 'box', w: 0.04, h: 0.08, d: 0.04, pos: [-0.06, 0.12, 0], name: 'jaw0' },
    { kind: 'box', w: 0.02, h: 0.02, d: 0.12, pos: [0.02, 0.16, 0], name: 'screw' },
  ],
  tapemeasure: [
    { kind: 'box', w: 0.08, h: 0.08, d: 0.04, pos: [0, 0.12, 0], name: 'case' },
    { kind: 'box', w: 0.16, h: 0.012, d: 0.02, pos: [0.10, 0.12, 0], name: 'blade' },
  ],
  workbench: [
    { kind: 'box', w: 0.32, h: 0.03, d: 0.16, pos: [0, 0.18, 0], name: 'top' },
    { kind: 'box', w: 0.08, h: 0.06, d: 0.06, pos: [0.12, 0.22, 0.04], name: 'vise' },
  ],
  anvil: [
    { kind: 'box', w: 0.16, h: 0.04, d: 0.08, pos: [0, 0.16, 0], name: 'face' },
    { kind: 'box', w: 0.10, h: 0.03, d: 0.04, pos: [-0.12, 0.15, 0], name: 'horn' },
  ],
  spiritlevel: [
    { kind: 'box', w: 0.28, h: 0.04, d: 0.04, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'box', w: 0.06, h: 0.02, d: 0.02, pos: [0, 0.14, 0], name: 'vial0' },
  ],
  sawhorse: [
    { kind: 'box', w: 0.28, h: 0.03, d: 0.04, pos: [0, 0.16, 0], name: 'beam' },
    { kind: 'box', w: 0.03, h: 0.16, d: 0.03, pos: [-0.10, 0.08, 0.05], name: 'leg0' },
  ],
  slide: [
    { kind: 'box', w: 0.12, h: 0.02, d: 0.28, pos: [0, 0.12, 0], name: 'ramp' },
    { kind: 'box', w: 0.02, h: 0.06, d: 0.26, pos: [-0.06, 0.16, 0], name: 'railL' },
  ],
  swing: [
    { kind: 'box', w: 0.12, h: 0.02, d: 0.06, pos: [0, 0.10, 0], name: 'seat' },
    { kind: 'box', w: 0.03, h: 0.26, d: 0.03, pos: [-0.12, 0.14, 0], name: 'postL' },
  ],
  sandbox: [
    { kind: 'box', w: 0.24, h: 0.04, d: 0.24, pos: [0, 0.06, 0], name: 'bin' },
    { kind: 'box', w: 0.24, h: 0.03, d: 0.03, pos: [0, 0.09, 0.12], name: 'rimN' },
  ],
  seesaw: [
    { kind: 'box', w: 0.36, h: 0.02, d: 0.08, pos: [0, 0.14, 0], name: 'plank' },
    { kind: 'box', w: 0.06, h: 0.10, d: 0.06, pos: [0, 0.08, 0], name: 'fulcrum' },
  ],
  trampoline: [
    { kind: 'box', w: 0.24, h: 0.016, d: 0.24, pos: [0, 0.12, 0], name: 'mat' },
    { kind: 'box', w: 0.24, h: 0.03, d: 0.03, pos: [0, 0.13, 0.12], name: 'padN' },
  ],
  wagon: [
    { kind: 'box', w: 0.20, h: 0.04, d: 0.14, pos: [0, 0.10, 0], name: 'bed' },
    { kind: 'box', w: 0.16, h: 0.016, d: 0.016, pos: [-0.16, 0.14, 0], name: 'handle' },
  ],
  kite: [
    { kind: 'box', w: 0.16, h: 0.02, d: 0.20, pos: [0, 0.18, 0], name: 'sail' },
    { kind: 'box', w: 0.016, h: 0.016, d: 0.22, pos: [0, 0.18, 0], name: 'sparV' },
  ],
  basketballhoop: [
    { kind: 'box', w: 0.10, h: 0.016, d: 0.10, pos: [0, 0.18, 0.02], name: 'rim' },
    { kind: 'box', w: 0.16, h: 0.12, d: 0.02, pos: [0, 0.22, -0.04], name: 'backboard' },
  ],
  jumprope: [
    { kind: 'box', w: 0.03, h: 0.03, d: 0.08, pos: [-0.12, 0.12, 0], name: 'handleL' },
    { kind: 'box', w: 0.08, h: 0.012, d: 0.012, pos: [-0.06, 0.16, 0], name: 'cord0' },
  ],
  soccergoal: [
    { kind: 'box', w: 0.03, h: 0.20, d: 0.03, pos: [-0.12, 0.12, 0], name: 'postL' },
    { kind: 'box', w: 0.24, h: 0.16, d: 0.012, pos: [0, 0.12, -0.06], name: 'netN' },
  ],
  baseballbat: [
    { kind: 'box', w: 0.04, h: 0.04, d: 0.20, pos: [0, 0.16, 0.04], name: 'barrel' },
    { kind: 'box', w: 0.025, h: 0.025, d: 0.10, pos: [0, 0.16, -0.12], name: 'handle' },
  ],
  tennisracket: [
    { kind: 'box', w: 0.12, h: 0.02, d: 0.16, pos: [0, 0.20, 0.04], name: 'head' },
    { kind: 'box', w: 0.03, h: 0.03, d: 0.12, pos: [0, 0.16, -0.12], name: 'grip' },
  ],
  hockeystick: [
    { kind: 'box', w: 0.14, h: 0.03, d: 0.04, pos: [0.06, 0.12, 0.10], name: 'blade' },
    { kind: 'box', w: 0.025, h: 0.025, d: 0.26, pos: [0, 0.16, -0.04], name: 'shaft' },
  ],
  frisbee: [
    { kind: 'box', w: 0.20, h: 0.016, d: 0.20, pos: [0, 0.10, 0], name: 'disc' },
    { kind: 'box', w: 0.20, h: 0.02, d: 0.02, pos: [0, 0.11, 0.10], name: 'rimN' },
  ],
  golfclub: [
    { kind: 'box', w: 0.08, h: 0.03, d: 0.05, pos: [0.04, 0.12, 0.10], name: 'head' },
    { kind: 'box', w: 0.016, h: 0.016, d: 0.28, pos: [0, 0.16, -0.04], name: 'shaft' },
  ],
  bowlingpin: [
    { kind: 'box', w: 0.04, h: 0.06, d: 0.04, pos: [0, 0.20, 0], name: 'neck' },
    { kind: 'box', w: 0.08, h: 0.12, d: 0.08, pos: [0, 0.12, 0], name: 'belly' },
  ],
  bowlingball: [
    { kind: 'box', w: 0.12, h: 0.12, d: 0.12, pos: [0, 0.12, 0], name: 'core' },
    { kind: 'box', w: 0.02, h: 0.03, d: 0.02, pos: [-0.03, 0.18, 0.02], name: 'hole0' },
  ],
  poolcue: [
    { kind: 'box', w: 0.016, h: 0.016, d: 0.32, pos: [0, 0.16, 0], name: 'shaft' },
    { kind: 'box', w: 0.02, h: 0.02, d: 0.02, pos: [0, 0.16, 0.16], name: 'tip' },
  ],
  dartboard: [
    { kind: 'box', w: 0.20, h: 0.02, d: 0.20, pos: [0, 0.18, 0], name: 'face' },
    { kind: 'box', w: 0.20, h: 0.02, d: 0.02, pos: [0, 0.18, 0.10], name: 'ringN' },
  ],
  dumbbell: [
    { kind: 'box', w: 0.06, h: 0.06, d: 0.06, pos: [-0.12, 0.14, 0], name: 'bellL' },
    { kind: 'box', w: 0.22, h: 0.025, d: 0.025, pos: [0, 0.14, 0], name: 'bar' },
  ],
  kettlebell: [
    { kind: 'box', w: 0.10, h: 0.10, d: 0.10, pos: [0, 0.12, 0], name: 'bell' },
    { kind: 'box', w: 0.08, h: 0.02, d: 0.02, pos: [0, 0.20, 0], name: 'handle' },
  ],
  yogamat: [
    { kind: 'box', w: 0.28, h: 0.012, d: 0.14, pos: [0, 0.04, 0], name: 'pad' },
    { kind: 'box', w: 0.16, h: 0.016, d: 0.016, pos: [0, 0.06, 0], name: 'strap' },
  ],
  barbell: [
    { kind: 'box', w: 0.32, h: 0.02, d: 0.02, pos: [0, 0.14, 0], name: 'bar' },
    { kind: 'box', w: 0.02, h: 0.10, d: 0.10, pos: [-0.14, 0.14, 0], name: 'plateL0' },
  ],
  treadmill: [
    { kind: 'box', w: 0.28, h: 0.03, d: 0.14, pos: [0, 0.08, 0], name: 'deck' },
    { kind: 'box', w: 0.12, h: 0.04, d: 0.04, pos: [0, 0.22, -0.08], name: 'console' },
  ],
  foamroller: [
    { kind: 'box', w: 0.10, h: 0.10, d: 0.24, pos: [0, 0.12, 0], name: 'roll' },
    { kind: 'box', w: 0.04, h: 0.04, d: 0.24, pos: [0, 0.12, 0], name: 'core' },
  ],
  medicineball: [
    { kind: 'box', w: 0.12, h: 0.12, d: 0.12, pos: [0, 0.12, 0], name: 'shell' },
    { kind: 'box', w: 0.04, h: 0.02, d: 0.06, pos: [0, 0.18, 0], name: 'grip0' },
  ],
  weightbench: [
    { kind: 'box', w: 0.22, h: 0.03, d: 0.10, pos: [0, 0.12, 0], name: 'pad' },
    { kind: 'box', w: 0.22, h: 0.02, d: 0.02, pos: [0, 0.24, -0.06], name: 'rack' },
  ],
  rowingmachine: [
    { kind: 'box', w: 0.32, h: 0.02, d: 0.04, pos: [0, 0.08, 0], name: 'rail' },
    { kind: 'box', w: 0.08, h: 0.03, d: 0.08, pos: [0.04, 0.11, 0], name: 'seat' },
  ],
  punchbag: [
    { kind: 'box', w: 0.10, h: 0.20, d: 0.10, pos: [0, 0.16, 0], name: 'body' },
    { kind: 'box', w: 0.012, h: 0.06, d: 0.012, pos: [-0.02, 0.32, 0], name: 'chain0' },
  ],
  speedbag: [
    { kind: 'box', w: 0.07, h: 0.08, d: 0.07, pos: [0, 0.18, 0], name: 'pouch' },
    { kind: 'box', w: 0.03, h: 0.03, d: 0.03, pos: [0, 0.24, 0], name: 'swivel' },
  ],
  exercisebike: [
    { kind: 'box', w: 0.22, h: 0.03, d: 0.04, pos: [0, 0.12, 0], name: 'frame' },
    { kind: 'box', w: 0.04, h: 0.012, d: 0.03, pos: [0, 0.08, 0.04], name: 'pedalL' },
  ],
  plyobox: [
    { kind: 'box', w: 0.16, h: 0.14, d: 0.16, pos: [0, 0.10, 0], name: 'stack' },
    { kind: 'box', w: 0.02, h: 0.04, d: 0.08, pos: [-0.08, 0.12, 0], name: 'gripL' },
  ],
  pullupbar: [
    { kind: 'box', w: 0.28, h: 0.02, d: 0.02, pos: [0, 0.24, 0], name: 'bar' },
    { kind: 'box', w: 0.03, h: 0.24, d: 0.03, pos: [-0.14, 0.14, 0], name: 'postL' },
  ],
  yogablock: [
    { kind: 'box', w: 0.14, h: 0.08, d: 0.08, pos: [0, 0.08, 0], name: 'brick' },
    { kind: 'box', w: 0.14, h: 0.012, d: 0.012, pos: [0, 0.12, 0.04], name: 'edgeN' },
  ],
  resistanceband: [
    { kind: 'box', w: 0.28, h: 0.012, d: 0.03, pos: [0, 0.10, 0], name: 'strap' },
    { kind: 'box', w: 0.04, h: 0.04, d: 0.04, pos: [-0.14, 0.10, 0], name: 'handleL' },
  ],
  abroller: [
    { kind: 'box', w: 0.10, h: 0.10, d: 0.04, pos: [0, 0.10, 0], name: 'wheel' },
    { kind: 'box', w: 0.03, h: 0.03, d: 0.03, pos: [-0.08, 0.10, 0], name: 'gripL' },
  ],
  elliptical: [
    { kind: 'box', w: 0.28, h: 0.03, d: 0.08, pos: [0, 0.08, 0], name: 'ramp' },
    { kind: 'box', w: 0.08, h: 0.02, d: 0.04, pos: [0.04, 0.10, 0.04], name: 'pedalL' },
  ],
  stabilityball: [
    { kind: 'box', w: 0.14, h: 0.14, d: 0.14, pos: [0, 0.12, 0], name: 'shell' },
    { kind: 'box', w: 0.14, h: 0.012, d: 0.012, pos: [0, 0.12, 0], name: 'rib0' },
  ],
  dipstation: [
    { kind: 'box', w: 0.16, h: 0.02, d: 0.02, pos: [-0.08, 0.18, 0], name: 'railL' },
    { kind: 'box', w: 0.04, h: 0.03, d: 0.08, pos: [-0.08, 0.14, 0], name: 'padL' },
  ],
  foamwedge: [
    { kind: 'box', w: 0.18, h: 0.08, d: 0.12, pos: [0, 0.08, 0], name: 'ramp' },
    { kind: 'box', w: 0.16, h: 0.016, d: 0.016, pos: [0, 0.10, 0.02], name: 'rib0' },
  ],
  weightplate: [
    { kind: 'box', w: 0.14, h: 0.03, d: 0.14, pos: [0, 0.10, 0], name: 'disc' },
    { kind: 'box', w: 0.04, h: 0.04, d: 0.04, pos: [0, 0.10, 0], name: 'hub' },
  ],
  slamball: [
    { kind: 'box', w: 0.12, h: 0.12, d: 0.12, pos: [0, 0.12, 0], name: 'shell' },
    { kind: 'box', w: 0.06, h: 0.06, d: 0.06, pos: [0, 0.12, 0], name: 'core' },
  ],
  battlerope: [
    { kind: 'box', w: 0.20, h: 0.03, d: 0.03, pos: [0, 0.06, 0.02], name: 'coil0' },
    { kind: 'box', w: 0.04, h: 0.04, d: 0.04, pos: [-0.12, 0.10, 0], name: 'handleL' },
  ],
  surfboard: [
    { kind: 'box', w: 0.32, h: 0.02, d: 0.10, pos: [0, 0.08, 0], name: 'deck' },
    { kind: 'box', w: 0.016, h: 0.06, d: 0.04, pos: [0, 0.04, -0.12], name: 'fin' },
  ],
  beachball: [
    { kind: 'box', w: 0.14, h: 0.14, d: 0.14, pos: [0, 0.12, 0], name: 'shell' },
    { kind: 'box', w: 0.04, h: 0.12, d: 0.016, pos: [0, 0.12, 0.07], name: 'panel0' },
  ],
  beachchair: [
    { kind: 'box', w: 0.16, h: 0.02, d: 0.14, pos: [0, 0.08, 0], name: 'seat' },
    { kind: 'box', w: 0.16, h: 0.12, d: 0.02, pos: [0, 0.16, -0.06], name: 'back' },
  ],
  paddleboard: [
    { kind: 'box', w: 0.34, h: 0.02, d: 0.12, pos: [0, 0.08, 0], name: 'deck' },
    { kind: 'box', w: 0.016, h: 0.06, d: 0.04, pos: [0, 0.04, -0.14], name: 'fin' },
  ],
  kickboard: [
    { kind: 'box', w: 0.18, h: 0.03, d: 0.12, pos: [0, 0.08, 0], name: 'board' },
    { kind: 'box', w: 0.03, h: 0.03, d: 0.04, pos: [-0.06, 0.10, 0.04], name: 'gripL' },
  ],
  sandcastle: [
    { kind: 'box', w: 0.12, h: 0.10, d: 0.12, pos: [0, 0.10, 0], name: 'keep' },
    { kind: 'box', w: 0.04, h: 0.08, d: 0.04, pos: [-0.06, 0.14, -0.06], name: 'tower0' },
  ],
  lifeguardchair: [
    { kind: 'box', w: 0.14, h: 0.02, d: 0.12, pos: [0, 0.20, 0], name: 'perch' },
    { kind: 'box', w: 0.025, h: 0.20, d: 0.025, pos: [-0.06, 0.12, -0.05], name: 'postL' },
  ],
  boogieboard: [
    { kind: 'box', w: 0.22, h: 0.025, d: 0.12, pos: [0, 0.08, 0], name: 'deck' },
    { kind: 'box', w: 0.20, h: 0.012, d: 0.10, pos: [0, 0.07, 0], name: 'slick' },
  ],
  snorkel: [
    { kind: 'box', w: 0.02, h: 0.16, d: 0.02, pos: [0, 0.16, 0], name: 'tube' },
    { kind: 'box', w: 0.05, h: 0.03, d: 0.04, pos: [0, 0.08, 0.03], name: 'mouth' },
  ],
  flippers: [
    { kind: 'box', w: 0.08, h: 0.02, d: 0.16, pos: [-0.08, 0.06, 0], name: 'bladeL' },
    { kind: 'box', w: 0.06, h: 0.03, d: 0.08, pos: [-0.08, 0.07, 0.08], name: 'footL' },
  ],
  beachtowel: [
    { kind: 'box', w: 0.28, h: 0.012, d: 0.16, pos: [0, 0.04, 0], name: 'pad' },
    { kind: 'box', w: 0.28, h: 0.008, d: 0.02, pos: [0, 0.05, 0.04], name: 'stripe0' },
  ],
  innertube: [
    { kind: 'box', w: 0.16, h: 0.04, d: 0.04, pos: [0, 0.08, 0.08], name: 'ringN' },
    { kind: 'box', w: 0.02, h: 0.03, d: 0.02, pos: [0.08, 0.11, 0], name: 'valve' },
  ],
  swimgoggles: [
    { kind: 'box', w: 0.05, h: 0.03, d: 0.04, pos: [-0.04, 0.12, 0], name: 'lensL' },
    { kind: 'box', w: 0.16, h: 0.012, d: 0.012, pos: [0, 0.12, -0.04], name: 'strap' },
  ],
  sandpail: [
    { kind: 'box', w: 0.10, h: 0.10, d: 0.10, pos: [0, 0.10, 0], name: 'pail' },
    { kind: 'box', w: 0.08, h: 0.016, d: 0.04, pos: [0.10, 0.10, 0], name: 'shovel' },
  ],
  sunscreen: [
    { kind: 'box', w: 0.05, h: 0.12, d: 0.04, pos: [0, 0.12, 0], name: 'bottle' },
    { kind: 'box', w: 0.04, h: 0.03, d: 0.04, pos: [0, 0.20, 0], name: 'cap' },
  ],
  scubatank: [
    { kind: 'box', w: 0.08, h: 0.20, d: 0.08, pos: [0, 0.16, 0], name: 'body' },
    { kind: 'box', w: 0.03, h: 0.04, d: 0.03, pos: [0, 0.30, 0], name: 'valve' },
  ],
  divemask: [
    { kind: 'box', w: 0.12, h: 0.04, d: 0.08, pos: [0, 0.12, 0], name: 'skirt' },
    { kind: 'box', w: 0.10, h: 0.03, d: 0.02, pos: [0, 0.12, 0.03], name: 'lens' },
  ],
  swimcap: [
    { kind: 'box', w: 0.12, h: 0.06, d: 0.14, pos: [0, 0.14, 0], name: 'dome' },
    { kind: 'box', w: 0.02, h: 0.04, d: 0.012, pos: [0, 0.10, 0.06], name: 'strap' },
  ],
  poolnoodle: [
    { kind: 'box', w: 0.28, h: 0.05, d: 0.05, pos: [0, 0.10, 0], name: 'foam' },
    { kind: 'box', w: 0.26, h: 0.016, d: 0.016, pos: [0, 0.13, 0], name: 'ridge0' },
  ],
  regulator: [
    { kind: 'box', w: 0.07, h: 0.05, d: 0.07, pos: [0, 0.14, 0], name: 'body' },
    { kind: 'box', w: 0.04, h: 0.03, d: 0.05, pos: [0, 0.12, 0.05], name: 'mouth' },
  ],
  diveweights: [
    { kind: 'box', w: 0.22, h: 0.03, d: 0.04, pos: [0, 0.12, 0], name: 'belt' },
    { kind: 'box', w: 0.05, h: 0.05, d: 0.04, pos: [0, 0.12, 0.03], name: 'pouch1' },
  ],
  pullbuoy: [
    { kind: 'box', w: 0.07, h: 0.06, d: 0.12, pos: [-0.05, 0.12, 0], name: 'foamL' },
    { kind: 'box', w: 0.04, h: 0.04, d: 0.08, pos: [0, 0.12, 0], name: 'neck' },
  ],
  lanerope: [
    { kind: 'box', w: 0.05, h: 0.05, d: 0.05, pos: [-0.12, 0.10, 0], name: 'float0' },
    { kind: 'box', w: 0.30, h: 0.012, d: 0.012, pos: [0, 0.10, 0], name: 'line' },
  ],
  wetsuit: [
    { kind: 'box', w: 0.14, h: 0.16, d: 0.06, pos: [0, 0.18, 0], name: 'torso' },
    { kind: 'box', w: 0.012, h: 0.14, d: 0.012, pos: [0, 0.18, 0.03], name: 'zipper' },
  ],
  divecomputer: [
    { kind: 'box', w: 0.06, h: 0.03, d: 0.05, pos: [0, 0.12, 0], name: 'face' },
    { kind: 'box', w: 0.16, h: 0.016, d: 0.03, pos: [0, 0.12, 0], name: 'band' },
  ],
  rescuetube: [
    { kind: 'box', w: 0.28, h: 0.05, d: 0.08, pos: [0, 0.10, 0], name: 'float' },
    { kind: 'box', w: 0.20, h: 0.012, d: 0.012, pos: [0, 0.12, -0.05], name: 'strap' },
  ],
  swimpaddles: [
    { kind: 'box', w: 0.08, h: 0.02, d: 0.12, pos: [-0.10, 0.10, 0], name: 'bladeL' },
    { kind: 'box', w: 0.03, h: 0.025, d: 0.05, pos: [-0.10, 0.12, 0.04], name: 'gripL' },
  ],
  aquadumbbells: [
    { kind: 'box', w: 0.06, h: 0.05, d: 0.06, pos: [-0.10, 0.12, 0], name: 'bellL0' },
    { kind: 'box', w: 0.08, h: 0.02, d: 0.02, pos: [-0.07, 0.12, 0], name: 'barL' },
  ],
  noseclip: [
    { kind: 'box', w: 0.025, h: 0.03, d: 0.02, pos: [-0.02, 0.12, 0], name: 'padL' },
    { kind: 'box', w: 0.05, h: 0.016, d: 0.016, pos: [0, 0.14, 0], name: 'spring' },
  ],
  meshbag: [
    { kind: 'box', w: 0.14, h: 0.16, d: 0.04, pos: [0, 0.14, 0], name: 'net' },
    { kind: 'box', w: 0.08, h: 0.03, d: 0.016, pos: [0, 0.26, 0], name: 'handle' },
  ],
  earplugs: [
    { kind: 'box', w: 0.025, h: 0.03, d: 0.025, pos: [-0.04, 0.12, 0], name: 'tipL' },
    { kind: 'box', w: 0.016, h: 0.04, d: 0.016, pos: [-0.04, 0.15, 0], name: 'stemL' },
  ],
  diveflag: [
    { kind: 'box', w: 0.16, h: 0.12, d: 0.012, pos: [0.04, 0.22, 0], name: 'panel' },
    { kind: 'box', w: 0.016, h: 0.28, d: 0.016, pos: [-0.05, 0.18, 0], name: 'mast' },
  ],
  startingblock: [
    { kind: 'box', w: 0.16, h: 0.03, d: 0.20, pos: [0, 0.16, 0], name: 'platform' },
    { kind: 'box', w: 0.03, h: 0.14, d: 0.03, pos: [-0.06, 0.08, 0.06], name: 'postL' },
  ],
  paceclock: [
    { kind: 'box', w: 0.16, h: 0.12, d: 0.03, pos: [0, 0.18, 0], name: 'face' },
    { kind: 'box', w: 0.03, h: 0.05, d: 0.012, pos: [-0.04, 0.18, 0.016], name: 'digit0' },
  ],
  backstrokeflags: [
    { kind: 'box', w: 0.32, h: 0.012, d: 0.012, pos: [0, 0.22, 0], name: 'line' },
    { kind: 'box', w: 0.04, h: 0.08, d: 0.012, pos: [-0.12, 0.16, 0], name: 'flag0' },
  ],
  swimbench: [
    { kind: 'box', w: 0.28, h: 0.03, d: 0.12, pos: [0, 0.14, 0], name: 'seat' },
    { kind: 'box', w: 0.28, h: 0.10, d: 0.03, pos: [0, 0.20, -0.06], name: 'back' },
  ],
  lanewedge: [
    { kind: 'box', w: 0.16, h: 0.06, d: 0.20, pos: [0, 0.10, 0], name: 'ramp' },
    { kind: 'box', w: 0.14, h: 0.02, d: 0.02, pos: [0, 0.13, 0], name: 'rib1' },
  ],
  lapcounter: [
    { kind: 'box', w: 0.12, h: 0.06, d: 0.08, pos: [0, 0.12, 0], name: 'case' },
    { kind: 'box', w: 0.03, h: 0.04, d: 0.012, pos: [-0.03, 0.13, 0.04], name: 'digit0' },
  ],
  stopwatch: [
    { kind: 'box', w: 0.07, h: 0.03, d: 0.07, pos: [0, 0.12, 0], name: 'face' },
    { kind: 'box', w: 0.016, h: 0.016, d: 0.016, pos: [-0.04, 0.14, 0], name: 'buttonL' },
  ],
  clipboard: [
    { kind: 'box', w: 0.16, h: 0.012, d: 0.22, pos: [0, 0.08, 0], name: 'slate' },
    { kind: 'box', w: 0.08, h: 0.03, d: 0.04, pos: [0, 0.11, -0.09], name: 'clip' },
  ],
  megaphone: [
    { kind: 'box', w: 0.12, h: 0.10, d: 0.12, pos: [0.06, 0.14, 0], name: 'bell' },
    { kind: 'box', w: 0.03, h: 0.08, d: 0.03, pos: [0, 0.08, 0.04], name: 'handle' },
  ],
  whistle: [
    { kind: 'box', w: 0.05, h: 0.03, d: 0.03, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'box', w: 0.016, h: 0.016, d: 0.016, pos: [0.01, 0.12, 0], name: 'pea' },
  ],
  heatsheet: [
    { kind: 'box', w: 0.18, h: 0.008, d: 0.24, pos: [0, 0.08, 0], name: 'sheet' },
    { kind: 'box', w: 0.18, h: 0.01, d: 0.04, pos: [0, 0.09, -0.10], name: 'header' },
  ],
  airhorn: [
    { kind: 'box', w: 0.05, h: 0.12, d: 0.05, pos: [0, 0.10, 0], name: 'can' },
    { kind: 'box', w: 0.03, h: 0.04, d: 0.08, pos: [0, 0.18, 0.04], name: 'nozzle' },
  ],
  lanenumber: [
    { kind: 'box', w: 0.14, h: 0.12, d: 0.02, pos: [0, 0.16, 0], name: 'plate' },
    { kind: 'box', w: 0.06, h: 0.08, d: 0.016, pos: [0, 0.16, 0.012], name: 'digit' },
  ],
  starterpistol: [
    { kind: 'box', w: 0.03, h: 0.08, d: 0.04, pos: [0, 0.08, 0], name: 'grip' },
    { kind: 'box', w: 0.10, h: 0.03, d: 0.03, pos: [0.06, 0.14, 0], name: 'barrel' },
  ],
  scoreboard: [
    { kind: 'box', w: 0.28, h: 0.16, d: 0.03, pos: [0, 0.22, 0], name: 'panel' },
    { kind: 'box', w: 0.06, h: 0.08, d: 0.016, pos: [-0.06, 0.22, 0.016], name: 'digit0' },
  ],
  relaybaton: [
    { kind: 'box', w: 0.18, h: 0.03, d: 0.03, pos: [0, 0.12, 0], name: 'tube' },
    { kind: 'box', w: 0.02, h: 0.034, d: 0.034, pos: [-0.10, 0.12, 0], name: 'capL' },
  ],
  medalpodium: [
    { kind: 'box', w: 0.16, h: 0.16, d: 0.16, pos: [0, 0.08, 0], name: 'step1' },
    { kind: 'box', w: 0.16, h: 0.016, d: 0.16, pos: [0, 0.17, 0], name: 'plate' },
  ],
  touchpad: [
    { kind: 'box', w: 0.22, h: 0.04, d: 0.16, pos: [0, 0.08, 0], name: 'plate' },
    { kind: 'box', w: 0.16, h: 0.016, d: 0.10, pos: [0, 0.11, 0], name: 'sensor' },
  ],
  falsestartrope: [
    { kind: 'box', w: 0.36, h: 0.016, d: 0.016, pos: [0, 0.18, 0], name: 'line' },
    { kind: 'box', w: 0.03, h: 0.20, d: 0.03, pos: [-0.18, 0.10, 0], name: 'postL' },
  ],
  officialschair: [
    { kind: 'box', w: 0.16, h: 0.03, d: 0.16, pos: [0, 0.18, 0], name: 'seat' },
    { kind: 'box', w: 0.18, h: 0.02, d: 0.10, pos: [0, 0.22, 0.10], name: 'desk' },
  ],
  lanetimer: [
    { kind: 'box', w: 0.14, h: 0.08, d: 0.04, pos: [0, 0.22, 0], name: 'case' },
    { kind: 'box', w: 0.04, h: 0.05, d: 0.016, pos: [-0.03, 0.22, 0.02], name: 'digit0' },
  ],
  diveslate: [
    { kind: 'box', w: 0.14, h: 0.012, d: 0.18, pos: [0, 0.08, 0], name: 'plate' },
    { kind: 'box', w: 0.10, h: 0.012, d: 0.012, pos: [0.08, 0.09, 0], name: 'pencil' },
  ],
  teambanner: [
    { kind: 'box', w: 0.28, h: 0.14, d: 0.016, pos: [0, 0.22, 0], name: 'cloth' },
    { kind: 'box', w: 0.03, h: 0.28, d: 0.03, pos: [-0.14, 0.16, 0], name: 'pole' },
  ],
  goldmedal: [
    { kind: 'box', w: 0.08, h: 0.02, d: 0.08, pos: [0, 0.12, 0], name: 'disc' },
    { kind: 'box', w: 0.04, h: 0.12, d: 0.012, pos: [0, 0.20, 0], name: 'ribbon' },
  ],
  bcd: [
    { kind: 'box', w: 0.18, h: 0.16, d: 0.08, pos: [0, 0.16, 0], name: 'bladder' },
    { kind: 'box', w: 0.04, h: 0.06, d: 0.04, pos: [0.08, 0.22, 0.04], name: 'inflator' },
  ],
  divelight: [
    { kind: 'box', w: 0.06, h: 0.06, d: 0.06, pos: [0, 0.16, 0], name: 'head' },
    { kind: 'box', w: 0.04, h: 0.10, d: 0.04, pos: [0, 0.08, 0], name: 'grip' },
  ],
  waterbottle: [
    { kind: 'box', w: 0.06, h: 0.16, d: 0.06, pos: [0, 0.12, 0], name: 'body' },
    { kind: 'box', w: 0.04, h: 0.03, d: 0.04, pos: [0, 0.22, 0], name: 'cap' },
  ],
  octo: [
    { kind: 'box', w: 0.05, h: 0.04, d: 0.05, pos: [0, 0.12, 0], name: 'mouth' },
    { kind: 'box', w: 0.16, h: 0.016, d: 0.016, pos: [0.08, 0.12, 0], name: 'hose' },
  ],
  silvermedal: [
    { kind: 'box', w: 0.07, h: 0.018, d: 0.07, pos: [0, 0.11, 0], name: 'disc' },
    { kind: 'box', w: 0.036, h: 0.11, d: 0.012, pos: [0, 0.19, 0], name: 'ribbon' },
  ],
  bronzemedal: [
    { kind: 'box', w: 0.064, h: 0.016, d: 0.064, pos: [0, 0.10, 0], name: 'disc' },
    { kind: 'box', w: 0.032, h: 0.10, d: 0.012, pos: [0, 0.18, 0], name: 'ribbon' },
  ],
  divecompass: [
    { kind: 'box', w: 0.07, h: 0.02, d: 0.07, pos: [0, 0.12, 0], name: 'face' },
    { kind: 'box', w: 0.16, h: 0.012, d: 0.03, pos: [0, 0.10, 0], name: 'strap' },
  ],
  wetnotes: [
    { kind: 'box', w: 0.12, h: 0.014, d: 0.16, pos: [0, 0.08, 0], name: 'plate' },
    { kind: 'box', w: 0.03, h: 0.03, d: 0.03, pos: [-0.05, 0.10, -0.06], name: 'ring' },
  ],
  finbag: [
    { kind: 'box', w: 0.16, h: 0.12, d: 0.22, pos: [0, 0.12, 0], name: 'sack' },
    { kind: 'box', w: 0.16, h: 0.016, d: 0.03, pos: [0, 0.20, 0], name: 'strap' },
  ],
  certificate: [
    { kind: 'box', w: 0.22, h: 0.012, d: 0.16, pos: [0, 0.08, 0], name: 'plate' },
    { kind: 'box', w: 0.04, h: 0.016, d: 0.04, pos: [0.08, 0.09, -0.04], name: 'seal' },
  ],
  smb: [
    { kind: 'box', w: 0.05, h: 0.28, d: 0.05, pos: [0, 0.20, 0], name: 'tube' },
    { kind: 'box', w: 0.08, h: 0.06, d: 0.012, pos: [0.05, 0.30, 0], name: 'flag' },
  ],
  plaque: [
    { kind: 'box', w: 0.18, h: 0.02, d: 0.14, pos: [0, 0.12, 0], name: 'plate' },
    { kind: 'box', w: 0.04, h: 0.10, d: 0.08, pos: [0, 0.06, -0.04], name: 'stand' },
  ],
  divereel: [
    { kind: 'box', w: 0.08, h: 0.06, d: 0.08, pos: [0, 0.12, 0], name: 'spool' },
    { kind: 'box', w: 0.08, h: 0.016, d: 0.016, pos: [0.06, 0.12, 0], name: 'crank' },
  ],
  awardribbon: [
    { kind: 'box', w: 0.10, h: 0.04, d: 0.04, pos: [0, 0.16, 0], name: 'bow' },
    { kind: 'box', w: 0.03, h: 0.10, d: 0.012, pos: [-0.02, 0.08, 0], name: 'tail' },
  ],
  wreath: [
    { kind: 'box', w: 0.16, h: 0.03, d: 0.16, pos: [0, 0.12, 0], name: 'hoop' },
    { kind: 'box', w: 0.04, h: 0.02, d: 0.06, pos: [0.07, 0.13, 0], name: 'leaf' },
  ],
  // the chest is made by code (chest.js): planked oak body, arched lid, iron bands, lock and hasp, hinges; the open one shows velvet and a heap of treasure
  treasurechest: [{ kind: 'builder', builder: 'chest', name: 'treasure chest' }],
  treasurechestopen: [{ kind: 'builder', builder: 'chestopen', name: 'open treasure chest' }],
  spg: [
    { kind: 'box', w: 0.07, h: 0.02, d: 0.07, pos: [0, 0.14, 0], name: 'face' },
    { kind: 'box', w: 0.14, h: 0.016, d: 0.016, pos: [0.08, 0.14, 0], name: 'hose' },
  ],
  goblet: [
    { kind: 'cylinder', r: 0.16, h: 0.03, pos: [0, 0.02, 0], name: 'foot' },
    { kind: 'cylinder', r: 0.025, h: 0.28, pos: [0, 0.20, 0], name: 'stem' },
    { kind: 'sphere', r: 0.035, pos: [0, 0.22, 0], name: 'knop' },
    { kind: 'cone', r: 0.12, h: 0.16, pos: [0, 0.44, 0], name: 'bowl' },
  ],
  wardrobe: [
    { kind: 'box', w: 1.1, h: 2.0, d: 0.5, pos: [0, 1.0, 0], name: 'case' },
    { kind: 'box', w: 0.48, h: 1.86, d: 0.04, pos: [-0.26, 1.0, 0.27], name: 'door' },
    { kind: 'box', w: 0.48, h: 1.86, d: 0.04, pos: [0.26, 1.0, 0.27], name: 'door' },
    { kind: 'box', w: 1.14, h: 0.06, d: 0.52, pos: [0, 2.03, 0], name: 'crown' },
    { kind: 'cylinder', r: 0.025, h: 0.08, pos: [-0.08, 1.0, 0.3], rot: [R, 0, 0], name: 'knob' },
    { kind: 'cylinder', r: 0.025, h: 0.08, pos: [0.08, 1.0, 0.3], rot: [R, 0, 0], name: 'knob' },
  ],
};

const SYN = {
  cuboid: 'box', block: 'box', sphere: 'ball', orb: 'ball', marble: 'ball',
  donut: 'ring', doughnut: 'ring', glass: 'mug', coffee: 'mug', tumbler: 'mug',
  pot: 'vase', dish: 'bowl', basin: 'bowl', pyramid: 'cone', spike: 'cone',
  workstation: 'desk', bedside: 'nightstand', bookcase: 'bookshelf', shelves: 'bookshelf',
  lantern: 'lamp', vehicle: 'car', auto: 'car', civic: 'sedan', 'honda civic': 'sedan', 'compact sedan': 'sedan', 'family car': 'sedan',
  pickup: 'truck', 'pickup truck': 'truck', lorry: 'truck',
  cottage: 'house', cabin: 'house',
  'l-bracket': 'bracket', pew: 'bench', ottoman: 'stool', seat: 'chair',
  couch: 'sofa', settee: 'sofa', chest: 'dresser', bureau: 'dresser',
  'treasure chest': 'treasurechest', treasurechest: 'treasurechest',
  'pirate chest': 'treasurechest', piratechest: 'treasurechest',
  'open treasure chest': 'treasurechestopen', 'open pirate chest': 'treasurechestopen', 'treasure chest full of gold': 'treasurechestopen', 'chest of gold': 'treasurechestopen', 'full treasure chest': 'treasurechestopen',
  closet: 'wardrobe', armoire: 'wardrobe',
  crate: 'crate', boxcrate: 'crate', planter: 'plant', fern: 'plant',
  clock: 'clock', timepiece: 'clock',
  taper: 'candle', jug: 'pitcher', platter: 'plate',
  wineglass: 'goblet', 'wine glass': 'goblet',
  hamper: 'basket',
  'serving tray': 'tray', pail: 'bucket',
  skillet: 'pan', 'frying pan': 'pan',
  'mason jar': 'jar',
  'tea pot': 'teapot', 'wine bottle': 'winebottle', winebottle: 'winebottle',
  'salt shaker': 'shaker', 'pepper shaker': 'shaker',
  decanter: 'carafe', 'pepper mill': 'mill', peppermill: 'mill',
  'hip flask': 'flask', hipflask: 'flask',
  'oil cruet': 'cruet', 'vinegar cruet': 'cruet',
  'drink coaster': 'coaster', 'beer coaster': 'coaster',
  'tea kettle': 'kettle', teakettle: 'kettle',
  'rolling pin': 'rollingpin', rollingpin: 'rollingpin',
  serviette: 'napkin',
  'cream jug': 'creamer',
  'soup ladle': 'ladle',
  'butter dish': 'butterdish', butterdish: 'butterdish',
  strainer: 'colander',
  flipper: 'spatula',
  'balloon whisk': 'whisk',
  'mortar and pestle': 'mortar',
  'gravy boat': 'gravyboat', 'sauce boat': 'gravyboat',
  'coffee maker': 'coffeemaker', coffeemaker: 'coffeemaker',
  'wine rack': 'winerack', winerack: 'winerack',
  'microwave oven': 'microwave',
  'dinner fork': 'fork',
  'dinner spoon': 'spoon',
  'dinner knife': 'knife', 'table knife': 'knife',
  chopstick: 'chopsticks',
  'transistor radio': 'radio',
  loudspeaker: 'speaker',
  'tooth brush': 'toothbrush',
  'soap dish': 'soap', 'bar of soap': 'soap',
  'bath towel': 'towel', 'hand towel': 'towel',
  'hair comb': 'comb',
  tap: 'faucet', spigot: 'faucet',
  'tooth paste': 'toothpaste',
  'toilet paper': 'toiletpaper', 'toilet roll': 'toiletpaper',
  commode: 'toilet', loo: 'toilet',
  'bath tub': 'bathtub',
  kleenex: 'tissuebox', tissue: 'tissuebox', 'tissue box': 'tissuebox',
  refrigerator: 'fridge',
  cooker: 'stove', oven: 'stove',
  carpet: 'rug',
  'remote control': 'remote',
  'shampoo bottle': 'shampoo',
  'washing machine': 'washer',
  'clothes dryer': 'dryer',
  'computer mouse': 'mouse',
  'computer monitor': 'monitor',
  'clothes iron': 'iron',
  'desk fan': 'fan', 'box fan': 'fan',
  'fountain pen': 'pen',
  'lead pencil': 'pencil',
  'web cam': 'webcam',
  'bathroom scale': 'bathroomscale', 'weighing scale': 'bathroomscale',
  'clothes hanger': 'hanger', 'coat hanger': 'hanger',
  headset: 'headphones',
  'acoustic guitar': 'guitar',
  'garbage can': 'trashcan', trashcan: 'trashcan', 'trash can': 'trashcan',
  'push broom': 'broom',
  notepad: 'notebook',
  'upright piano': 'piano',
  mic: 'microphone',
  'back pack': 'backpack', rucksack: 'backpack',
  parasol: 'umbrella',
  bike: 'bicycle',
  'bike helmet': 'helmet',
  'suit case': 'suitcase', luggage: 'suitcase',
  'snare drum': 'drum',
  'guitar amp': 'amp', amplifier: 'amp',
  'bass guitar': 'bassguitar',
  bongos: 'bongo',
  maraca: 'maracas',
  'cow bell': 'cowbell',
  'french horn': 'frenchhorn',
  'pipe organ': 'organ',
  pipeorgan: 'organ',
  bagpipe: 'bagpipes',
  'lunch box': 'lunchbox',
  'watering can': 'wateringcan',
  'mail box': 'mailbox',
  'bird house': 'birdhouse',
  'wheel barrow': 'wheelbarrow',
  'bird bath': 'birdbath',
  'garden hose': 'gardenhose',
  gardenhose: 'gardenhose',
  'lawn mower': 'lawnmower',
  'bird feeder': 'birdfeeder',
  'step ladder': 'stepladder',
  'garden rake': 'rake',
  'compost bin': 'compostbin',
  'ice chest': 'cooler',
  'fire pit': 'firepit',
  'sleeping bag': 'sleepingbag',
  hatchet: 'axe',
  'fishing rod': 'fishingrod',
  'hand saw': 'handsaw',
  'camp stove': 'campstove',
  mallet: 'hammer',
  spanner: 'wrench',
  'life vest': 'lifevest',
  pfd: 'lifevest',
  'picnic table': 'picnictable',
  'c-clamp': 'clamp',
  'tape measure': 'tapemeasure',
  'work bench': 'workbench',
  'spirit level': 'spiritlevel',
  'bubble level': 'spiritlevel',
  'saw horse': 'sawhorse',
  'swing set': 'swing',
  swingset: 'swing',
  'sand box': 'sandbox',
  'see saw': 'seesaw',
  'teeter totter': 'seesaw',
  'red wagon': 'wagon',
  'basketball hoop': 'basketballhoop',
  'jump rope': 'jumprope',
  'soccer goal': 'soccergoal',
  'baseball bat': 'baseballbat',
  'tennis racket': 'tennisracket',
  'hockey stick': 'hockeystick',
  'golf club': 'golfclub',
  'bowling pin': 'bowlingpin',
  'bowling ball': 'bowlingball',
  'pool cue': 'poolcue',
  'dart board': 'dartboard',
  'dumb bell': 'dumbbell',
  'kettle bell': 'kettlebell',
  'yoga mat': 'yogamat',
  'foam roller': 'foamroller',
  'medicine ball': 'medicineball',
  'weight bench': 'weightbench',
  'rowing machine': 'rowingmachine',
  'punch bag': 'punchbag',
  'punching bag': 'punchbag',
  'speed bag': 'speedbag',
  'exercise bike': 'exercisebike',
  'stationary bike': 'exercisebike',
  'plyo box': 'plyobox',
  'jump box': 'plyobox',
  'pull-up bar': 'pullupbar',
  'pullup bar': 'pullupbar',
  'pull up bar': 'pullupbar',
  'chin-up bar': 'pullupbar',
  'chinup bar': 'pullupbar',
  'yoga block': 'yogablock',
  'resistance band': 'resistanceband',
  'ab roller': 'abroller',
  'elliptical trainer': 'elliptical',
  'stability ball': 'stabilityball',
  'exercise ball': 'stabilityball',
  'dip station': 'dipstation',
  'foam wedge': 'foamwedge',
  'weight plate': 'weightplate',
  'slam ball': 'slamball',
  'battle rope': 'battlerope',
  'surf board': 'surfboard',
  'beach ball': 'beachball',
  'beach chair': 'beachchair',
  'paddle board': 'paddleboard',
  sup: 'paddleboard',
  'kick board': 'kickboard',
  'sand castle': 'sandcastle',
  'lifeguard chair': 'lifeguardchair',
  'lifeguard tower': 'lifeguardchair',
  'boogie board': 'boogieboard',
  'swim fins': 'flippers',
  swimfins: 'flippers',
  'beach towel': 'beachtowel',
  'inner tube': 'innertube',
  'swim goggles': 'swimgoggles',
  goggles: 'swimgoggles',
  'sand pail': 'sandpail',
  sunblock: 'sunscreen',
  'sun lotion': 'sunscreen',
  sunlotion: 'sunscreen',
  'scuba tank': 'scubatank',
  'air tank': 'scubatank',
  'dive mask': 'divemask',
  'diving mask': 'divemask',
  'swim cap': 'swimcap',
  'bathing cap': 'swimcap',
  'pool noodle': 'poolnoodle',
  'dive regulator': 'regulator',
  'dive weights': 'diveweights',
  'weight belt': 'diveweights',
  weightbelt: 'diveweights',
  'pull buoy': 'pullbuoy',
  'lane rope': 'lanerope',
  'lane line': 'lanerope',
  'wet suit': 'wetsuit',
  'dive suit': 'wetsuit',
  divesuit: 'wetsuit',
  'dive computer': 'divecomputer',
  'rescue tube': 'rescuetube',
  'can buoy': 'rescuetube',
  canbuoy: 'rescuetube',
  'swim paddles': 'swimpaddles',
  'hand paddles': 'swimpaddles',
  handpaddles: 'swimpaddles',
  'aqua dumbbells': 'aquadumbbells',
  'water weights': 'aquadumbbells',
  'nose clip': 'noseclip',
  'mesh bag': 'meshbag',
  'swim bag': 'meshbag',
  swimbag: 'meshbag',
  'ear plugs': 'earplugs',
  'dive flag': 'diveflag',
  'diver down': 'diveflag',
  'starting block': 'startingblock',
  'start block': 'startingblock',
  startblock: 'startingblock',
  'pace clock': 'paceclock',
  'backstroke flags': 'backstrokeflags',
  'backstroke flag': 'backstrokeflags',
  'swim bench': 'swimbench',
  'lane wedge': 'lanewedge',
  'lap counter': 'lapcounter',
  'stop watch': 'stopwatch',
  'clip board': 'clipboard',
  bullhorn: 'megaphone',
  'coach whistle': 'whistle',
  'heat sheet': 'heatsheet',
  'air horn': 'airhorn',
  'lane number': 'lanenumber',
  'starter pistol': 'starterpistol',
  'score board': 'scoreboard',
  'relay baton': 'relaybaton',
  'medal podium': 'medalpodium',
  'touch pad': 'touchpad',
  'false start rope': 'falsestartrope',
  'officials chair': 'officialschair',
  'official chair': 'officialschair',
  'lane timer': 'lanetimer',
  'dive slate': 'diveslate',
  'team banner': 'teambanner',
  'gold medal': 'goldmedal',
  'buoyancy vest': 'bcd',
  buoyancyvest: 'bcd',
  'dive light': 'divelight',
  'water bottle': 'waterbottle',
  'sports bottle': 'waterbottle',
  sportsbottle: 'waterbottle',
  octopus: 'octo',
  'silver medal': 'silvermedal',
  'bronze medal': 'bronzemedal',
  'dive compass': 'divecompass',
  'wet notes': 'wetnotes',
  'fin bag': 'finbag',
  'award certificate': 'certificate',
  awardcertificate: 'certificate',
  'surface marker': 'smb',
  surfacemarker: 'smb',
  'award plaque': 'plaque',
  awardplaque: 'plaque',
  'dive reel': 'divereel',
  'award ribbon': 'awardribbon',
  'participation ribbon': 'awardribbon',
  participationribbon: 'awardribbon',
  'laurel wreath': 'wreath',
  laurelwreath: 'wreath',
  'pressure gauge': 'spg',
  pressuregauge: 'spg',
  'music stand': 'musicstand',
  'skate board': 'skateboard',
  'kick scooter': 'scooter',
  'world globe': 'globe',
  'award trophy': 'trophy',
  'drum sticks': 'drumsticks',
  fiddle: 'violin',
  'flash light': 'flashlight', torch: 'flashlight',
  binocs: 'binoculars',
  violoncello: 'cello',
};

const COUNTS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };

function resolveRecipe(key) {
  let r = RECIPES[key];
  if (typeof r === 'string') r = RECIPES[r];
  return r ? r.map(s => ({ ...s })) : null;
}

function findHits(text) {
  const t = text.toLowerCase();
  const keys = [...Object.keys(RECIPES), ...Object.keys(SYN)].sort((a, b) => b.length - a.length);
  const hits = [];
  for (const k of keys) {
    if (!new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`).test(t)) continue;
    const name = SYN[k] || k;
    if (!hits.some(h => h.name === name)) hits.push({ name, key: k });
  }
  // "guitar amp" is an amp, not a guitar. "a guitar and an amp" keeps both.
  const guitarOnlyAsAmp = /\bguitar\s+amp(?:lifier)?\b/.test(t)
    && !t.replace(/guitar\s+amplifier/g, ' ').replace(/guitar\s+amp/g, ' ').match(/\bguitar\b/);
  let out = guitarOnlyAsAmp ? hits.filter(h => h.name !== 'guitar') : hits;
  // "drum sticks" is not a drum. "a drum and drumsticks" keeps both.
  const drumOnlyAsSticks = /\bdrum\s*sticks?\b/.test(t)
    && !t.replace(/drumsticks/g, ' ').replace(/drum\s+sticks/g, ' ').match(/\bdrum\b/);
  if (drumOnlyAsSticks) out = out.filter(h => h.name !== 'drum');
  // "bass guitar" is a bass, not a guitar. "a guitar and a bass guitar" keeps both.
  const guitarOnlyAsBass = /\bbass\s*guitar\b/.test(t)
    && !t.replace(/bassguitar/g, ' ').replace(/bass\s+guitar/g, ' ').match(/\bguitar\b/);
  if (guitarOnlyAsBass) out = out.filter(h => h.name !== 'guitar');
  // "conga drum" / "bongo drum" is not a drum. "a conga and a drum" keeps both.
  const drumOnlyAsConga = /\bconga\s+drums?\b/.test(t)
    && !t.replace(/conga\s+drums?/g, ' ').match(/\bdrum\b/);
  if (drumOnlyAsConga) out = out.filter(h => h.name !== 'drum');
  const drumOnlyAsBongo = /\bbongo\s+drums?\b/.test(t)
    && !t.replace(/bongo\s+drums?/g, ' ').match(/\bdrum\b/);
  if (drumOnlyAsBongo) out = out.filter(h => h.name !== 'drum');
  const drumOnlyAsDjembe = /\bdjembe\s+drums?\b/.test(t)
    && !t.replace(/djembe\s+drums?/g, ' ').match(/\bdrum\b/);
  if (drumOnlyAsDjembe) out = out.filter(h => h.name !== 'drum');
  const houseOnlyAsBird = /\bbird\s*house\b/.test(t)
    && !t.replace(/birdhouse/g, ' ').replace(/bird\s+house/g, ' ').match(/\bhouse\b/);
  if (houseOnlyAsBird) out = out.filter(h => h.name !== 'house');
  // "ice chest" is a cooler, not a dresser. Bare "chest" stays a dresser.
  const chestOnlyAsCompound = (/\bice\s+chest\b/.test(t) || /\b(?:treasure|pirate)\s*chest\b/.test(t))
    && !t.replace(/treasurechest/g, ' ').replace(/treasure\s+chest/g, ' ')
      .replace(/piratechest/g, ' ').replace(/pirate\s+chest/g, ' ')
      .replace(/ice\s+chest/g, ' ').match(/\bchest\b/);
  if (chestOnlyAsCompound) out = out.filter(h => h.name !== 'dresser');
  if (/\b(?:treasure|pirate)\s*chest\b/.test(t) && !/\bice\b/.test(t) && !/\bcooler\b/.test(t))
    out = out.filter(h => h.name !== 'cooler');
  // "an open treasure chest" / "a chest of gold" is the open chest alone: not the closed one on top of it, and not a dresser
  if (out.some(h => h.name === 'treasurechestopen')) out = out.filter(h => h.name !== 'treasurechest' && h.name !== 'dresser' && h.name !== 'cooler');
  // "camp stove" is not a kitchen stove. Bare "stove" stays a stove.
  const stoveOnlyAsCamp = /\bcamp\s*stove\b/.test(t)
    && !t.replace(/campstove/g, ' ').replace(/camp\s+stove/g, ' ').match(/\bstove\b/);
  if (stoveOnlyAsCamp) out = out.filter(h => h.name !== 'stove');
  // "picnic table" is not a dining table. Bare "table" stays a table.
  const tableOnlyAsPicnic = /\bpicnic\s*table\b/.test(t)
    && !t.replace(/picnictable/g, ' ').replace(/picnic\s+table/g, ' ').match(/\btable\b/);
  if (tableOnlyAsPicnic) out = out.filter(h => h.name !== 'table');
  // "sandbox" / "plyo box" is not a cube. Bare "box" stays a box.
  const boxOnlyAsCompound = (/\bsand\s*box\b/.test(t) || /\bplyo\s*box\b/.test(t)
      || /\bjump\s*box\b/.test(t) || /\byoga\s*block\b/.test(t)
      || /\bstart(?:ing)?\s*block\b/.test(t))
    && !t.replace(/sandbox/g, ' ').replace(/sand\s+box/g, ' ')
      .replace(/plyobox/g, ' ').replace(/plyo\s+box/g, ' ')
      .replace(/jumpbox/g, ' ').replace(/jump\s+box/g, ' ')
      .replace(/yogablock/g, ' ').replace(/yoga\s+block/g, ' ')
      .replace(/startblock/g, ' ').replace(/start(?:ing)?\s+block/g, ' ').match(/\bbox\b/)
    && !t.replace(/yogablock/g, ' ').replace(/yoga\s+block/g, ' ')
      .replace(/startblock/g, ' ').replace(/start(?:ing)?\s+block/g, ' ').match(/\bblock\b/);
  if (boxOnlyAsCompound) out = out.filter(h => h.name !== 'box');
  // "bowling ball" / "medicine ball" is not a sphere. Bare "ball" stays a ball.
  const ballOnlyAsCompound = (/\bbowling\s*ball\b/.test(t) || /\bmedicine\s*ball\b/.test(t)
      || /\bstability\s*ball\b/.test(t) || /\bexercise\s*ball\b/.test(t)
      || /\bslam\s*ball\b/.test(t) || /\bbeach\s*ball\b/.test(t))
    && !t.replace(/bowlingball/g, ' ').replace(/bowling\s+ball/g, ' ')
      .replace(/medicineball/g, ' ').replace(/medicine\s+ball/g, ' ')
      .replace(/stabilityball/g, ' ').replace(/stability\s+ball/g, ' ')
      .replace(/exerciseball/g, ' ').replace(/exercise\s+ball/g, ' ')
      .replace(/slamball/g, ' ').replace(/slam\s+ball/g, ' ')
      .replace(/beachball/g, ' ').replace(/beach\s+ball/g, ' ').match(/\bball\b/);
  if (ballOnlyAsCompound) out = out.filter(h => h.name !== 'ball');
  // "kettlebell" is not a tea kettle. Bare "kettle" stays a kettle.
  const kettleOnlyAsBell = /\bkettle\s*bell\b/.test(t)
    && !t.replace(/kettlebell/g, ' ').replace(/kettle\s+bell/g, ' ').match(/\bkettle\b/);
  if (kettleOnlyAsBell) out = out.filter(h => h.name !== 'kettle');
  // "weight bench" is not a park bench. Bare "bench" stays a bench.
  const benchOnlyAsWeight = (/\bweight\s*bench\b/.test(t) || /\bswim\s*bench\b/.test(t))
    && !t.replace(/weightbench/g, ' ').replace(/weight\s+bench/g, ' ')
      .replace(/swimbench/g, ' ').replace(/swim\s+bench/g, ' ').match(/\bbench\b/);
  if (benchOnlyAsWeight) out = out.filter(h => h.name !== 'bench');
  // "exercise bike" is not a bicycle. Bare "bike" stays a bicycle.
  const bikeOnlyAsExercise = (/\bexercise\s*bike\b/.test(t) || /\bstationary\s*bike\b/.test(t))
    && !t.replace(/exercisebike/g, ' ').replace(/exercise\s+bike/g, ' ')
      .replace(/stationarybike/g, ' ').replace(/stationary\s+bike/g, ' ').match(/\bbike\b/);
  if (bikeOnlyAsExercise) out = out.filter(h => h.name !== 'bicycle');
  // "weight plate" is not a dinner plate. Bare "plate" stays a plate.
  const plateOnlyAsWeight = /\bweight\s*plate\b/.test(t)
    && !t.replace(/weightplate/g, ' ').replace(/weight\s+plate/g, ' ').match(/\bplate\b/);
  if (plateOnlyAsWeight) out = out.filter(h => h.name !== 'plate');
  // "beach chair" / "lifeguard chair" is not a dining chair. Bare "chair" stays a chair.
  const chairOnlyAsCompound = (/\bbeach\s*chair\b/.test(t) || /\blifeguard\s*chair\b/.test(t)
      || /\bofficials?\s*chair\b/.test(t))
    && !t.replace(/beachchair/g, ' ').replace(/beach\s+chair/g, ' ')
      .replace(/lifeguardchair/g, ' ').replace(/lifeguard\s+chair/g, ' ')
      .replace(/officialschair/g, ' ').replace(/officialchair/g, ' ')
      .replace(/officials\s+chair/g, ' ').replace(/official\s+chair/g, ' ').match(/\bchair\b/);
  if (chairOnlyAsCompound) out = out.filter(h => h.name !== 'chair');
  // "paddleboard" is not a canoe paddle. Bare "paddle" stays a paddle.
  const paddleOnlyAsBoard = (/\bpaddle\s*board\b/.test(t) || /\bswim\s*paddles\b/.test(t) || /\bhand\s*paddles\b/.test(t))
    && !t.replace(/paddleboard/g, ' ').replace(/paddle\s+board/g, ' ')
      .replace(/swimpaddles/g, ' ').replace(/swim\s+paddles/g, ' ')
      .replace(/handpaddles/g, ' ').replace(/hand\s+paddles/g, ' ').match(/\bpaddle\b/);
  if (paddleOnlyAsBoard) out = out.filter(h => h.name !== 'paddle');
  // "kickboard" / "boogie board" is not a cutting board.
  if ((/\bkick\s*board\b/.test(t) || /\bboogie\s*board\b/.test(t))
    && !/\bcutting\b/.test(t) && !/\bchopping\b/.test(t))
    out = out.filter(h => h.name !== 'board');
  // "sandcastle" is not a sandbox. Bare "sandbox" stays a sandbox.
  if ((/\bsand\s*castle\b/.test(t)) && !/\bsand\s*box\b/.test(t))
    out = out.filter(h => h.name !== 'sandbox');
  // "beach towel" is not a bath towel. Bare "towel" stays a towel.
  const towelOnlyAsBeach = /\bbeach\s*towel\b/.test(t)
    && !t.replace(/beachtowel/g, ' ').replace(/beach\s+towel/g, ' ').match(/\btowel\b/);
  if (towelOnlyAsBeach) out = out.filter(h => h.name !== 'towel');
  // "flippers" is swim gear, not a kitchen spatula. Bare "flipper" stays a spatula.
  if (/\bflippers\b/.test(t) && !/\bspatula\b/.test(t) && !/\bturner\b/.test(t))
    out = out.filter(h => h.name !== 'spatula');
  // "goggles" is not a drinking glass. Bare "glass" stays a mug.
  if (/\bgoggles\b/.test(t) && !/\bmug\b/.test(t) && !/\bcup\b/.test(t) && !/\bcoffee\b/.test(t)
    && !t.replace(/swimgoggles/g, ' ').replace(/swim\s+goggles/g, ' ').replace(/goggles/g, ' ').match(/\bglass\b/))
    out = out.filter(h => h.name !== 'mug');
  // "sand pail" is not a utility bucket. Bare "pail" stays a bucket.
  const pailOnlyAsSand = /\bsand\s*pail\b/.test(t)
    && !t.replace(/sandpail/g, ' ').replace(/sand\s+pail/g, ' ').match(/\bpail\b/)
    && !/\bbucket\b/.test(t);
  if (pailOnlyAsSand) out = out.filter(h => h.name !== 'bucket');
  // "dive mask" is not swim goggles. Bare "goggles" stays goggles.
  if ((/\bdive\s*mask\b/.test(t) || /\bdiving\s+mask\b/.test(t)) && !/\bgoggles\b/.test(t))
    out = out.filter(h => h.name !== 'swimgoggles');
  // "pool noodle" is not a pool cue. Bare "pool cue" stays a cue.
  if (/\bpool\s*noodle\b/.test(t) && !/\bcue\b/.test(t))
    out = out.filter(h => h.name !== 'poolcue');
  // Dive weights are not a dinner plate. Bare "plate" stays a plate.
  if ((/\bdive\s*weights\b/.test(t) || /\bweight\s*belt\b/.test(t)) && !/\bplate\b/.test(t))
    out = out.filter(h => h.name !== 'plate' && h.name !== 'weightplate');
  // "lane rope" is not a jump rope. Bare "jump rope" stays a jump rope.
  if (/\blane\s*rope\b/.test(t) && !/\bjump\b/.test(t) && !/\bbattle\b/.test(t))
    out = out.filter(h => h.name !== 'jumprope' && h.name !== 'battlerope');
  // "wet suit" is not luggage. Bare "suitcase" stays a suitcase.
  if ((/\bwet\s*suit\b/.test(t) || /\bdive\s*suit\b/.test(t)) && !/\bsuitcase\b/.test(t) && !/\bluggage\b/.test(t))
    out = out.filter(h => h.name !== 'suitcase');
  // "rescue tube" is not an inner tube.
  if (/\brescue\s*tube\b/.test(t) && !/\binner\b/.test(t))
    out = out.filter(h => h.name !== 'innertube');
  if (/\bcan\s*buoy\b/.test(t) && !/\bpull\b/.test(t))
    out = out.filter(h => h.name !== 'pullbuoy');
  // "aqua dumbbells" are not gym dumbbells. Bare "dumbbell" stays a dumbbell.
  if (/\baqua\s*dumbbells?\b/.test(t) && !t.replace(/aquadumbbells/g, ' ').replace(/aqua\s+dumbbells?/g, ' ').match(/\bdumbbell\b/))
    out = out.filter(h => h.name !== 'dumbbell');
  // "mesh bag" / "swim bag" is not a backpack.
  if ((/\bmesh\s*bag\b/.test(t) || /\bswim\s*bag\b/.test(t)) && !/\bbackpack\b/.test(t) && !/\brucksack\b/.test(t))
    out = out.filter(h => h.name !== 'backpack');
  // "starting block" is not a cube or yoga block. Bare "block" stays a box.
  if (/\bstart(?:ing)?\s*block\b/.test(t) && !/\byoga\b/.test(t) && !/\bplyo\b/.test(t))
    out = out.filter(h => h.name !== 'yogablock' && h.name !== 'plyobox' && h.name !== 'bench');
  // "pace clock" is not a wall clock. Bare "clock" stays a clock.
  if (/\bpace\s*clock\b/.test(t) && !t.replace(/paceclock/g, ' ').replace(/pace\s+clock/g, ' ').match(/\bclock\b/))
    out = out.filter(h => h.name !== 'clock');
  // "backstroke flags" are not a dive flag.
  if (/\bbackstroke\s+flags?\b/.test(t) && !/\bdive\b/.test(t) && !/\bdiver\b/.test(t))
    out = out.filter(h => h.name !== 'diveflag');
  // "lane wedge" is not a foam wedge.
  if (/\blane\s*wedge\b/.test(t) && !/\bfoam\b/.test(t))
    out = out.filter(h => h.name !== 'foamwedge');
  if ((/\blap\s*counter\b/.test(t) || /\bstop\s*watch\b/.test(t)) && !/\bclock\b/.test(t))
    out = out.filter(h => h.name !== 'clock' && h.name !== 'paceclock');
  if (/\bclip\s*board\b/.test(t) && !/\bcutting\b/.test(t) && !/\bchopping\b/.test(t))
    out = out.filter(h => h.name !== 'board');
  // "heat sheet" is not a clipboard or cutting board.
  if (/\bheat\s*sheet\b/.test(t) && !/\bclipboard\b/.test(t) && !/\bclip\s+board\b/.test(t))
    out = out.filter(h => h.name !== 'clipboard');
  if (/\bheat\s*sheet\b/.test(t) && !/\bcutting\b/.test(t) && !/\bchopping\b/.test(t))
    out = out.filter(h => h.name !== 'board');
  // "megaphone" / "bullhorn" is not a microphone. Bare "mic" stays a microphone.
  if ((/\bmegaphone\b/.test(t) || /\bbullhorn\b/.test(t)) && !/\bmicrophone\b/.test(t) && !/\bmic\b/.test(t))
    out = out.filter(h => h.name !== 'microphone');
  // "air horn" is not a megaphone or french horn. Bare "horn" stays unknown.
  if (/\bair\s*horn\b/.test(t) && !/\bmegaphone\b/.test(t) && !/\bbullhorn\b/.test(t))
    out = out.filter(h => h.name !== 'megaphone');
  if (/\bair\s*horn\b/.test(t) && !/\bfrench\b/.test(t))
    out = out.filter(h => h.name !== 'frenchhorn');
  // "lane number" is not a lane rope or lane wedge.
  if (/\blane\s*number\b/.test(t) && !/\brope\b/.test(t) && !/\bline\b/.test(t))
    out = out.filter(h => h.name !== 'lanerope');
  if (/\blane\s*number\b/.test(t) && !/\bwedge\b/.test(t))
    out = out.filter(h => h.name !== 'lanewedge');
  // "scoreboard" is not a cutting board.
  if (/\bscore\s*board\b/.test(t) && !/\bcutting\b/.test(t) && !/\bchopping\b/.test(t))
    out = out.filter(h => h.name !== 'board');
  // "relay baton" is not a baseball bat. Bare "bat" stays unknown.
  if (/\brelay\s*baton\b/.test(t) && !/\bbaseball\b/.test(t))
    out = out.filter(h => h.name !== 'baseballbat');
  if (/\btouch\s*pad\b/.test(t) && !/\bswim\b/.test(t) && !/\bhand\b/.test(t))
    out = out.filter(h => h.name !== 'swimpaddles');
  if (/\bfalse\s+start\s+rope\b/.test(t) && !/\blane\b/.test(t))
    out = out.filter(h => h.name !== 'lanerope');
  if (/\bfalse\s+start\s+rope\b/.test(t) && !/\bjump\b/.test(t))
    out = out.filter(h => h.name !== 'jumprope');
  if (/\bfalse\s+start\s+rope\b/.test(t) && !/\bbattle\b/.test(t))
    out = out.filter(h => h.name !== 'battlerope');
  if (/\bofficials?\s*chair\b/.test(t) && !/\blifeguard\b/.test(t))
    out = out.filter(h => h.name !== 'lifeguardchair');
  if (/\bofficials?\s*chair\b/.test(t) && !/\bbeach\b/.test(t))
    out = out.filter(h => h.name !== 'beachchair');
  if (/\blane\s*timer\b/.test(t) && !/\bclock\b/.test(t))
    out = out.filter(h => h.name !== 'clock' && h.name !== 'paceclock');
  if (/\blane\s*timer\b/.test(t) && !/\bstop\s*watch\b/.test(t))
    out = out.filter(h => h.name !== 'stopwatch');
  if (/\blane\s*timer\b/.test(t) && !/\blap\b/.test(t))
    out = out.filter(h => h.name !== 'lapcounter');
  if (/\bdive\s*slate\b/.test(t) && !/\bclipboard\b/.test(t) && !/\bclip\s+board\b/.test(t))
    out = out.filter(h => h.name !== 'clipboard');
  if (/\bdive\s*slate\b/.test(t) && !/\bheat\b/.test(t))
    out = out.filter(h => h.name !== 'heatsheet');
  if (/\bteam\s*banner\b/.test(t) && !/\bdive\b/.test(t) && !/\bdiver\b/.test(t))
    out = out.filter(h => h.name !== 'diveflag');
  if (/\bteam\s*banner\b/.test(t) && !/\bbackstroke\b/.test(t))
    out = out.filter(h => h.name !== 'backstrokeflags');
  if (/\bgold\s*medal\b/.test(t) && !/\btrophy\b/.test(t))
    out = out.filter(h => h.name !== 'trophy');
  if (/\bgold\s*medal\b/.test(t) && !/\bpodium\b/.test(t))
    out = out.filter(h => h.name !== 'medalpodium');
  if ((/\bbcd\b/.test(t) || /\bbuoyancy\s*vest\b/.test(t)) && !/\blife\b/.test(t) && !/\bpfd\b/.test(t))
    out = out.filter(h => h.name !== 'lifevest');
  if (/\bdive\s*light\b/.test(t) && !/\bflashlight\b/.test(t) && !/\bflash\s+light\b/.test(t) && !/\btorch\b/.test(t))
    out = out.filter(h => h.name !== 'flashlight');
  if (/\b(?:water|sports)\s*bottle\b/.test(t) && !/\bwine\b/.test(t))
    out = out.filter(h => h.name !== 'winebottle');
  if (/\b(?:water|sports)\s*bottle\b/.test(t) && !/\bflask\b/.test(t) && !/\bhip\b/.test(t))
    out = out.filter(h => h.name !== 'flask');
  if (/\b(?:water|sports)\s*bottle\b/.test(t) && !/\bvase\b/.test(t))
    out = out.filter(h => h.name !== 'vase');
  if ((/\bocto\b/.test(t) || /\boctopus\b/.test(t)) && !/\bregulator\b/.test(t))
    out = out.filter(h => h.name !== 'regulator');
  if ((/\bocto\b/.test(t) || /\boctopus\b/.test(t)) && !/\bflashlight\b/.test(t) && !/\btorch\b/.test(t))
    out = out.filter(h => h.name !== 'flashlight');
  if (/\bsilver\s*medal\b/.test(t) && !/\bgold\b/.test(t))
    out = out.filter(h => h.name !== 'goldmedal');
  if (/\bsilver\s*medal\b/.test(t) && !/\btrophy\b/.test(t))
    out = out.filter(h => h.name !== 'trophy');
  if (/\bsilver\s*medal\b/.test(t) && !/\bpodium\b/.test(t))
    out = out.filter(h => h.name !== 'medalpodium');
  if (/\bsilver\s*medal\b/.test(t) && !/\bbronze\b/.test(t))
    out = out.filter(h => h.name !== 'bronzemedal');
  if (/\bgold\s*medal\b/.test(t) && !/\bbronze\b/.test(t))
    out = out.filter(h => h.name !== 'bronzemedal');
  if (/\bbronze\s*medal\b/.test(t) && !/\bgold\b/.test(t))
    out = out.filter(h => h.name !== 'goldmedal');
  if (/\bbronze\s*medal\b/.test(t) && !/\bsilver\b/.test(t))
    out = out.filter(h => h.name !== 'silvermedal');
  if (/\bbronze\s*medal\b/.test(t) && !/\btrophy\b/.test(t))
    out = out.filter(h => h.name !== 'trophy');
  if (/\bbronze\s*medal\b/.test(t) && !/\bpodium\b/.test(t))
    out = out.filter(h => h.name !== 'medalpodium');
  const compassOnlyAsDive = /\bdive\s*compass\b/.test(t)
    && !t.replace(/divecompass/g, ' ').replace(/dive\s+compass/g, ' ').match(/\bcompass\b/);
  if (compassOnlyAsDive) out = out.filter(h => h.name !== 'compass');
  if (/\bdive\s*compass\b/.test(t) && !/\bglobe\b/.test(t))
    out = out.filter(h => h.name !== 'globe');
  if (/\bwet\s*notes\b/.test(t) && !/\bnotebook\b/.test(t) && !/\bnotepad\b/.test(t))
    out = out.filter(h => h.name !== 'notebook');
  if (/\bwet\s*notes\b/.test(t) && !/\bslate\b/.test(t))
    out = out.filter(h => h.name !== 'diveslate');
  if (/\bwet\s*notes\b/.test(t) && !/\bheat\b/.test(t))
    out = out.filter(h => h.name !== 'heatsheet');
  if (/\bfin\s*bag\b/.test(t) && !/\bmesh\b/.test(t) && !/\bswim\s*bag\b/.test(t))
    out = out.filter(h => h.name !== 'meshbag');
  if (/\bfin\s*bag\b/.test(t) && !/\bflippers\b/.test(t) && !/\bfins\b/.test(t))
    out = out.filter(h => h.name !== 'flippers');
  if (/\bfin\s*bag\b/.test(t) && !/\bsuitcase\b/.test(t) && !/\bluggage\b/.test(t))
    out = out.filter(h => h.name !== 'suitcase');
  if (/\bfin\s*bag\b/.test(t) && !/\bspatula\b/.test(t) && !/\bflipper\b/.test(t))
    out = out.filter(h => h.name !== 'spatula');
  if ((/\bcertificate\b/.test(t) || /\baward\s*certificate\b/.test(t)) && !/\btrophy\b/.test(t))
    out = out.filter(h => h.name !== 'trophy');
  if ((/\bcertificate\b/.test(t) || /\baward\s*certificate\b/.test(t)) && !/\bscoreboard\b/.test(t))
    out = out.filter(h => h.name !== 'scoreboard');
  if ((/\bcertificate\b/.test(t) || /\baward\s*certificate\b/.test(t)) && !/\bbanner\b/.test(t))
    out = out.filter(h => h.name !== 'teambanner');
  if ((/\bcertificate\b/.test(t) || /\baward\s*certificate\b/.test(t)) && !/\bplaque\b/.test(t))
    out = out.filter(h => h.name !== 'plaque');
  if ((/\bsmb\b/.test(t) || /\bsurface\s*marker\b/.test(t)) && !/\bflag\b/.test(t) && !/\bdiver\b/.test(t))
    out = out.filter(h => h.name !== 'diveflag');
  if ((/\bsmb\b/.test(t) || /\bsurface\s*marker\b/.test(t)) && !/\binner\b/.test(t))
    out = out.filter(h => h.name !== 'innertube');
  if ((/\bsmb\b/.test(t) || /\bsurface\s*marker\b/.test(t)) && !/\brescue\b/.test(t) && !/\bcan\b/.test(t))
    out = out.filter(h => h.name !== 'rescuetube');
  if ((/\bplaque\b/.test(t) || /\baward\s*plaque\b/.test(t)) && !/\bcertificate\b/.test(t))
    out = out.filter(h => h.name !== 'certificate');
  if ((/\bplaque\b/.test(t) || /\baward\s*plaque\b/.test(t)) && !/\btrophy\b/.test(t))
    out = out.filter(h => h.name !== 'trophy');
  if ((/\bplaque\b/.test(t) || /\baward\s*plaque\b/.test(t)) && !/\bpainting\b/.test(t) && !/\bpicture\b/.test(t) && !/\bframe\b/.test(t))
    out = out.filter(h => h.name !== 'painting');
  if (/\bdive\s*reel\b/.test(t) && !/\bfishing\b/.test(t) && !/\brod\b/.test(t))
    out = out.filter(h => h.name !== 'fishingrod');
  if ((/\baward\s*ribbon\b/.test(t) || /\bparticipation\s*ribbon\b/.test(t)) && !/\bgold\b/.test(t))
    out = out.filter(h => h.name !== 'goldmedal');
  if ((/\baward\s*ribbon\b/.test(t) || /\bparticipation\s*ribbon\b/.test(t)) && !/\bsilver\b/.test(t))
    out = out.filter(h => h.name !== 'silvermedal');
  if ((/\baward\s*ribbon\b/.test(t) || /\bparticipation\s*ribbon\b/.test(t)) && !/\bbronze\b/.test(t))
    out = out.filter(h => h.name !== 'bronzemedal');
  if ((/\baward\s*ribbon\b/.test(t) || /\bparticipation\s*ribbon\b/.test(t)) && !/\bbanner\b/.test(t))
    out = out.filter(h => h.name !== 'teambanner');
  if ((/\bwreath\b/.test(t) || /\blaurel\s*wreath\b/.test(t)) && !/\bring\b/.test(t) && !/\btorus\b/.test(t) && !/\bdonut\b/.test(t))
    out = out.filter(h => h.name !== 'ring');
  if ((/\bwreath\b/.test(t) || /\blaurel\s*wreath\b/.test(t)) && !/\bplant\b/.test(t) && !/\bfern\b/.test(t))
    out = out.filter(h => h.name !== 'plant');
  if ((/\bwreath\b/.test(t) || /\blaurel\s*wreath\b/.test(t)) && !/\bribbon\b/.test(t))
    out = out.filter(h => h.name !== 'awardribbon');
  if ((/\bspg\b/.test(t) || /\bpressure\s*gauge\b/.test(t)) && !/\bscale\b/.test(t) && !/\bweighing\b/.test(t))
    out = out.filter(h => h.name !== 'scale');
  if ((/\bspg\b/.test(t) || /\bpressure\s*gauge\b/.test(t)) && !/\bcomputer\b/.test(t))
    out = out.filter(h => h.name !== 'divecomputer');
  return out;
}

function countNear(text, word) {
  const t = text.toLowerCase();
  const re = new RegExp(`\\b(${Object.keys(COUNTS).join('|')})\\s+${word}s?\\b`);
  const m = t.match(re);
  if (m) return COUNTS[m[1]] || 1;
  const any = t.match(/\b(two|three|four|five|six)\b/);
  return any ? COUNTS[any[1]] : 1;
}

export function unknownMessage(prompt) {
  const known = Object.keys(RECIPES).filter(k => typeof RECIPES[k] !== 'string').join(', ');
  return `I don’t know how to model “${prompt}” yet from text alone. Offline catalog: ${known}. `
    + `Try one of those, compose them (“a mug on a table”), or run the app with .\\forge.ps1 serve so the C# engine can build it.`;
}

/**
 * Parse a prompt into one or more local recipes + placement.
 * Returns { ok, shapes: [{name, count, steps}], place, scale, explanation } or { ok:false }.
 */
export function parseLocalIntent(prompt) {
  const t = (prompt || '').toLowerCase().trim();
  if (!t) return { ok: false, explanation: 'Type a description, e.g. “a coffee mug”.' };

  if (/\b(what|which|list|catalog|help|options)\b/.test(t) && !/\b(make|build|create|add)\b/.test(t)) {
    return { ok: false, help: true, explanation: `I can build: ${Object.keys(RECIPES).filter(k => typeof RECIPES[k] !== 'string').join(', ')}.` };
  }

  const hits = findHits(t);
  if (!hits.length) return { ok: false, explanation: unknownMessage(prompt) };

  const shapes = hits.map(h => ({
    name: h.name,
    count: Math.max(1, countNear(t, h.key)),
    steps: resolveRecipe(h.name),
  }));

  let uniform = 1, height = 1, width = 1;
  if (/\b(tiny|mini|miniature)\b/.test(t)) uniform *= 0.45;
  else if (/\b(small|little)\b/.test(t)) uniform *= 0.65;
  else if (/\b(huge|giant|enormous)\b/.test(t)) uniform *= 2;
  else if (/\b(big|large|oversized)\b/.test(t)) uniform *= 1.55;
  if (/\b(tall|taller|long)\b/.test(t)) height *= 1.55;
  if (/\b(short|stubby|squat)\b/.test(t)) height *= 0.65;
  if (/\b(wide|wider|fat|thick)\b/.test(t)) width *= 1.5;
  if (/\b(thin|narrow|slim)\b/.test(t)) width *= 0.65;

  const stack = /\b(on|onto|on top|sitting on|resting on)\b/.test(t);
  const around = /\baround\b/.test(t) && shapes.length >= 2;
  const between = /\bbetween\b/.test(t) && shapes.length >= 2;
  const place = around ? 'around' : between ? 'between' : stack ? 'stack' : 'beside';

  return {
    ok: true,
    shapes,
    place,
    scale: { x: uniform * width, y: uniform * height, z: uniform * width },
    explanation: `local catalog → ${shapes.map(s => (s.count > 1 ? `${s.count}× ` : '') + s.name).join(' + ')}`,
  };
}
