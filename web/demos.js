// Demo examples: fixed conversations that show bots at work. They are read-only: nothing is sent to Claude, nothing is
// saved, and no key is needed. This file only holds the examples and the small rules around them; the page (app.js) shows
// them. No page references: the same file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AetherDemos = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Limits the tests and the page hold every example to.
  const MIN_LINES = 6;
  const MAX_LINES = 14;
  const MAX_LINE = 420;
  const MAX_TITLE = 40;
  const MAX_TAGLINE = 120;

  // Each example: a title, one line about it, the icon of its card, and the lines of the conversation in order.
  // from: 'you' (the person) or 'bot' (the bot or a teammate). who: the name shown above a bot's line.
  // companion: the ready-made bot (web/companions.js) a person can start from, or '' for a team example.
  // team: true for an example with several bots working together.
  const DEMOS = [
    {
      id: 'homework', title: 'Homework helper', icon: 'book', companion: 'study-buddy', team: false,
      tagline: 'Quizzes you one question at a time and checks each answer.',
      lines: [
        { from: 'you', text: 'I have a fractions test on Friday. Can you help me practise?' },
        { from: 'bot', who: 'Study Buddy', text: 'Yes. We will go one question at a time. What is 1/2 + 1/4? Tell me your answer and how you got it.' },
        { from: 'you', text: '3/6? I added the tops and the bottoms.' },
        { from: 'bot', who: 'Study Buddy', text: 'Good try, and adding the tops is a real idea. But you can only add the tops when the bottoms match. Half is how many quarters?' },
        { from: 'you', text: '2 quarters, so 2/4' },
        { from: 'bot', who: 'Study Buddy', text: 'Exactly. Now the sum: 2/4 + 1/4 = ? One answer, then we move on.' },
        { from: 'you', text: '3/4' },
        { from: 'bot', who: 'Study Buddy', text: 'Right, 3/4. Harder one next: 2/3 + 1/6. Hint: which number do both 3 and 6 go into?' },
      ],
    },
    {
      id: 'planner', title: 'Day planner', icon: 'list', companion: 'goal-planner', team: false,
      tagline: 'Turns a busy day into a short plan with the big job first.',
      lines: [
        { from: 'you', text: 'Today I have maths homework, football at 5 and a birthday card. I want to be finished by 8.' },
        { from: 'bot', who: 'Goal Planner', text: 'Here is a plan with the big job first, while your head is fresh:\n1. Maths homework, 45 minutes\n2. Short break\n3. Birthday card, 30 minutes\n4. Free time, then get ready for football at 5' },
        { from: 'you', text: 'Can I do the card before the break?' },
        { from: 'bot', who: 'Goal Planner', text: 'Yes. The card is quick, so you finish one thing early and the homework has a clear finish line. Your new order: card, then homework, then break.' },
        { from: 'you', text: 'Can you remind me to leave for football?' },
        { from: 'bot', who: 'Goal Planner', text: 'Set your reminder for 4:40 pm, which is twenty minutes before you need to be there. Keep your shoes by the door so leaving is quick.' },
        { from: 'you', text: 'Perfect, thanks' },
        { from: 'bot', who: 'Goal Planner', text: 'Good luck at football. When you finish the homework, tell me and I will plan tomorrow with you.' },
      ],
    },
    {
      id: 'game-team', title: 'Game team project', icon: 'build', companion: '', team: true,
      tagline: 'A lead and two teammates plan a small game and split the work.',
      lines: [
        { from: 'you', text: 'Can the team make a simple space shooter for my class?' },
        { from: 'bot', who: 'Game Master', text: 'Yes. I will split it into two parts. Art Guide designs the ship and the stars. Code Coach writes the moving and the shooting. I will check the whole game at the end.' },
        { from: 'bot', who: 'Art Guide', text: 'Ship: a small silver triangle with a blue glow. Stars: three sizes, drifting slowly. Background: deep navy. I will write these choices in the project notes.' },
        { from: 'bot', who: 'Code Coach', text: 'Plan: arrow keys move the ship, space fires, and a row of enemies moves across the top. Each part is a small function that can be tested on its own.' },
        { from: 'bot', who: 'Game Master', text: 'Good split. The order is movement, shooting, enemies, then score. Code Coach starts with movement.' },
        { from: 'bot', who: 'Code Coach', text: 'Movement is done: the ship moves left and right and stops at the edges. Shooting is next.' },
        { from: 'bot', who: 'Game Master', text: 'Thanks. When shooting works, I will put the whole game in one file and write how to run it.' },
      ],
    },
  ];

  function copy(demo) {
    return JSON.parse(JSON.stringify(demo));
  }

  // Every example, as copies: a caller cannot change the list by changing what it got.
  function list() {
    return DEMOS.map(copy);
  }

  function byId(id) {
    const found = DEMOS.find((demo) => demo.id === id);
    return found ? copy(found) : null;
  }

  // The words an example is checked by: no placeholder text, and each line says something.
  function problems(demo) {
    const found = [];
    if (!demo || typeof demo.id !== 'string' || demo.id === '') found.push('no id');
    if (!demo || typeof demo.title !== 'string' || demo.title.trim() === '' || demo.title.length > MAX_TITLE) found.push('title');
    if (!demo || typeof demo.tagline !== 'string' || demo.tagline.trim() === '' || demo.tagline.length > MAX_TAGLINE) found.push('tagline');
    if (!demo || !Array.isArray(demo.lines)) return found.concat('lines');
    if (demo.lines.length < MIN_LINES || demo.lines.length > MAX_LINES) found.push('line count');
    demo.lines.forEach((line, index) => {
      if (line.from !== 'you' && line.from !== 'bot') found.push('speaker at ' + index);
      if (typeof line.text !== 'string' || line.text.trim() === '') found.push('empty line at ' + index);
      else if (line.text.length > MAX_LINE) found.push('long line at ' + index);
      if (line.from === 'bot' && (typeof line.who !== 'string' || line.who.trim() === '')) found.push('no name at ' + index);
    });
    return found;
  }

  // The names of the bots that speak in an example, in the order they first speak (the person is not counted).
  function speakers(demo) {
    const names = [];
    for (const line of demo.lines) {
      if (line.from === 'bot' && !names.includes(line.who)) names.push(line.who);
    }
    return names;
  }

  return {
    MIN_LINES, MAX_LINES, MAX_LINE, MAX_TITLE, MAX_TAGLINE, DEMOS, list, byId, problems, speakers,
  };
});
