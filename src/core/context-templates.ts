/**
 * Starting points for context files. A hint under each heading says what
 * belongs there. Hints are for the user: see `textForClaude`.
 */
export interface ContextTemplate {
  id: string;
  label: string;
  /** What the choice offers, in one line. */
  hint: string;
  /** Where it is offered. */
  for: 'project' | 'folder' | 'both';
  /** File names to suggest, the best first. */
  names: string[];
  raw: string;
}

const HOW_IT_WORKS =
  'Hints like this one are for you and do not reach Claude. Write below them, not inside, and delete the sections you do not need.';

const build = (title: string, intro: string, sections: [heading: string, hint: string][]): string =>
  [`# ${title}`, `<!-- Hint: ${intro} ${HOW_IT_WORKS} -->`, ...sections.flatMap(([heading, hint]) => ['', `## ${heading}`, `<!-- Hint: ${hint} -->`, ''])].join('\n');

export const CONTEXT_TEMPLATES: ContextTemplate[] = [
  {
    id: 'project',
    label: 'Project guide',
    hint: 'What it is about, technology, commands, rules, when something is done',
    for: 'project',
    names: ['CLAUDE.md', 'project-guide.md'],
    raw: build('About this project', 'What Claude should know in every session. Short and concrete works best.', [
      ['Purpose and audience', 'What is this, who uses it, and what matters most to them? Two or three sentences. Example: "A booking site for small hotels. Most guests come on a phone."'],
      ['Technology and structure', 'What is not obvious from the files: which parts there are, how they work together, and why. Example: "web/ only talks to api/, never to the database."'],
      ['Commands', 'How to start, test and build. Example: "- Test: npm test"'],
      ['Rules for the code', 'What differs from the usual, so that it can be checked. Example: "Texts on screen are in English, comments too." Better than "write clean code".'],
      ['Never do this', 'Files, data or actions that are off limits, and what to do instead. Example: "Never edit the files in generated/. Change the schema and run npm run generate."'],
      ['When something is done', 'What has to be true before Claude calls a task finished. Example: "Tests pass and the README describes the change."'],
    ]),
  },
  {
    id: 'folder',
    label: 'Folder guide',
    hint: 'Goal of this area, what belongs to it, important files, decisions, pitfalls',
    for: 'folder',
    names: ['CLAUDE.md', 'folder-guide.md'],
    raw: build('About this area', 'What Claude should know for the cards of this folder only. What applies everywhere belongs to the project.', [
      ['Goal', 'What should this area achieve, and for whom? Example: "New customers place their first order without help."'],
      ['What belongs here and what does not', 'Where this area ends. Example: "The checkout, but not the invoices sent afterwards."'],
      ['Important files', 'Where to start reading, and what each place is for. Example: "- src/checkout/steps.ts: the order of the steps"'],
      ['Decisions made', 'What is settled, and why, so that it is not discussed again. Example: "No guest accounts, because support could not find the orders."'],
      ['Special cases and pitfalls', 'What has gone wrong before, or surprises everyone new. Example: "Prices are stored in cents."'],
    ]),
  },
  {
    id: 'style',
    label: 'Style and design',
    hint: 'Tone, wording, colors, components, examples to follow',
    for: 'both',
    names: ['style.md'],
    raw: build('Style and design', 'How things should look and sound.', [
      ['Tone', 'How do you speak to people? Example: "Friendly and short. No exclamation marks."'],
      ['Wording', 'Words to use, and words to avoid. Example: "Say sign in, not log in."'],
      ['Look', 'Colors, fonts and spacing, or the file that defines them. Example: "Only colors from theme.css."'],
      ['Good examples', 'Pages or files that are just right, to be copied in style. Example: "- src/pages/Pricing.tsx"'],
    ]),
  },
  {
    id: 'terms',
    label: 'Terms',
    hint: 'What your words mean, and what they are called in the code',
    for: 'both',
    names: ['terms.md'],
    raw: build('Terms', 'Words that mean something particular here.', [
      ['What our words mean', 'One line each. Example: "- **Stay**: one booking of one room, even over several weeks"'],
      ['Names in the code', 'Where the code uses another word than people do. Example: "- Guest is called customer in the database"'],
    ]),
  },
  {
    id: 'decisions',
    label: 'Decisions',
    hint: 'What was decided and why, what was ruled out, what is still open',
    for: 'both',
    names: ['decisions.md'],
    raw: build('Decisions', 'What is settled, so that Claude sticks to it.', [
      ['Decided', 'The date, the decision and the reason. Example: "- 2026-03-02: SQLite instead of Postgres, because everything runs on one machine"'],
      ['Ruled out', 'What was tried or considered, and why not. Example: "- Offline mode: too much work for too few users"'],
      ['Still open', 'What Claude should ask about instead of deciding. Example: "- Which languages come next"'],
    ]),
  },
];
